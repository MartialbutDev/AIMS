"""Printable monthly Daily Time Record forms for both export roles."""
from calendar import day_abbr, month_name, monthrange
from collections import defaultdict
from datetime import date, datetime, time
from math import isfinite

import pymupdf as fitz

from app.models.application import Application
from app.models.company import Company
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.models.internship_completion import InternshipCompletionCase
from app.models.internship_reminder import (
    AttendanceAbsenceRequest, AttendanceReminderSchedule, AttendanceScheduleException, CompanyAttendanceHoliday,
)
from app.services.attendance_breaks import LOCAL, instant
from app.services.internship_reminders import (
    absence_requests_available, company_holidays_available, exceptions_available, scheduled_attendance_day,
)

WIDTH, HEIGHT = fitz.paper_size("a4")
MARGIN = 30
COLUMN_WIDTHS = (34, 42, 46, 42, 46, 53, 39, 49, 49, 46, 89)
HEADERS = ("Day", "AM\nArrival", "AM\nDeparture", "PM\nArrival", "PM\nDeparture",
           "Late /\nUndertime", "Total", "Overtime\nArrival", "Overtime\nDeparture", "Overtime\nTotal", "Remarks")
CERTIFICATION = (
    "I certify on my honor that this is a true and correct report of the hours I worked. "
    "I recorded my arrival and departure times daily as I arrived at and left the office."
)
INK = (0.09, 0.12, 0.18)
LATE_INK = (0.68, 0.09, 0.13)
RULE = (0.65, 0.68, 0.73)
SHADE = (0.91, 0.93, 0.96)
FOOTER_INK = (0.47, 0.48, 0.51)
NOON = time(12)
LUNCH_END = time(13)
ROWS_PER_PAGE = 31
WEEKDAY_MARKS = ("M", "T", "W", "Th", "F", "Sa", "Su")
CALENDAR_REMARKS = {
    "holiday": "Holiday",
    "company_holiday": "Holiday",
    "approved_absence": "On leave",
    "shift_change": "Shift changed",
}


def clock(value):
    return value.strftime("%I:%M %p").lstrip("0") if value else ""


def recorded_hours(record):
    hours = record.total_hours
    return hours if hours is not None and isfinite(hours) and 0 < hours <= 24 else 0


def noon_break(record):
    """Use a real break through noon when available. Other breaks still affect net hours."""
    if not record.time_in or not record.time_out:
        return None
    day = record.date.date()
    clock_in = datetime.combine(day, record.time_in, tzinfo=LOCAL)
    clock_out = datetime.combine(day, record.time_out, tzinfo=LOCAL)
    noon = datetime.combine(day, NOON, tzinfo=LOCAL)
    for period in record.break_periods or []:
        try:
            start = instant(period["started_at"]).astimezone(LOCAL)
            end = instant(period["ended_at"]).astimezone(LOCAL)
        except (AttributeError, KeyError, TypeError, ValueError):
            continue
        if clock_in < start <= noon <= end < clock_out and start < end:
            return start.time(), end.time()
    return None


def attendance_remark(record):
    if record is None:
        return ""
    status = getattr(record.status, "value", record.status)
    if record.company_status == "disputed":
        return "Attendance disputed"
    if status == "rejected":
        return "Returned for correction"
    return "Missing clock-out" if record.time_out is None else ""


def record_values(day, record, calendar_remark=""):
    day = f"{day.day} ({WEEKDAY_MARKS[day.weekday()]})" if isinstance(day, date) else str(day)
    if record is None:
        return (day,) + ("",) * 9 + (calendar_remark,)
    overtime = getattr(record, 'overtime', None)
    start, end = record.time_in, record.time_out
    if overtime:
        end = time.fromisoformat(overtime['regular_end']) if overtime['regular_end'] else None
        if end is None:
            start = None
    pause = noon_break(record)
    am_in = start if start and start < NOON else None
    am_out = pause[0] if pause and end and pause[1] < end else end if end and end < NOON else None
    pm_in = pause[1] if pause and end and pause[1] < end else start if start and start >= NOON else None
    pm_out = end if end and end >= NOON else None
    remark = "\n".join(filter(None, (calendar_remark, attendance_remark(record))))
    hours = recorded_hours(record)
    extra = ("", "", "")
    if overtime:
        label = 'OT approved' if overtime['coordinator_decision'] == 'approved' else (
            'OT declined' if 'declined' in (overtime['company_decision'], overtime['coordinator_decision']) else 'OT pending'
        )
        remark = "\n".join(filter(None, (remark, label)))
        extra = (clock(time.fromisoformat(overtime['start'])), clock(time.fromisoformat(overtime['end'])),
                 f"{overtime['seconds'] / 3600:.2f}")
    return (day, clock(am_in), clock(am_out), clock(pm_in), clock(pm_out), "",
            f"{hours:.2f}" if hours else "", *extra, remark)


