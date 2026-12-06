"""Conservative header-first identification; content matching is not authenticity."""
import re
from app.utils.orientation_certificate import (
    ORIENTATION_EVENT, generic_certificate_heading, orientation_participation, qualified_certificate_heading,
)
from app.services.ocr_service import (
    INTERNSHIP_PLAN_MAX_PDF_PAGES, DocumentInputError, OCRService, ocr_budget, pdf_page_limit,
)
from app.utils.untitled_documents import body_candidates
from app.utils.document_keywords import validate_resume
from app.utils.official_document_evidence import OFFICIAL_TYPES, official_evidence

# Whole title lines only: references to other forms in prose are not titles.
TITLES = {
    'resume': r'(?:(?:RESUME|RÉSUMÉ)(?: / CURRICULUM VITAE)?|CURRICULUM VITAE|CV)',
    'application_letter': r'(?:(?:INTERNSHIP )?LETTER OF INTENT(?: FOR (?:AN? )?INTERNSHIP)?|APPLICATION LETTER|LETTER OF APPLICATION|APPLICATION FOR (?:AN? )?(?:INTERNSHIP|OJT|ON[- ]THE[- ]JOB TRAINING)(?: POSITION)?)',
    'endorsement_letter': r'(?:ENDORSEMENT LETTER|LETTER OF ENDORSEMENT|ENDORSEMENT FOR (?:INTERNSHIP|OJT))',
    'acceptance_letter': r'(?:ACCEPTANCE LETTER|LETTER OF ACCEPTANCE|INTERNSHIP ACCEPTANCE)',
    'medical_certificate': r'(?:MEDICAL CERTIFICATE|CERTIFICATE OF MEDICAL FITNESS|MEDICAL CLEARANCE)',
    'waiver': r'(?:WAIVER(?: AND (?:RELEASE OF LIABILITY|CONSENT))?(?: FORM)?(?: FOR OFF[- ]CAMPUS ACTIVITIES)?|PARENTAL CONSENT(?: FORM)?)',
    'internship_plan': r'(?:(?:INTERNSHIP|OJT|PRACTICUM|TRAINING) (?:TRAINING )?PLAN)',
    'internship_contract': r'(?:(?:GROUP )?INTERNSHIP(?: TRAINING)?|OJT|ON[- ]THE[- ]JOB TRAINING|PRACTICUM) (?:CONTRACT|AGREEMENT)',
    'insurance': r'(?:(?:CERTIFICATE OF )?INSURANCE(?: CERTIFICATE| POLICY| COVERAGE)?|PERSONAL ACCIDENT INSURANCE)',
    'certificate_of_completion': r'(?:CERTIFICATE OF COMPLETION|INTERNSHIP COMPLETION CERTIFICATE)',
    'cor': r'(?:CERTIFICATE OF REGISTRATION|STUDENT(?:[’\']S)? ACTUAL LOAD|STUDENT ACTUAL LOAD|REGISTRATION FORM)',
    'orientation': rf'(?:(?:PRE[- ])?{ORIENTATION_EVENT}(?: CERTIFICATE(?: OF (?:ATTENDANCE|PARTICIPATION|COMPLETION))?)?|CERTIFICATE OF (?:ATTENDANCE|PARTICIPATION|COMPLETION) (?:IN|FOR) (?:THE )?{ORIENTATION_EVENT})',
    'transcript': r'(?:TRANSCRIPT OF RECORDS|ACADEMIC TRANSCRIPT)',
    'unrelated_receipt': r'(?:(?:(?:OFFICIAL|SALES|SHOPPING|PAYMENT|GROCERY|RETAIL|STORE|CASH|PURCHASE) )?RECEIPT|(?:(?:SALES|TAX|RETAIL) )?INVOICE)',
}
GENERIC_TYPES = {'requirements', 'document', 'user_id'}

