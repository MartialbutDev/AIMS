"""Server-timed, non-overlapping unpaid breaks; shared net-hours calculation."""
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException

LOCAL = timezone(timedelta(hours=8))

def instant(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('Timezone required')
    return parsed.astimezone(timezone.utc)

def net_work_seconds(row, time_in, time_out):
    start = datetime.combine(row.date.date(), time_in, tzinfo=LOCAL)
    end = datetime.combine(row.date.date(), time_out, tzinfo=LOCAL)
    previous = start
    seconds = 0
    try:
        for period in row.break_periods or []:
            if not period.get('ended_at'):
                raise HTTPException(409, 'End your break before clocking out')
            began, ended = instant(period['started_at']), instant(period['ended_at'])
            if not start <= began <= ended <= end or began < previous:
                raise ValueError('Break outside attendance or overlapping')
            seconds += int((ended - began).total_seconds())
            previous = ended
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, 'Attendance times must include all recorded breaks in order')
    if end <= start or seconds > (end - start).total_seconds():
        raise HTTPException(422, 'Invalid attendance duration')
    return (end - start).total_seconds() - seconds


def net_hours(row, time_in, time_out):
    return round(net_work_seconds(row, time_in, time_out) / 3600, 2)


def approved_demo_seconds(records):
    seconds = 0
    for record in records:
        try:
            seconds += net_work_seconds(record, record.time_in, record.time_out)
        except HTTPException:
            # Legacy or inconsistent clock times cannot count toward a minute-based target.
            continue
    return seconds


def demo_hour_progress(target_minutes, approved_records):
    target_seconds = target_minutes * 60
    approved_seconds = approved_demo_seconds(approved_records)
    remaining = round(max(0, target_seconds - approved_seconds) / 3600, 2)
    return remaining, min(100, int(approved_seconds / target_seconds * 100))
