
"""Authentication helpers for AIMS."""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
import jwt
from jwt import InvalidTokenError
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.models.user import User, UserRole


pwd_context = CryptContext(
    schemes=["argon2", "bcrypt"],
    deprecated="auto"
)

oauth2_scheme = OAuth2PasswordBearer(
    tokenUrl="/api/v1/auth/login/form"
)

def verify_password(
    plain_password: str,
    hashed_password: str
) -> bool:
    return pwd_context.verify(
        plain_password,
        hashed_password
    )


def get_password_hash(password: str) -> str:
    return pwd_context.hash(password)


def create_access_token(
    data: Dict[str, Any],
    expires_delta: Optional[timedelta] = None
) -> str:
    claims = data.copy()
    import uuid
    claims.setdefault("iat", datetime.now(timezone.utc).timestamp())
    claims.setdefault("jti", str(uuid.uuid4()))

    claims["exp"] = datetime.now(timezone.utc) + (
        expires_delta
        if expires_delta is not None
        else timedelta(
            minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES
        )
    )

    return jwt.encode(
        claims,
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM
    )


def decode_token(token: str) -> Dict[str, Any]:
    try:
        return jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM]
        )

    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
            headers={"WWW-Authenticate": "Bearer"}
        ) from exc


def _user_from_access_token(
    token: str,
    db: Session,
    agent: str = ""
) -> User:
    from app.services.auth_session_service import authenticate_mobile_session, is_mobile_token, track

    if is_mobile_token(token):
        user = authenticate_mobile_session(db, token)
        db.info["notification_actor_id"] = user.id
        return user

    payload = decode_token(token)

    # Password-reset and verification tokens cannot access APIs.
    if payload.get("purpose") not in (None, "access"):
        raise HTTPException(
            status_code=401,
            detail="Invalid access token"
        )

    user_id = payload.get("sub")

    if not isinstance(user_id, str) or not user_id:
        raise HTTPException(
            status_code=401,
            detail="Invalid access token"
        )

    user = db.query(User).filter(
        User.id == user_id
    ).first()

    if user is None or not user.is_active:
        raise HTTPException(
            status_code=401,
            detail="Invalid authentication credentials"
        )

    # Password-bound access tokens are invalid after any password change.
    import hashlib, hmac
    claimed_password = payload.get('pwd')
    if claimed_password is not None:
        if not isinstance(claimed_password, str) or not hmac.compare_digest(claimed_password, hashlib.sha256(user.hashed_password.encode()).hexdigest()):
            raise HTTPException(401, 'Please sign in again after changing your password')
    else:
        # Revoke pre-upgrade tokens after an OTP reset, without blocking migration rollout.
        from sqlalchemy import inspect
        from app.models.password_reset import PasswordResetRevocation
        if inspect(db.connection()).has_table('password_reset_revocations') and db.get(PasswordResetRevocation, user.id):
            raise HTTPException(401, 'Please sign in again after resetting your password')

    track(db, user, token, payload, agent)
    db.info["notification_actor_id"] = user.id
    return user


def get_current_user(
    request: Request,
    token: str = Depends(oauth2_scheme),
    db: Session = Depends(get_db)
) -> User:
    return _user_from_access_token(token, db, request.headers.get("user-agent", ""))


def require_role(required_role: str):
    """Require a role, with an administrator override."""

    async def role_checker(
        current_user: User = Depends(get_current_user)
    ) -> User:
        role = UserRole(current_user.role)

        if role not in (
            UserRole(required_role),
            UserRole.ADMIN
        ):
            raise HTTPException(
                status_code=403,
                detail="Insufficient permissions"
            )

        return current_user

    return role_checker
