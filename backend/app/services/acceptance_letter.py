"""Public progress for a company decision's separate acceptance evidence."""


from app.models.application import ApplicationStatus


def acceptance_state(application, *, include_unrecorded=True):
    letter = application.acceptance_letter
    if letter is None:
        if not include_unrecorded or application.status != ApplicationStatus.ACCEPTED:
            return None
        letter = {}
    return {
        "status": letter.get("status", "missing"),
        "submission_id": letter.get("submission_id"),
        "group_copy": bool(letter.get("group_copy")),
        "review_notes": letter.get("review_notes"),
        "submitted_at": letter.get("submitted_at"),
    }
