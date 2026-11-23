"""AIMS authentication endpoints (mobile + web).

Legacy reset links and email verification use SMTP; mobile OTP uses EmailJS.
They never return secret tokens to unauthenticated callers.
"""

import asyncio
import hashlib
import logging
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.mailer import email_is_configured, send_action_email
from app.core.security import (
    _user_from_access_token,
    oauth2_scheme,
    create_access_token,
    decode_token,
    get_current_user,
    get_password_hash,
    require_role,
    verify_password,
)
from app.models.user import User, UserRole
from app.services import auth_session_service, login_throttle
from app.schemas.user import (
    StudentCreate,
    UserCreate,
    UserResponse,
    LoginRequest,
    LoginResponse,
    ChangePassword,
    ForgotPasswordRequest,
    ResetPasswordRequest,
    UserUpdate,
)

router = APIRouter()
logger = logging.getLogger(__name__)


@router.get('/sessions')
def list_sessions(token: str=Depends(oauth2_scheme),
                  user: User=Depends(get_current_user),db: Session=Depends(get_db)):
    from app.services import auth_session_service as sessions
    from app.models.auth_session import AuthSession
    sessions.ready(db,True)
    rows=db.query(AuthSession).filter(AuthSession.user_id==user.id,AuthSession.revoked_at.is_(None),
        or_(AuthSession.expires_at.is_(None), AuthSession.expires_at > sessions.now()), AuthSession.password_fingerprint==sessions.fingerprint(user)).order_by(AuthSession.last_seen_at.desc()).all()
    return {'items':[{'id':row.id,'label':row.label,'current':row.id==sessions.digest(token),
        'created_at':row.created_at,'last_seen_at':row.last_seen_at,'expires_at':row.expires_at} for row in rows],
        'note':'Sessions created before this update appear when they next connect.'}


@router.post('/sessions/revoke-others')
def revoke_other_sessions(token: str=Depends(oauth2_scheme),
                          user: User=Depends(get_current_user),db: Session=Depends(get_db)):
    from app.services import auth_session_service as sessions
    sessions.ready(db,True);sessions.revoke(db,user,sessions.digest(token),others=True)
    return {'message':'Other sessions ended'}


@router.delete('/sessions/{session_id}')
def revoke_session(session_id: str,token: str=Depends(oauth2_scheme),
                   user: User=Depends(get_current_user),db: Session=Depends(get_db)):
    from app.services import auth_session_service as sessions
    sessions.ready(db,True);sessions.revoke(db,user,sessions.digest(token),target=session_id)
    return {'message':'Session ended'}


@router.post('/logout')
def logout_session(request: Request, response: Response, token: str=Depends(oauth2_scheme),
                   user: User=Depends(get_current_user),db: Session=Depends(get_db)):
    from app.services import auth_session_service as sessions
    sessions.ready(db,True);sessions.revoke(db,user,sessions.digest(token))
    if request.cookies.get(BROWSER_COOKIE) == token:
        response.delete_cookie(BROWSER_COOKIE, path=BROWSER_COOKIE_PATH, httponly=True, samesite='strict', secure=_secure_cookie(request))
    return {'message':'Signed out'}

GENERIC_RESET_MESSAGE = (
    "If your email is registered, you will receive a reset link"
)


class TokenRequest(BaseModel):
    token: str = Field(min_length=10)


def _clean_middle_name(value: str | None) -> str | None:
    """Normalize an optional middle name without guessing missing names."""
    if value is None:
        return None
    return value.strip() or None


def _token_response(user: User, user_agent: str | None = None, remember_me: bool | None = None) -> LoginResponse:
    from sqlalchemy.orm import object_session
    from app.services.auth_session_service import track
    # Browser-only persistence is explicit; older/mobile clients omit the field.
    lifetime = None if remember_me is None else (timedelta(days=7) if remember_me else timedelta(hours=8))
    token = create_access_token({
        "sub":user.id,"role":user.role.value,"purpose":"access",
        "pwd":hashlib.sha256(user.hashed_password.encode()).hexdigest(),
    }, expires_delta=lifetime)
    db=object_session(user)
    if db is not None:
        # Native Android requests may identify only as okhttp. Browser agents
        # include Mozilla; preserve the native label for existing mobile clients.
        fallback_agent = 'Android' if user.role == UserRole.STUDENT else 'Mozilla'
        agent = user_agent if user_agent and any(name in user_agent for name in ('Mozilla', 'Android', 'iPhone', 'iPad')) else fallback_agent
        track(db, user, token, decode_token(token), agent)
    return LoginResponse(access_token=token,token_type="bearer",user=user)


