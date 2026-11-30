"""Shared EmailJS transport and cross-worker provider pacing."""
import hashlib
import hmac
import json
import time
import urllib.request
from datetime import datetime, timezone

from sqlalchemy import text

from app.core.config import settings
from app.models.password_reset import PasswordResetLimit


def lock(db, key):
    if db.bind.dialect.name == 'postgresql':
        number = int.from_bytes(hashlib.sha256(key.encode()).digest()[:8], 'big', signed=True)
        db.execute(text('SELECT pg_advisory_xact_lock(:key)'), {'key': number})


def configured(template_id):
    return bool(settings.EMAILJS_SERVICE_ID and template_id and settings.EMAILJS_PUBLIC_KEY)


def transport_lock(db):
    key = hmac.new(settings.SECRET_KEY.encode(), b'aims-reset:limit:emailjs-send', hashlib.sha256).hexdigest()
    lock(db, key)
    return key


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def send_template(db, template_id, parameters, *, user_agent):
    if not configured(template_id):
        raise RuntimeError('EmailJS template is not configured')
    key = transport_lock(db)
    row = db.query(PasswordResetLimit).filter_by(key=key).with_for_update().first()
    if row is not None:
        delay = 1.05 - (utcnow() - row.last_at).total_seconds()
        if delay > 0:
            time.sleep(min(delay, 1.05))
    else:
        row = PasswordResetLimit(key=key, window_started_at=utcnow(), last_at=utcnow(), count=0)
        db.add(row)
    row.last_at = utcnow()

    payload = {'service_id': settings.EMAILJS_SERVICE_ID, 'template_id': template_id,
               'user_id': settings.EMAILJS_PUBLIC_KEY, 'template_params': parameters}
    if settings.EMAILJS_PRIVATE_KEY:
        payload['accessToken'] = settings.EMAILJS_PRIVATE_KEY
    request = urllib.request.Request(
        'https://api.emailjs.com/api/v1.0/email/send', data=json.dumps(payload).encode(),
        headers={'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': user_agent},
        method='POST',
    )
    with urllib.request.urlopen(request, timeout=8) as response:
        if response.status != 200:
            raise RuntimeError('Email provider did not accept the request')
