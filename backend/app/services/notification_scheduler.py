
"""Scheduler for notification campaigns, internship reminders, and delivery."""

import asyncio
import logging
from datetime import datetime, timezone

from app.core.database import SessionLocal
from app.models.notification_campaign import NotificationCampaign
from app.services.notification_campaign_service import deliver_campaign
from app.services.internship_reminders import process_internship_reminders
from app.services.company_requests import process_updates as process_company_request_updates
from app.services.moa_alerts import process_moa_alerts
from app.services.faculty_signing import process_signature_reminders
from app.services.placement_reminders import process_placement_reminders
from app.services.internship_review_reminders import process_internship_review_reminders
from app.services.push_service import process_push_deliveries


SCHEDULER_INTERVAL_SECONDS = 5
SCHEDULER_BATCH_SIZE = 50
REMINDER_CHECK_INTERVAL_SECONDS = 60

logger = logging.getLogger(__name__)


def _utc_naive() -> datetime:
    return datetime.now(timezone.utc).replace(
        tzinfo=None
    )


def process_due_notification_campaigns(check_reminders: bool = True) -> int:
    db = SessionLocal()

    try:
        query = db.query(NotificationCampaign).filter(
            NotificationCampaign.status == "scheduled",
            NotificationCampaign.scheduled_at <= _utc_naive(),
        ).order_by(
            NotificationCampaign.scheduled_at,
            NotificationCampaign.created_at,
        )

        if (
            db.bind is not None
            and db.bind.dialect.name == "postgresql"
        ):
            query = query.with_for_update(
                skip_locked=True
            )

        campaigns = query.limit(
            SCHEDULER_BATCH_SIZE
        ).all()

        delivered = 0

        for campaign in campaigns:
            if deliver_campaign(
                db,
                campaign,
                _utc_naive(),
            ):
                delivered += 1

        db.commit()
        if check_reminders:
            try:
                process_internship_reminders(db)
            except Exception:
                db.rollback()
                logger.exception("Internship reminder check failed")
            try:
                process_company_request_updates(db)
            except Exception:
                db.rollback()
                logger.exception("Company request availability check failed")
            try:
                process_moa_alerts(db)
            except Exception:
                db.rollback()
                logger.exception("Company MOA alert check failed")
            try:
                process_signature_reminders(db)
            except Exception:
                db.rollback()
                logger.exception("Unsigned Letter of Intent reminder check failed")
            try:
                process_placement_reminders(db)
            except Exception:
                db.rollback()
                logger.exception("Placement reminder check failed")
            try:
                process_internship_review_reminders(db)
            except Exception:
                db.rollback()
                logger.exception("Internship review reminder check failed")
        # A transport failure must not block the other delivery channel.
        from app.services.notification_email_service import process_email_deliveries
        for worker in (process_push_deliveries, process_email_deliveries):
            try:
                worker(db)
            except Exception:
                db.rollback()
                logger.exception('Notification transport worker failed')
        return delivered

    except Exception:
        db.rollback()
        raise

    finally:
        db.close()


async def run_notification_scheduler() -> None:
    loop = asyncio.get_running_loop()
    next_reminder_check = loop.time()
    while True:
        try:
            tick = loop.time()
            check_reminders = tick >= next_reminder_check
            await asyncio.to_thread(process_due_notification_campaigns, check_reminders)
            if check_reminders:
                next_reminder_check = tick + REMINDER_CHECK_INTERVAL_SECONDS

        except Exception:
            logger.exception(
                "Scheduled in-app notification delivery failed"
            )

        await asyncio.sleep(
            SCHEDULER_INTERVAL_SECONDS
        )


if __name__ == "__main__":
    asyncio.run(
        run_notification_scheduler()
    )