BROWSER_COOKIE = "aims_web_session"
BROWSER_COOKIE_PATH = "/api/v1/auth"


def _secure_cookie(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    # Permit plain HTTP only for development or a loopback-only browser session.
    return not settings.DEBUG and request.url.hostname not in {"localhost", "127.0.0.1", "::1"}


def _set_browser_cookie(request: Request, response: Response, token: str, remember: bool):
    max_age = None
    if remember:
        expires = decode_token(token)["exp"]
        max_age = max(0, int(expires - datetime.now(timezone.utc).timestamp()))
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(BROWSER_COOKIE, token, path=BROWSER_COOKIE_PATH, max_age=max_age,
                        secure=_secure_cookie(request), httponly=True, samesite="strict")


def _login_response(user: User, request: Request, response: Response, remember: bool | None):
    selected = request.headers.get("X-AIMS-Web-Role")
    role = "company" if user.role == UserRole.HTE_SUPERVISOR else user.role.value
    if selected is not None and selected != role:
        raise HTTPException(403, "This account does not have access to the selected workspace.")
    result = _token_response(user, request.headers.get("user-agent"), remember)
    if selected is not None:
        _set_browser_cookie(request, response, result.access_token, remember is True)
    return result


class BrowserSessionOptions(BaseModel):
    remember_me: bool = False


def _require_browser_header(request: Request):
    # Browsers preflight this header. Untrusted origins cannot read a bearer.
    if request.headers.get("X-AIMS-Browser") != "1":
        raise HTTPException(403, "Open AIMS to continue.")


@router.get("/browser-session", response_model=LoginResponse | None,
            dependencies=[Depends(_require_browser_header)])
def restore_browser_session(request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    token = request.cookies.get(BROWSER_COOKIE)
    if not token or auth_session_service.is_mobile_token(token):
        return None
    user = _user_from_access_token(token, db, request.headers.get("user-agent", ""))
    return LoginResponse(access_token=token, user=user)


@router.post("/browser-session", response_model=LoginResponse,
             dependencies=[Depends(_require_browser_header)])
def adopt_browser_session(options: BrowserSessionOptions, request: Request, response: Response,
                          token: str = Depends(oauth2_scheme), user: User = Depends(get_current_user)):
    # Upgrade an existing browser login without extending its original expiry.
    if auth_session_service.is_mobile_token(token):
        raise HTTPException(403, "Sign in through the web to continue.")
    _set_browser_cookie(request, response, token, options.remember_me)
    return LoginResponse(access_token=token, user=user)


def _authenticate(
    db: Session,
    request: Request,
    identifier: str,
    password: str,
    mobile: bool | None,
) -> User:
    identifier = identifier.strip()
    if mobile is False and identifier.lower() == "admin":
        identifier = "admin@aims.local"

    user = None
    if identifier:
        if mobile is True:
            user = db.query(User).filter(User.student_id == identifier).first()
        if user is None:
            user = db.query(User).filter(func.lower(User.email) == identifier.lower()).first()
        if user is None and mobile is None:
            user = db.query(User).filter(User.student_id == identifier).first()

    password_hash = user.hashed_password if user is not None else None
    reservations = login_throttle.reserve(db, request, identifier, user.id if user is not None else None)
    if password_hash is None or not verify_password(password, password_hash):
        raise HTTPException(status_code=401, detail="Invalid credentials")

    login_throttle.refund(db, reservations)
    if user.hashed_password != password_hash:
        raise HTTPException(status_code=401, detail="Invalid credentials")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Account is disabled")

    if mobile and user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=403,
            detail="Please use the web application",
        )

    if mobile is False and user.role == UserRole.STUDENT:
        raise HTTPException(
            status_code=403,
            detail="Please use the student workspace or mobile application",
        )

    return user


@router.post(
    "/register/student",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register_student(
    user_data: StudentCreate,
    db: Session = Depends(get_db),
):
    if not user_data.student_id or not user_data.student_id.strip():
        raise HTTPException(
            status_code=400,
            detail="Student ID is required",
        )

    email = str(user_data.email).strip().lower()
    student_id = user_data.student_id.strip()

    if db.query(User).filter(
        func.lower(User.email) == email
    ).first():
        raise HTTPException(
            status_code=409,
            detail="Email already registered",
        )

    if db.query(User).filter(
        User.student_id == student_id
    ).first():
        raise HTTPException(
            status_code=409,
            detail="Student ID already registered",
        )

    user = User(
        id=str(uuid.uuid4()),
        email=email,
        first_name=user_data.first_name.strip(),
        middle_name=_clean_middle_name(user_data.middle_name),
        last_name=user_data.last_name.strip(),
        phone=user_data.phone,
        student_id=student_id,
        gender=user_data.gender,
        hashed_password=get_password_hash(user_data.password),
        role=UserRole.STUDENT,
        is_active=True,
        is_verified=False,
    )

    db.add(user)

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Email or student ID already registered",
        ) from exc

    db.refresh(user)
    return user


@router.post(
    "/login/student",
    response_model=LoginResponse,
)
def login_student(
    login_data: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    user = _authenticate(
        db,
        request,
        login_data.email,
        login_data.password,
        mobile=True,
    )
    if (
        request.headers.get("X-AIMS-Mobile") == "1"
        and request.headers.get("X-AIMS-Web-Role") is None
        and request.headers.get("X-AIMS-Browser") is None
        and login_data.remember_me is None
        and auth_session_service.mobile_sessions_ready(db)
    ):
        token = auth_session_service.issue_mobile_session(db, user, request.headers.get("user-agent", ""))
        response.headers["Cache-Control"] = "no-store"
        return LoginResponse(access_token=token, user=user)

    return _login_response(user, request, response, login_data.remember_me)


@router.post(
    "/register/web",
    response_model=UserResponse,
    status_code=status.HTTP_201_CREATED,
)
async def register_web_user(
    user_data: UserCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    if user_data.role in (None, UserRole.STUDENT):
        raise HTTPException(
            status_code=400,
            detail="A non-student role is required",
        )

    email = str(user_data.email).strip().lower()

    if db.query(User).filter(
        func.lower(User.email) == email
    ).first():
        raise HTTPException(
            status_code=409,
            detail="Email already registered",
        )

    user = User(
        id=str(uuid.uuid4()),
        email=email,
        first_name=user_data.first_name.strip(),
        middle_name=_clean_middle_name(user_data.middle_name),
        last_name=user_data.last_name.strip(),
        phone=user_data.phone,
        hashed_password=get_password_hash(user_data.password),
        role=UserRole(user_data.role),
        is_active=True,
        is_verified=True,
    )

    db.add(user)

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Email already registered",
        ) from exc

    db.refresh(user)
    return user


@router.post(
    "/login/web",
    response_model=LoginResponse,
)
def login_web_user(
    login_data: LoginRequest,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
):
    user = _authenticate(
        db,
        request,
        login_data.email,
        login_data.password,
        mobile=False,
    )
    return _login_response(user, request, response, login_data.remember_me)


@router.post("/login/form")
def login_user_form(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    db: Session = Depends(get_db),
):
    user = _authenticate(db, request, form_data.username, form_data.password, mobile=None)

    token = _token_response(user)

    return {
        "access_token": token.access_token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "email": user.email,
            "first_name": user.first_name,
            "middle_name": user.middle_name,
            "last_name": user.last_name,
            "role": user.role.value,
            "student_id": user.student_id,
        },
    }


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    current_user: User = Depends(get_current_user),
):
    return current_user


