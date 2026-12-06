"""Server-timed, non-overlapping unpaid breaks; shared net-hours calculation."""
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException

LOCAL = timezone(timedelta(hours=8))

def instant(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('Timezone required')
    return parsed.astimezone(timezone.utc)

def worked_intervals(row, time_in, time_out):
    start = datetime.combine(row.date.date(), time_in, tzinfo=LOCAL)
    end = datetime.combine(row.date.date(), time_out, tzinfo=LOCAL)
    previous = start
    intervals = []
    try:
        for period in row.break_periods or []:
            if not period.get('ended_at'):
                raise HTTPException(409, 'End your break before clocking out')
            began, ended = instant(period['started_at']), instant(period['ended_at'])
            if not start <= began <= ended <= end or began < previous:
                raise ValueError('Break outside attendance or overlapping')
            intervals.append((previous, began))
            previous = ended
    except (KeyError, TypeError, ValueError):
        raise HTTPException(422, 'Attendance times must include all recorded breaks in order')
    if end <= start:
        raise HTTPException(422, 'Invalid attendance duration')
    intervals.append((previous, end))
    return intervals


def net_work_seconds(row, time_in, time_out):
    return sum((end - start).total_seconds() for start, end in worked_intervals(row, time_in, time_out))


def attendance_hours(row, time_in, time_out):
    """Store regular hours for credit and retain the unpaid-break-adjusted overtime separately."""
    intervals = worked_intervals(row, time_in, time_out)
    boundary = row.scheduled_end_at
    if boundary is None:
        row.overtime = None
        return round(sum((end - start).total_seconds() for start, end in intervals) / 3600, 2)
    cutoff = datetime.combine(row.date.date(), boundary, tzinfo=LOCAL)
    regular_intervals = [(start, min(end, cutoff)) for start, end in intervals if min(end, cutoff) > start]
    regular = sum((end - start).total_seconds() for start, end in regular_intervals)
    extra = [(max(start, cutoff), end) for start, end in intervals if end > max(start, cutoff)]
    seconds = sum((end - start).total_seconds() for start, end in extra)
    row.overtime = {
        'seconds': int(seconds),
        'regular_end': regular_intervals[-1][1].astimezone(LOCAL).time().isoformat() if regular_intervals else None,
        'start': extra[0][0].astimezone(LOCAL).time().isoformat(),
        'end': extra[-1][1].astimezone(LOCAL).time().isoformat(),
        'company_decision': None,
        'coordinator_decision': None,
    } if seconds else None
    return round(regular / 3600, 2)


def net_hours(row, time_in, time_out):
    return round(net_work_seconds(row, time_in, time_out) / 3600, 2)


def approved_demo_seconds(records):
    seconds = 0
    for record in records:
        try:
            worked = net_work_seconds(record, record.time_in, record.time_out)
            seconds += max(0, worked - (getattr(record, 'overtime', None) or {}).get('seconds', 0))
        except HTTPException:
            # Legacy or inconsistent clock times cannot count toward a minute-based target.
            continue
    return seconds


def demo_hour_progress(target_minutes, approved_records):
    target_seconds = target_minutes * 60
    approved_seconds = approved_demo_seconds(approved_records)
    remaining = round(max(0, target_seconds - approved_seconds) / 3600, 2)
    return remaining, min(100, int(approved_seconds / target_seconds * 100))