# Exact whole-title aliases tolerate letter spacing and OCR word joins. Never
# search these compact forms as substrings of sentences or names.
TITLE_ALIASES = {
    'cor': ('CERTIFICATE OF REGISTRATION', 'STUDENT ACTUAL LOAD', 'REGISTRATION FORM'),
    'resume': ('RESUME', 'RÉSUMÉ', 'CURRICULUM VITAE', 'RESUME / CURRICULUM VITAE', 'CV'),
    'application_letter': ('LETTER OF INTENT', 'APPLICATION LETTER', 'LETTER OF APPLICATION'),
    'endorsement_letter': ('ENDORSEMENT LETTER', 'LETTER OF ENDORSEMENT',
                           'LETTER OF INTENT & ENDORSEMENT', 'LETTER OF INTENT AND ENDORSEMENT'),
    'acceptance_letter': ('ACCEPTANCE LETTER', 'LETTER OF ACCEPTANCE',
                          'INTERNSHIP ACCEPTANCE LETTER', 'CERTIFICATE OF ACCEPTANCE', 'OJT ACCEPTANCE LETTER'),
    'medical_certificate': ('MEDICAL CERTIFICATE', 'MEDICAL CLEARANCE'),
    'waiver': ('WAIVER', 'WAIVER FORM', 'PARENTAL CONSENT', 'PARENTAL CONSENT AND WAIVER',
               'PARENTAL CONSENT & WAIVER', 'WAIVER AND PARENTAL CONSENT', 'CONSENT AND WAIVER FORM'),
    'internship_plan': ('INTERNSHIP PLAN', 'OJT PLAN', 'INTERNSHIP TRAINING PLAN'),
    'internship_contract': ('INTERNSHIP CONTRACT', 'GROUP INTERNSHIP CONTRACT', 'INTERNSHIP AGREEMENT',
                            'INTERNSHIP TRAINING CONTRACT', 'INTERNSHIP TRAINING AGREEMENT', 'OJT CONTRACT'),
    'insurance': ('CERTIFICATE OF INSURANCE', 'INSURANCE CERTIFICATE', 'INSURANCE POLICY'),
    'certificate_of_completion': ('CERTIFICATE OF COMPLETION', 'INTERNSHIP COMPLETION CERTIFICATE'),
    'orientation': ('OJT ORIENTATION CERTIFICATE', 'INTERNSHIP ORIENTATION CERTIFICATE'),
    'transcript': ('TRANSCRIPT OF RECORDS', 'ACADEMIC TRANSCRIPT'),
    'unrelated_receipt': ('OFFICIAL RECEIPT', 'SALES INVOICE', 'SHOPPING RECEIPT', 'GROCERY RECEIPT'),
}

def _compact_title(text: str) -> str:
    return ''.join(character for character in text.upper() if character.isalnum())

COMPACT_TITLES = {kind: {_compact_title(title) for title in titles} for kind, titles in TITLE_ALIASES.items()}


def identify_header(text: str, expected_type: str) -> dict:
    lines = [re.sub(r'\s+', ' ', line).strip(' :.-_').upper()
             for line in (text or '')[:2400].splitlines() if line.strip()][:18]
    candidates = set()
    for index, line in enumerate(lines):
        for kind, pattern in TITLES.items():
            if (re.fullmatch(r'(?:SUBJECT\s*:\s*|RE\s*:\s*)?' + pattern, line)
                or _compact_title(line) in COMPACT_TITLES.get(kind, set())):
                candidates.add(kind)
        # OCR can break an exact title into consecutive lines. Only combine
        # fragments that form a known whole title.
        title_fragment = re.fullmatch(
            r"(?:CERTIFICATE(?: OF)?|LETTER OF|INTERNSHIP(?: TRAINING)?|OJT|PRACTICUM|MEDICAL|CURRICULUM)",
            line,
        )
        if title_fragment and index + 1 < len(lines):
            joined = _compact_title(f"{line} {lines[index + 1]}")
            candidates.update(kind for kind, aliases in COMPACT_TITLES.items() if joined in aliases)
    # Some CVs use the student's name as the title. Two section headings are
    # supporting evidence, but never override another explicit title.
    if not candidates and 'EDUCATION' in lines and any(
        line in {'SKILLS', 'TECHNICAL SKILLS', 'WORK EXPERIENCE'} for line in lines
    ):
        candidates.add('resume')
    if candidates == {'unrelated_receipt'}:
        status = 'mismatch'
    elif expected_type in GENERIC_TYPES:
        status = 'not_applicable'
    elif len(candidates) > 1:
        status = 'ambiguous'
    elif not candidates:
        status = 'uncertain'
    else:
        status = 'matched' if expected_type in candidates else 'mismatch'
    detected = next(iter(candidates)) if len(candidates) == 1 else None
    if detected == 'unrelated_receipt':
        message = 'A receipt or invoice does not match the selected requirement. Upload the requested internship document.'
    elif status == 'mismatch':
        message = f"The header identifies {detected.replace('_', ' ')}, which does not match the selected {expected_type.replace('_', ' ')}. Upload the correct document. Any current approved version remains active."
    elif status in {'uncertain', 'ambiguous'}:
        message = 'The header does not clearly identify the selected document type. Additional content checks and coordinator review are required.'
    elif status == 'matched':
        message = 'Header matches the selected document type. Required content and student identity are checked separately.'
    else:
        message = 'This document category requires coordinator review.'
    return {'method': 'header_first_rules', 'status': status, 'expected_type': expected_type,
            'detected_type': detected, 'candidates': sorted(candidates), 'message': message,
            'header_region': 'first_page_top_40_percent'}

