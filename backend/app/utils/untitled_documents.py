"""Structural evidence for three document types commonly issued without titles."""
import re


_APPLICATION_INTENT = (
    r"(?:am (?:applying|seeking|interested in applying|submitting my application)|"
    r"(?:am writing|write) to (?:(?:formally )?apply|express my (?:interest|intent|intention)|submit my application)|"
    r"would like to (?:apply|express my (?:interest|intent|intention))|"
    r"(?:wish|intend|hope) to apply|seek|hereby submit my application)"
)
_OCR_INTENT_PRONOUN = re.compile(
    rf"^([ \t]*)\|(?=[ \t]+{_APPLICATION_INTENT}\b)", re.IGNORECASE | re.MULTILINE
)


def has_application_intent(text: str) -> bool:
    # Limit the request to a first-person statement in the same sentence as the placement.
    application_text = _OCR_INTENT_PRONOUN.sub(r"\1I", text)
    prose = ' '.join(application_text.split())
    return bool(re.search(
        rf"\bI {_APPLICATION_INTENT}\b[^.!?]{{0,110}}\b"
        r"(?:internships?|O\.?J\.?T\b|practicum|on[- ]the[- ]job training|"
        r"(?:student )?intern (?:position|role)|as (?:an? )?(?:student )?intern)\b",
        prose, re.I,
    ))


def has_plan_structure(text: str) -> bool:
    return all(re.search(pattern, text, re.I) for pattern in (
        r"\b(?:internship|ojt|practicum|on[- ]the[- ]job training)\b",
        r"\b(?:learning (?:objectives?|outcomes?)|training objectives?|competencies)\b",
        r"\b(?:activities|tasks|assignments|responsibilities)\b",
        r"\b(?:schedule|timeline|week\s*\d+|\d+\s*(?:hours|weeks))\b",
    ))


def body_candidates(text: str) -> set[str]:
    candidates = set()
    headings = {line.strip().strip(':').strip().upper() for line in text.splitlines()}
    if headings & {'EDUCATION', 'EDUCATIONAL BACKGROUND', 'ACADEMIC BACKGROUND'} and headings & {
        'SKILLS', 'TECHNICAL SKILLS', 'PROJECTS', 'ACADEMIC PROJECTS', 'PERSONAL PROJECTS',
        'WORK EXPERIENCE', 'PROFESSIONAL EXPERIENCE', 'TRAINING', 'CERTIFICATIONS',
    }:
        candidates.add('resume')
    letter = re.search(r"^\s*(?:dear\s+\S|to whom it may concern|sincerely\b|respectfully\b|best regards\b)", text, re.I | re.M)
    if letter and has_application_intent(text):
        candidates.add('application_letter')
    if has_plan_structure(text):
        candidates.add('internship_plan')
    return candidates