def scheduled_work_periods(planned):
    if planned is None:
        return ()
    start, end = planned.clock_in_at, planned.clock_out_at
    if start is None or end is None or end <= start:
        return ()
    if start < NOON and end > LUNCH_END:
        return ((start, NOON), (LUNCH_END, end))
    return ((start, end),)


def late_undertime(workday, record, planned):
    if record is None or record.time_in is None:
        return ""

    # Count only scheduled work before arrival or after departure.
    late = undertime = 0
    for start, end in scheduled_work_periods(planned):
        late_end = min(record.time_in, end)
        if late_end > start:
            late += (datetime.combine(workday, late_end) - datetime.combine(workday, start)).total_seconds()
        if record.time_out is not None:
            undertime_start = max(start, record.time_in, record.time_out)
            if undertime_start < end:
                undertime += (datetime.combine(workday, end) - datetime.combine(workday, undertime_start)).total_seconds()

    labels = []
    for seconds, label in ((late, "late"), (undertime, "undertime")):
        if seconds:
            hours, minutes = divmod(int(seconds) // 60, 60)
            duration = " ".join(filter(None, (f"{hours}h" if hours else "", f"{minutes}m" if minutes else "")))
            labels.append(f"{duration or '<1m'} {label}")
    return "\n".join(labels)


def below_shift_target(workday, record, planned):
    if record is None or record.time_out is None:
        return False
    periods = scheduled_work_periods(planned)
    hours = record.total_hours
    if not periods or hours is None or not isfinite(hours) or not 0 <= hours <= 24:
        return False
    scheduled_seconds = sum(
        (datetime.combine(workday, end) - datetime.combine(workday, start)).total_seconds()
        for start, end in periods
    )
    return hours < round(scheduled_seconds / 3600, 2)


def write_text(page, box, value, *, size=8, bold=False, align="left", color=INK):
    if not value:
        return
    x0, y0, x1, y1 = box
    fontname = "hebo" if bold else "helv"
    value = " ".join(str(value).split()) if "\n" not in str(value) else str(value)
    lines = value.splitlines()
    baseline = (y0 + y1) / 2 + size * 0.34 - (len(lines) - 1) * size * 0.54
    for line in lines:
        available = x1 - x0 - 8
        actual = size
        length = fitz.get_text_length(line, fontname=fontname, fontsize=size)
        if length > available:
            actual = max(6, size * available / length)
            if fitz.get_text_length(line, fontname=fontname, fontsize=actual) > available:
                while line and fitz.get_text_length(line + "...", fontname=fontname, fontsize=actual) > available:
                    line = line[:-1]
                line = line.rstrip() + "..."
        width = fitz.get_text_length(line, fontname=fontname, fontsize=actual)
        x = (x0 + x1 - width) / 2 if align == "center" else x0 + 4
        page.insert_text((x, baseline), line, fontsize=actual, fontname=fontname, color=color)
        baseline += size * 1.08


def table_row(page, y, height, values, *, shaded=False, header=False, red_columns=()):
    x = MARGIN
    for index, (width, value) in enumerate(zip(COLUMN_WIDTHS, values)):
        box = (x, y, x + width, y + height)
        page.draw_rect(box, color=RULE, fill=SHADE if shaded else None, width=0.45)
        highlight = index in red_columns
        write_text(page, box, value, size=8 if header else 7.5, bold=shaded or highlight,
                   align="left" if index == 10 and not header else "center", color=LATE_INK if highlight else INK)
        x += width
    return y + height


def details_grid(page, student_name, position, office, month, year):
    right = MARGIN + sum(COLUMN_WIDTHS)
    middle = (MARGIN + right) / 2
    for left, edge, fields in (
        (MARGIN, middle, (("Name", student_name), ("Office", office))),
        (middle, right, (("Position", position), ("Month/Year", f"{month_name[month]} {year}"))),
    ):
        for index, (label, value) in enumerate(fields):
            y = 64 + index * 15
            box = (left, y, left + 88, y + 15)
            value_box = (left + 88, y, edge, y + 15)
            page.draw_rect(box, color=RULE, width=0.5)
            page.draw_rect(value_box, color=RULE, width=0.5)
            write_text(page, box, label, bold=True)
            write_text(page, value_box, value)


def schedule_label(schedule):
    if schedule is None:
        return "Work Schedule: Not configured"
    labels = ", ".join(day_abbr[day] for day in sorted(schedule.workdays))
    return f"Work Schedule: {labels}, {clock(schedule.clock_in_at)} to {clock(schedule.clock_out_at)}"


def render_page(page, student_name, metadata, year, month, page_rows, *, exported_on, continuation):
    company, office, position, schedule = metadata
    width = MARGIN + sum(COLUMN_WIDTHS)

    def line(y, value, **options):
        write_text(page, (MARGIN, y, width, y + 14), value, **options)

    line(14, company or "Company not recorded", size=12, bold=True, align="center")
    line(33, "Daily Time Record", size=19, bold=True, align="center")
    details_grid(page, student_name, position, office, month, year)
    line(99, schedule_label(schedule), bold=True)

    y = table_row(page, 118, 25, HEADERS, shaded=True, header=True)
    for day, record, remark, planned in page_rows:
        values = record_values(day, record, remark)
        red_columns = set()
        scheduled_start = planned.clock_in_at if planned else None
        if record is not None and record.time_in and scheduled_start and record.time_in > scheduled_start:
            arrival = 1 if record.time_in < NOON else 3
            red_columns.add(arrival if values[arrival] else 7)
        shortfall = late_undertime(day, record, planned)
        if shortfall:
            values = (*values[:5], shortfall, *values[6:])
            red_columns.add(5)
        if below_shift_target(day, record, planned):
            red_columns.add(6)
            if not values[6]:
                values = (*values[:6], "0.00", *values[7:])
        y = table_row(page, y, 17.5, values, red_columns=red_columns)
    total = sum(recorded_hours(record) for _, record, _, _ in page_rows if record is not None)
    overtime_seconds = sum((getattr(record, 'overtime', None) or {}).get('seconds', 0) for _, record, _, _ in page_rows)
    overtime_total = f"{overtime_seconds / 3600:.2f}" if overtime_seconds else ""
    y = table_row(page, y, 13, ("TOTAL", "", "", "", "", "", f"{total:.2f}", "", "", overtime_total,
                                 "Page total" if continuation else ""), shaded=True)
    line(y + 12, CERTIFICATION, size=8)

    middle = (MARGIN + width) / 2
    signature_y = y + 56
    for center, role in (
        (middle - 123, "Intern Signature"),
        (middle + 123, "Director / Company Supervisor"),
    ):
        left, right = center - 100, center + 100
        page.draw_line((left, signature_y), (right, signature_y), color=INK, width=0.6)
        write_text(page, (left, signature_y + 2, right, signature_y + 16),
                   role, align="center")

    if overtime_seconds:
        line(HEIGHT - 56, "Overtime is shown separately and is excluded from internship credit.", size=7)
    write_text(page, (MARGIN, HEIGHT - 33, width, HEIGHT - 18),
               f"{exported_on:%d %B %Y}", size=7, color=FOOTER_INK)


def printed_name(user):
    return " ".join(filter(None, (user.first_name, user.middle_name, user.last_name)))


def calendar_inputs(db, placements, months):
    if not placements:
        return {}, {}, set(), {}
    placement_ids = {row[0].id for row in placements}
    company_ids = {row[0].company_id for row in placements}
    first_year, first_month = min(key[:2] for key in months)
    last_year, last_month = max(key[:2] for key in months)
    first_day = date(first_year, first_month, 1)
    last_day = date(last_year, last_month, monthrange(last_year, last_month)[1])
    exceptions = defaultdict(dict)
    holidays = {}
    absences = set()
    if exceptions_available(db):
        model = AttendanceScheduleException
        for row in db.query(model).filter(model.deployment_id.in_(placement_ids),
                                         model.workday.between(first_day, last_day)):
            exceptions[row.deployment_id][row.workday] = row
    if company_holidays_available(db):
        model = CompanyAttendanceHoliday
        holidays = {(row.company_id, row.workday): row for row in db.query(model).filter(
            model.company_id.in_(company_ids), model.workday.between(first_day, last_day))}
    if absence_requests_available(db):
        model = AttendanceAbsenceRequest
        absences = set(db.query(model.deployment_id, model.workday).filter(
            model.deployment_id.in_(placement_ids), model.status == "approved",
            model.workday.between(first_day, last_day)))
    confirmation = InternshipCompletionCase
    completed_ids = {row[0].id for row in placements if row[0].status == DeploymentStatus.COMPLETED}
    ends = {}
    if completed_ids:
        for deployment_id, data in db.query(confirmation.deployment_id, confirmation.company_confirmation).filter(
            confirmation.deployment_id.in_(completed_ids), confirmation.status == "completed",
        ):
            end = (data or {}).get("end_date")
            if end:
                try:
                    ends[deployment_id] = date.fromisoformat(end)
                except (ValueError, TypeError):
                    pass
    return exceptions, holidays, absences, ends


def generate_dtr_pdf(db, student, records, term):
    placements = db.query(InternshipDeployment, Company, Application.position, AttendanceReminderSchedule).join(
        Company, Company.id == InternshipDeployment.company_id
    ).join(
        Application, Application.id == InternshipDeployment.application_id
    ).outerjoin(
        AttendanceReminderSchedule, AttendanceReminderSchedule.deployment_id == InternshipDeployment.id
    ).filter(
        InternshipDeployment.student_id == student.id, InternshipDeployment.academic_year == term[0],
        InternshipDeployment.semester == term[1],
    ).all()
    by_id = {row[0].id: row for row in placements}
    student_name = printed_name(student)
    eligible = [row for row in placements if row[0].status in (DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED)]
    months = defaultdict(lambda: defaultdict(list))
    last_attendance = {}
    for record in records:
        day = record.date.date()
        key = record.deployment_id
        if key is None:
            possible = [row[0].id for row in eligible if row[0].deployment_date and row[0].deployment_date <= day]
            if len(possible) == 1:
                key = possible[0]
        key = key if key in by_id else None
        months[(day.year, day.month, key)][day.day].append(record)
        if key is not None:
            last_attendance[key] = max(day, last_attendance.get(key, day))
    exceptions, holidays, absences, completion_ends = calendar_inputs(db, placements, months)
    non_working = {key for key, holiday in holidays.items() if not holiday.is_working}
    today = datetime.now(LOCAL).date()
    with fitz.open() as pdf:
        for (year, month, key), entries in sorted(months.items(), key=lambda item: (*item[0][:2], item[0][2] or "")):
            metadata = ("", "", "", None)
            calendar = {}
            holiday_labels = {}
            last_day = monthrange(year, month)[1]
            if key is not None:
                deployment, company, position, schedule = by_id[key]
                metadata = (company.name, company.address, position, schedule)
                end = today
                if deployment.status == DeploymentStatus.COMPLETED:
                    end = min(end, completion_ends.get(key, last_attendance[key]))
                if deployment.deployment_date and deployment.status in (DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED):
                    for day in range(1, last_day + 1):
                        workday = date(year, month, day)
                        if deployment.deployment_date <= workday <= end:
                            calendar[day] = scheduled_attendance_day(
                                deployment, schedule, workday, exceptions.get(key, {}), non_working, absences,
                            )
                            holiday = holidays.get((company.id, workday))
                            if holiday is not None:
                                holiday_labels[day] = holiday.name if not holiday.is_working else (
                                    f"{holiday.name} (working)"
                                )
            month_rows = []
            for day in range(1, last_day + 1):
                planned = calendar.get(day)
                remark = holiday_labels.get(day) or (CALENDAR_REMARKS.get(planned.status, "") if planned else "")
                for record in entries.get(day, [None]):
                    month_rows.append((date(year, month, day), record, remark, planned))
            for index in range(0, len(month_rows), ROWS_PER_PAGE):
                render_page(pdf.new_page(width=WIDTH, height=HEIGHT), student_name, metadata, year, month,
                            month_rows[index:index + ROWS_PER_PAGE],
                            exported_on=today, continuation=len(month_rows) > ROWS_PER_PAGE)
        return pdf.tobytes(garbage=3, deflate=True)