def _generic_certificate_header(header: str) -> bool:
    return generic_certificate_heading(header)


def confirm_orientation_context(identification: dict, header: str, content: str) -> dict:
    """A generic certificate needs orientation event context, never title alone."""
    if (identification.get('expected_type') != 'orientation'
        or identification.get('status') != 'uncertain'
        or not orientation_participation(header + '\n' + content)):
        return identification
    method = 'header_first_with_content_confirmation'
    if not qualified_certificate_heading(header):
        # The cropped scan can miss part of the title recovered by full-page OCR.
        if not qualified_certificate_heading(content):
            return identification
        candidates = set(identify_header(content, 'orientation')['candidates'])
        if candidates - {'orientation', 'certificate_of_completion'}:
            return identification
        method = 'full_text_certificate_with_content_confirmation'
    return {**identification, 'status': 'matched', 'detected_type': 'orientation',
            'candidates': ['orientation'], 'method': method,
            'message': 'Certificate wording and internship orientation found.',
            'content_confirmation': 'orientation_event'}


def identify_from_body(identification: dict, text: str) -> dict:
    expected = identification['expected_type']
    if (expected not in OFFICIAL_TYPES | {'document', 'application_letter', 'resume', 'internship_plan', 'orientation'}
        or identification['candidates'] or identification.get('warning')):
        return identification
    evidence = official_evidence(text)
    candidates = body_candidates(text) | evidence.keys()
    # Qualifications in application letters can contain the same keywords as résumés.
    if expected in {'document', 'resume'} and not candidates & {'resume', 'application_letter'}:
        resume = validate_resume(text)
        if resume['is_valid'] and len(set(resume['core_hits']) & {'experience', 'projects', 'skills'}) >= 2:
            candidates.add('resume')
    if len(candidates) > 1:
        return {**identification, 'method': 'content_structure', 'status': 'ambiguous',
                'candidates': sorted(candidates),
                'message': 'Several document types match the text. Review the document type before proceeding.'}
    if len(candidates) == 1:
        detected = next(iter(candidates))
        if expected in {'document', detected}:
            if detected in evidence:
                return {**identification, 'method': 'issuer_statement', 'status': 'matched',
                        'detected_type': detected, 'candidates': [detected],
                        'message': 'Document wording supports this type. Coordinator review is required.'}
            return {**identification, 'method': 'content_structure', 'status': 'matched',
                    'detected_type': detected, 'candidates': [detected],
                    'message': 'Document type identified from its wording and structure. Identity and required content are checked separately.'}
    return identification


def plan_contract_sections(text: str) -> set[str]:
    kinds = ("internship_contract", "internship_plan")
    found = set()
    for line in text.upper().splitlines():
        title = re.sub(r"\s+", " ", line.strip()).strip(" :.-")
        title = re.sub(r"^ANNEX\s+[A-Z]\s*[:.\-]\s*", "", title)
        for kind in kinds:
            if re.fullmatch(TITLES[kind], title) or _compact_title(title) in COMPACT_TITLES[kind]:
                found.add(kind)
    return found


