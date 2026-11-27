"""Public progress for a company decision's separate acceptance evidence."""


def acceptance_state(application):
    letter = application.acceptance_letter
    if letter is None:
        return None
    return {
        "status": letter.get("status", "missing"),
        "submission_id": letter.get("submission_id"),
        "review_notes": letter.get("review_notes"),
        "submitted_at": letter.get("submitted_at"),
    }


def acceptance_pending(application):
    state = acceptance_state(application)
    return state is not None and state["status"] != "verified"