@router.put("/me", response_model=UserResponse)
async def update_current_user(
    user_data: UserUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if (
        current_user.role == UserRole.STUDENT
        and "gender" in user_data.model_fields_set
        and user_data.gender is None
    ):
        raise HTTPException(status_code=422, detail="Select Male or Female.")

    for field in (
        "first_name",
        "middle_name",
        "last_name",
        "phone",
        "gender",
        "avatar_url",
    ):
        if field in user_data.model_fields_set:
            if field == "avatar_url":
                # Avatar changes must use the authenticated upload API.
                continue

            value = getattr(user_data, field)
            if field == "middle_name":
                value = _clean_middle_name(value)
            setattr(current_user, field, value)

    if (
        "student_id" in user_data.model_fields_set
        and user_data.student_id != current_user.student_id
    ):
        raise HTTPException(
            status_code=403,
            detail="Contact your coordinator to correct your student ID",
        )

    db.commit()
    db.refresh(current_user)
    return current_user


@router.post("/change-password")
async def change_password(
    password_data: ChangePassword,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.refresh(current_user, with_for_update=True)
    if not verify_password(
        password_data.current_password,
        current_user.hashed_password,
    ):
        raise HTTPException(
            status_code=401,
            detail="Current password is incorrect",
        )

    if verify_password(
        password_data.new_password,
        current_user.hashed_password,
    ):
        raise HTTPException(
            status_code=400,
            detail="New password must differ from current password",
        )

    current_user.hashed_password = get_password_hash(
        password_data.new_password
    )

    from app.models.password_reset import PasswordResetRevocation
    from app.services.auth_session_service import now
    from sqlalchemy import inspect
    if inspect(db.connection()).has_table('password_reset_revocations'):
        marker=db.get(PasswordResetRevocation,current_user.id)
        if marker is None: marker=PasswordResetRevocation(user_id=current_user.id);db.add(marker)
        marker.reset_at=now()
    db.commit()
    return {"message": "Password changed successfully"}


def _password_fingerprint(user: User) -> str:
    return hashlib.sha256(
        user.hashed_password.encode("utf-8")
    ).hexdigest()


@router.post("/forgot-password")
async def forgot_password(
    request: ForgotPasswordRequest,
    db: Session = Depends(get_db),
):
    if not email_is_configured() or not settings.PASSWORD_RESET_URL:
        raise HTTPException(
            status_code=503,
            detail="Password reset email service is not configured",
        )

    user = db.query(User).filter(
        func.lower(User.email) == str(request.email).lower()
    ).first()

    if user is not None and user.is_active:
        token = create_access_token(
            {
                "sub": user.id,
                "purpose": "password_reset",
                "pwd": _password_fingerprint(user),
            },
            expires_delta=timedelta(minutes=15),
        )

        try:
            await asyncio.to_thread(
                send_action_email,
                user.email,
                "Reset your AIMS password",
                "This link expires in 15 minutes.",
                settings.PASSWORD_RESET_URL,
                token,
            )
        except Exception:
            logger.exception(
                "Failed to send AIMS password reset email"
            )

    return {"message": GENERIC_RESET_MESSAGE}


@router.post("/reset-password")
async def reset_password(
    request: ResetPasswordRequest,
    db: Session = Depends(get_db),
):
    try:
        payload = decode_token(request.token)
    except HTTPException as exc:
        raise HTTPException(
            status_code=400,
            detail="Invalid or expired reset token",
        ) from exc

    if (
        payload.get("purpose") != "password_reset"
        or not payload.get("sub")
        or not payload.get("pwd")
    ):
        raise HTTPException(
            status_code=400,
            detail="Invalid or expired reset token",
        )

    user = db.query(User).filter(
        User.id == payload["sub"],
        User.is_active.is_(True),
    ).with_for_update().first()

    if user is None or payload["pwd"] != _password_fingerprint(user):
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Invalid or expired reset token",
        )

    if verify_password(
        request.new_password,
        user.hashed_password,
    ):
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="New password must differ from current password",
        )

    user.hashed_password = get_password_hash(
        request.new_password
    )

    db.commit()
    return {"message": "Password reset successfully"}