def needs_classification_body(identification: dict, header: str) -> bool:
    return not identification['candidates'] or (
        identification['detected_type'] == 'certificate_of_completion' and generic_certificate_heading(header)
    )


def classify_document_body(identification: dict, header: str, content: str) -> dict:
    detected = identification['detected_type']
    expected = identification['expected_type']
    if expected in {'document', 'orientation', 'certificate_of_completion'} and (
        detected in {None, 'certificate_of_completion'}
        and (not identification['candidates'] or detected == 'certificate_of_completion')
        and (qualified_certificate_heading(header) or qualified_certificate_heading(content))
        and (detected is None or generic_certificate_heading(header))
    ):
        orientation = confirm_orientation_context(
            {**identification, 'expected_type': 'orientation', 'status': 'uncertain'}, header, content,
        )
        if orientation.get('content_confirmation') == 'orientation_event':
            if 'certificate_of_completion' in official_evidence(content):
                return {**identification, 'status': 'ambiguous', 'detected_type': None,
                        'candidates': ['certificate_of_completion', 'orientation'],
                        'message': 'The text describes both orientation and internship completion. Review the certificate type.'}
            status = 'matched' if expected in {'document', 'orientation'} else 'mismatch'
            return {**orientation, 'expected_type': expected, 'status': status,
                    'message': orientation['message'] if status == 'matched' else
                    'This orientation certificate does not match the selected internship completion certificate.'}

    return identify_from_body(identification, content)


@ocr_budget()
def inspect_upload(path: str, file_type: str, expected_type: str) -> dict:
    if expected_type in {"internship_plan", "internship_plan_contract"} and file_type == "pdf":
        with pdf_page_limit(INTERNSHIP_PLAN_MAX_PDF_PAGES):
            return _inspect_upload(path, file_type, expected_type)
    return _inspect_upload(path, file_type, expected_type)


def _inspect_upload(path: str, file_type: str, expected_type: str) -> dict:
    header_error = None
    try:
        header = OCRService.extract_header(path, file_type)
    except DocumentInputError:
        raise
    except Exception:
        header = ''
        header_error = 'Header extraction failed; coordinator review required.'
    identification = identify_header(header, expected_type)
    if header_error:
        identification['warning'] = header_error
    # A generic completion certificate may refer to orientation rather than
    # internship completion. Resolve its event from the body before rejecting.
    if (expected_type == 'orientation' and identification['status'] == 'mismatch'
        and identification['detected_type'] == 'certificate_of_completion'
        and _generic_certificate_header(header)):
        identification = {**identification, 'status': 'uncertain', 'detected_type': None,
                          'candidates': [], 'message': 'Generic certificate header detected; orientation event context is required.'}
    combined = expected_type == "internship_plan_contract"
    if identification['status'] == 'mismatch' and not (
        combined and identification["detected_type"] in {"internship_contract", "internship_plan"}
    ):
        return {'text': header, 'identification': identification, 'ocr_error': None,
                'full_content_checked': False}
    try:
        text = OCRService.extract_text(path, file_type) or ''
        error = None
    except DocumentInputError:
        raise
    except Exception:
        text = ''
        error = 'OCR extraction failed; manual review required.'
    if error is None and combined:
        sections = {"internship_contract", "internship_plan"}
        found = plan_contract_sections(text)
        identification = {
            **identification, "status": "matched" if found == sections else "mismatch",
            "detected_type": expected_type if found == sections else None, "candidates": sorted(found),
            "message": (
                "Internship Contract and Internship Plan sections found. Coordinator review required."
                if found == sections else
                "The file does not match the selected requirement. Include the signed Internship Contract "
                "and Internship Plan (Annex A) in the same PDF."
            ),
        }
    elif error is None:
        identification = classify_document_body(identification, header, text)
    return {'text': text, 'identification': identification, 'ocr_error': error,
            'full_content_checked': error is None}
