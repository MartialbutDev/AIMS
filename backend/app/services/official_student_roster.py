"""Read selectable text from the university's official practicum class list."""
import re

import pymupdf
from fastapi import HTTPException

from app.services.ocr_service import open_readable_pdf

TITLE = "official list of enrolled students"
HEADINGS = "# Student No Full Name Program Gender Level OR No. Validation Date Email Contact"
HEADER_INDEXES = (0, 1, 3, 5, 6, 7, 8, 10, 12, 13)
SUBJECT_CODE = re.compile(r"^\s*Subject\s+Code\s*:?\s*([A-Z]+\s*\d+)\b", re.I | re.M)
SUBJECT_TITLE = re.compile(
    r"^[ \t]*Subject[ \t]+Title[ \t:]+Practicum(?:[ \t]*\([ \t]*\d+(?:\.\d+)?[ \t]*(?:hrs?\.?|hours?)[ \t]*\))?"
    r"(?=[ \t]*(?:$|Year[ \t]+Level\b|Class[ \t]+Section\b))",
    re.I | re.M,
)
TERM = re.compile(
    r"\b(20\d{2})\s*[-–]\s*(20\d{2})\s*(?:[,·|]\s*)?"
    r"(?:(1(?:st)?|2(?:nd)?|first|second)\s+semester|semester\s*:?\s*(1|2))\b",
    re.I,
)
ROW_NUMBER = re.compile(r"\d+\.?")
FOOTER = re.compile(r"(?:total\s+(?:(?:no\.?|number)\s+of\s+)?students|printed\b|page\s+\d+\s+of\b)", re.I)


def heading_key(text):
    return re.sub(r"[\s.]+", "", text.lower())


def find_columns(words):
    for word in words:
        if word[4] != "#":
            continue
        line = sorted((item for item in words if abs(item[1] - word[1]) <= 3), key=lambda item: item[0])
        if heading_key(" ".join(item[4] for item in line)) == heading_key(HEADINGS):
            starts = [line[index][0] for index in HEADER_INDEXES]
            # These labels can sit slightly to the right of the text below them.
            left_edges = [x - 3 for x in starts]
            left_edges[9] = starts[9] - 1
            return left_edges, max(item[3] for item in line)
    return None


def verify_metadata(text, year, semester):
    subject = SUBJECT_CODE.search(text)
    if subject is None or re.sub(r"\s+", "", subject[1]).upper() != "IT421":
        raise HTTPException(422, "Choose the IT421 Practicum class list.")
    if not SUBJECT_TITLE.search(text):
        raise HTTPException(422, "Use the IT421 class list titled PRACTICUM.")
    term = TERM.search(text)
    if term is None:
        raise HTTPException(422, "The official class list must show the academic year and semester above its table.")
    listed_year = f"{term[1]}-{term[2]}"
    listed_semester = "1" if (term[3] or term[4]).lower() in {"1", "1st", "first"} else "2"
    if (listed_year, listed_semester) != (year, semester):
        raise HTTPException(422, f"This class list is for AY {listed_year}, Semester {listed_semester}. Upload the IT421 list for AY {year}, Semester {semester}.")


def column_text(characters, left, right, top, bottom, *, compact=False):
    selected = sorted(
        (char for char in characters if left <= char["origin"][0] < right and top <= char["origin"][1] < bottom),
        key=lambda char: char["origin"][1],
    )
    lines = []
    for char in selected:
        if not lines or char["origin"][1] - lines[-1][0]["origin"][1] > 2:
            lines.append([])
        lines[-1].append(char)
    values = []
    for line in lines:
        parts = []
        previous_right = None
        for char in sorted(line, key=lambda char: char["origin"][0]):
            if previous_right is not None and char["origin"][0] - previous_right > 1.5:
                parts.append(" ")
            parts.append(char["c"])
            previous_right = char["bbox"][2]
        values.append("".join(parts).strip())
    value = " ".join(values)
    return re.sub(r"\s+", "" if compact else " ", value).strip()


def page_rows(page, words, edges, heading_bottom, row_offset, semester):
    footer_lines = [
        line["bbox"][1] for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES)["blocks"]
        for line in block.get("lines", [])
        if FOOTER.match("".join(span["text"] for span in line["spans"]).strip())
        and line["bbox"][1] > heading_bottom
    ]
    anchors = sorted(
        (word for word in words
         if heading_bottom - 1 <= word[1] < min(footer_lines, default=page.rect.y1)
         and edges[0] <= word[0] < edges[1] and ROW_NUMBER.fullmatch(word[4])),
        key=lambda word: word[1],
    )
    if not anchors:
        raise HTTPException(422, f"No numbered students could be read on page {page.number + 1} of the official class list.")
    raw = page.get_text("rawdict", flags=pymupdf.TEXTFLAGS_RAWDICT & ~pymupdf.TEXT_PRESERVE_IMAGES)
    characters = [
        char for block in raw["blocks"] for line in block.get("lines", [])
        for span in line["spans"] for char in span["chars"]
    ]
    for index, anchor in enumerate(anchors):
        top = anchor[1] - 1
        bottom = anchors[index + 1][1] - 1 if index + 1 < len(anchors) else min(
            [page.rect.y1, *footer_lines],
        )

        def read(column, *, compact=False):
            right = edges[column + 1] if column + 1 < len(edges) else page.rect.x1
            return column_text(characters, edges[column], right, top, bottom, compact=compact)

        number = row_offset + index + 1
        student_id = read(1, compact=True)
        name = read(2)
        program = re.sub(r"^CITC[-–\s]+", "", read(3), flags=re.I)
        gender = read(4).lower()
        email = read(8, compact=True)
        phone = read(9, compact=True)
        if not re.fullmatch(r"[0-9]{8,50}", student_id) or not name or not program:
            raise HTTPException(422, f"Official class-list row {number}: check the student number, full name and program.")
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise HTTPException(422, f"Official class-list row {number}: a readable student email is required.")
        yield {
            "student_id": student_id, "full_name": name, "program": program, "semester": semester,
            "email": email, "gender": {"m": "male", "f": "female"}.get(gender, gender), "phone": phone,
        }


def read_official_roster(path, year, semester):
    """Return rows for an official list, or None for the existing generic PDF format."""
    with open_readable_pdf(path) as document:
        first_page_text = document[0].get_text(sort=True)
        if TITLE not in " ".join(first_page_text.lower().split()):
            return None
        rows = []
        for page in document:
            words = page.get_text("words")
            columns = find_columns(words)
            if columns is None:
                raise HTTPException(422, f"Page {page.number + 1}: use the official class-list table from Student No through Contact.")
            edges, heading_bottom = columns
            header = page.get_text(sort=True, clip=pymupdf.Rect(0, 0, page.rect.x1, heading_bottom))
            if page.number == 0 or SUBJECT_CODE.search(header) or TERM.search(header):
                verify_metadata(header, year, semester)
            rows.extend(page_rows(page, words, edges, heading_bottom, len(rows), semester))
        return rows