@router.post("/request-email-verification")
async def request_email_verification(
    current_user: User = Depends(get_current_user),
):
    if current_user.is_verified:
        return {"message": "Email is already verified"}

    if not email_is_configured() or not settings.EMAIL_VERIFICATION_URL:
        raise HTTPException(
            status_code=503,
            detail="Email verification service is not configured",
        )

    token = create_access_token(
        {
            "sub": current_user.id,
            "purpose": "email_verification",
            "email": current_user.email,
        },
        expires_delta=timedelta(hours=24),
    )

    try:
        await asyncio.to_thread(
            send_action_email,
            current_user.email,
            "Verify your AIMS email",
            "This verification link expires in 24 hours.",
            settings.EMAIL_VERIFICATION_URL,
            token,
        )
    except Exception as exc:
        logger.exception("Failed to send verification email")
        raise HTTPException(
            status_code=503,
            detail="Could not send verification email",
        ) from exc

    return {"message": "Verification email sent"}


@router.post("/verify-email")
async def verify_email(
    request: TokenRequest,
    db: Session = Depends(get_db),
):
    try:
        payload = decode_token(request.token)
    except HTTPException as exc:
        raise HTTPException(
            status_code=400,
            detail="Invalid or expired verification token",
        ) from exc

    if payload.get("purpose") != "email_verification":
        raise HTTPException(
            status_code=400,
            detail="Invalid verification token",
        )

    user = db.query(User).filter(
        User.id == payload.get("sub"),
        User.is_active.is_(True),
    ).first()

    if (
        user is None
        or user.email.lower()
        != str(payload.get("email", "")).lower()
    ):
        raise HTTPException(
            status_code=400,
            detail="Invalid verification token",
        )

    user.is_verified = True
    db.commit()

    return {"message": "Email verified successfully"}


@router.post(
    "/verify-email/{user_id}",
    status_code=410,
    deprecated=True,
)
async def legacy_verify_email_disabled(user_id: str):
    raise HTTPException(
        status_code=410,
        detail="Use /request-email-verification and /verify-email",
    )
