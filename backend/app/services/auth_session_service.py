"""Store token digests, never bearer tokens; serialize revocation on the user row."""
import hashlib
import secrets
from datetime import datetime, timezone, timedelta
from fastapi import HTTPException
from sqlalchemy import inspect
from app.models.auth_session import AuthSession, AuthSessionCutoff, SESSION_TABLES
from app.models.user import User, UserRole


MOBILE_SESSION_PREFIX = 'aims_mobile_'


def now(): return datetime.now(timezone.utc).replace(tzinfo=None)
def digest(token): return hashlib.sha256(token.encode()).hexdigest()
def fingerprint(user): return digest(user.hashed_password)


def ready(db, required=False):
    result = all(inspect(db.connection()).has_table(name) for name in SESSION_TABLES)
    if required and not result: raise HTTPException(503, 'Session management requires database activation')
    return result


def is_mobile_token(token: str) -> bool:
    return token.startswith(MOBILE_SESSION_PREFIX)


def mobile_sessions_ready(db) -> bool:
    if not ready(db):
        return False
    columns = inspect(db.connection()).get_columns(AuthSession.__tablename__)
    return any(column["name"] == "expires_at" and column["nullable"] for column in columns)


def issue_mobile_session(db, user, agent: str) -> str:
    ready(db, required=True)
    password_fingerprint = fingerprint(user)
    user = db.query(User).filter_by(id=user.id).populate_existing().with_for_update().one_or_none()
    if not user or not user.is_active or user.role != UserRole.STUDENT or fingerprint(user) != password_fingerprint:
        db.rollback()
        raise HTTPException(401, 'Sign in again to continue.')
    token = MOBILE_SESSION_PREFIX + secrets.token_urlsafe(32)
    current = now()
    label = 'iPhone / iPad' if 'iPhone' in agent or 'iPad' in agent else 'AIMS mobile app'
    db.add(AuthSession(id=digest(token), user_id=user.id, password_fingerprint=password_fingerprint,
                       label=label, created_at=current, last_seen_at=current))
    db.commit()
    return token


def authenticate_mobile_session(db, token: str) -> User:
    ready(db, required=True)
    session_id = digest(token)
    owner_id = db.query(AuthSession.user_id).filter_by(id=session_id, expires_at=None).scalar()
    user = None
    session = None
    if owner_id:
        user = db.query(User).filter_by(id=owner_id).populate_existing().with_for_update().one_or_none()
        session = db.get(AuthSession, session_id, populate_existing=True)
    if (not user or not user.is_active or user.role != UserRole.STUDENT or not session
            or session.revoked_at is not None or session.expires_at is not None
            or session.password_fingerprint != fingerprint(user)):
        db.rollback()
        raise HTTPException(401, 'This session has ended. Please sign in again.')

    current = now()
    if session.last_seen_at < current - timedelta(minutes=5):
        session.last_seen_at = current
    db.commit()
    return user


def track(db, user, token, claims, agent=''):
    # Authentication may fail before a response dependency can close its session.
    # Release row locks immediately so concurrent requests cannot wait on it.
    try:
        return _track(db, user, token, claims, agent)
    except BaseException:
        db.rollback()
        raise


def _track(db, user, token, claims, agent=''):
    if not ready(db): return None  # Compatibility while the migration is being deployed.
    db.query(User).filter_by(id=user.id).populate_existing().with_for_update().first()
    if claims.get('pwd') is not None and claims['pwd'] != fingerprint(user):
        raise HTTPException(401, 'Please sign in again after changing your password')
    id = digest(token)
    session = db.get(AuthSession, id, populate_existing=True)
    current = now()
    if session:
        if session.user_id != user.id or session.revoked_at or session.expires_at is None or session.expires_at <= current or session.password_fingerprint != fingerprint(user):
            raise HTTPException(401, 'This session has ended. Please sign in again.')
        if session.last_seen_at < current-timedelta(minutes=5): session.last_seen_at=current
    else:
        cutoff = db.get(AuthSessionCutoff, user.id, populate_existing=True)
        # Previously unknown tokens issued before logout-all cannot register again.
        issued = claims.get('iat')
        if cutoff and (not isinstance(issued, (int,float)) or issued <= cutoff.revoked_before.replace(tzinfo=timezone.utc).timestamp()):
            raise HTTPException(401, 'This session has ended. Please sign in again.')
        expires = datetime.fromtimestamp(claims['exp'], timezone.utc).replace(tzinfo=None)
        label = 'Android app / browser' if 'Android' in agent else 'iPhone / iPad' if any(x in agent for x in ('iPhone','iPad')) else 'Web browser' if 'Mozilla' in agent else 'AIMS session'
        session=AuthSession(id=id,user_id=user.id,password_fingerprint=fingerprint(user),label=label,
            created_at=current,last_seen_at=current,expires_at=expires)
        db.add(session)
    db.commit()
    return id


def revoke(db, user, current_id, target=None, others=False):
    try:
        return _revoke(db, user, current_id, target, others)
    except BaseException:
        db.rollback()
        raise


def _revoke(db, user, current_id, target=None, others=False):
    db.query(User).filter_by(id=user.id).with_for_update().first()
    current=now()
    query=db.query(AuthSession).filter_by(user_id=user.id)
    if others:
        query=query.filter(AuthSession.id != current_id)
        cutoff=db.get(AuthSessionCutoff,user.id)
        if cutoff is None: cutoff=AuthSessionCutoff(user_id=user.id);db.add(cutoff)
        cutoff.revoked_before=current
    else:
        query=query.filter(AuthSession.id == (target or current_id))
        if not query.first(): raise HTTPException(404, 'Session not found')
    query.filter(AuthSession.revoked_at.is_(None)).update({'revoked_at':current},synchronize_session=False)
    # Clear phone registrations when ending sessions. The current mobile session
    # reconnects its own phone after logout-other; other devices cannot re-register.
    from app.models.push import PushDevice, PushDelivery
    if inspect(db.connection()).has_table('push_devices'):
        devices=db.query(PushDevice).filter_by(user_id=user.id,active=True).all()
        for device in devices:
            device.active=False
            if inspect(db.connection()).has_table('push_deliveries'):
                db.query(PushDelivery).filter(PushDelivery.device_id==device.id,PushDelivery.status.in_(['queued','ticketed'])).update({'status':'cancelled'},synchronize_session=False)
    db.commit()
