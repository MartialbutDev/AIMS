"""Read and validate Career Center partner lists without writing to the directory."""
from bisect import bisect_right
import csv
import io
import re
from collections import Counter
from datetime import date, datetime
from pathlib import Path
from zipfile import BadZipFile, ZipFile

import pymupdf as fitz
import pytesseract
from fastapi import HTTPException
from openpyxl import load_workbook
from PIL import Image, ImageDraw
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.schemas.company import CompanyBase
from app.services.ocr_service import _remaining_time, _render_scale, ocr_budget

MAX_BYTES = 10 * 1024 * 1024
MAX_ROWS = 500
MAX_CELL = 1500
HEADERS = (
    'Company/Agency Name', 'Nature of Business', 'USTP Coverage', 'Nature of Partnership',
    'Address', 'MOA Notarized', 'Year Notarized', 'Effectivity (Years)', 'CONTACT PERSON',
)
COLUMN_ERROR = 'Include the nine company headers and keep the table columns visible. Excel or CSV is recommended.'
DateFormats = ('%Y-%m-%d', '%B %d, %Y', '%b %d, %Y', '%B %d %Y', '%b %d %Y',
               '%d %B %Y', '%d %b %Y', '%d-%b-%Y')
EMAIL = re.compile(r'[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}')
PHONE = re.compile(r'(?<!\w)(?:\+?\d)(?:[\d ().-]*\d){6,}(?!\w)')


class ImportRow(BaseModel):
    model_config = ConfigDict(extra='forbid')
    row: int = Field(ge=1, le=100000)
    cells: list[str] = Field(min_length=9, max_length=9)
    reviewed: bool = False


class ImportSelection(BaseModel):
    model_config = ConfigDict(extra='forbid')
    items: list[ImportRow] = Field(min_length=1, max_length=MAX_ROWS)


def header_key(value):
    return re.sub(r'[^a-z0-9]', '', str(value).lower())


HEADER_KEYS = tuple(map(header_key, HEADERS))


def company_key(value):
    return ' '.join(value.split()).casefold()


def cell_text(value):
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    return str(value).strip() if value is not None else ''


def read_rows(rows, offset=0, prior_layout=None):
    layout = prior_layout
    result = []
    for number, cells in enumerate(rows, offset + 1):
        values = [cell_text(value) for value in cells]
        if not any(values):
            continue
        keys = list(map(header_key, values))
        if all(key in keys for key in HEADER_KEYS):
            layout = [keys.index(key) for key in HEADER_KEYS]
            continue
        if layout is None:
            continue
        chosen = [values[index] if index < len(values) else '' for index in layout]
        if not any(chosen) or (re.fullmatch('[A-Za-z]', chosen[0]) and not any(chosen[1:])):
            continue
        result.append(ImportRow(row=number, cells=chosen))
        if len(result) > MAX_ROWS:
            raise HTTPException(413, f'Use a file with at most {MAX_ROWS} company rows.')
    return result, layout


def from_excel(raw):
    with ZipFile(io.BytesIO(raw)) as archive:
        if sum(item.file_size for item in archive.infolist()) > 40 * 1024 * 1024:
            raise HTTPException(413, 'The expanded workbook is too large. Split it into smaller files.')
    workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    try:
        for sheet in workbook.worksheets:
            if sheet.sheet_state != 'visible':
                continue
            rows, layout = read_rows(sheet.iter_rows(max_col=32, values_only=True))
            if layout is not None:
                return rows
    finally:
        workbook.close()
    raise HTTPException(422, COLUMN_ERROR)


def from_csv(raw):
    encoding = 'utf-16' if raw.startswith((b'\xff\xfe', b'\xfe\xff')) else 'utf-8-sig'
    source = raw.decode(encoding)
    for delimiter in (',', ';', '\t'):
        rows, layout = read_rows(csv.reader(io.StringIO(source, newline=''), delimiter=delimiter))
        if layout is not None:
            return rows
    raise HTTPException(422, COLUMN_ERROR)


def grid_edges(gray, horizontal, coverage):
    image = gray if horizontal else gray.transpose(Image.Transpose.TRANSPOSE)
    width, height = image.size
    pixels = image.tobytes()
    clusters = []
    # A ruled table has long horizontal and vertical strokes. Ignore short glyphs.
    for position in range(height):
        scan = pixels[position * width:(position + 1) * width]
        if sum(value < 180 for value in scan[::2]) < width * coverage / 2:
            continue
        if clusters and position <= clusters[-1][-1] + 2:
            clusters[-1].append(position)
        else:
            clusters.append([position])
    return [sum(group) / len(group) for group in clusters]


def scanned_cells(page):
    scale = _render_scale(page.rect.width, page.rect.height)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csGRAY, alpha=False)
    with Image.frombytes('L', (pix.width, pix.height), pix.samples) as image:
        ys = grid_edges(image, True, .40)
        if len(ys) < 2:
            raise HTTPException(422, 'The scanned PDF has no visible table rows. Upload a clearer scan, Excel or CSV.')
        with image.crop((0, round(ys[0]), image.width, round(ys[-1]) + 1)) as table:
            xs = grid_edges(table, False, .68)
        if not (10 <= len(xs) <= 13 and 2 <= len(ys) <= MAX_ROWS + 2):
            raise HTTPException(422, 'The scanned PDF needs visible table lines. Upload a clearer scan, Excel or CSV.')
        draw = ImageDraw.Draw(image)
        for x in xs:
            draw.line((round(x), round(ys[0]), round(x), round(ys[-1])), fill=255, width=5)
        for y in ys:
            draw.line((round(xs[0]), round(y), round(xs[-1]), round(y)), fill=255, width=5)
        words = pytesseract.image_to_data(image, config='--psm 6',
            output_type=pytesseract.Output.DICT, timeout=min(20, _remaining_time()))
    cells = [[[] for _ in xs[1:]] for _ in ys[1:]]
    for index, word in enumerate(words['text']):
        if not word.strip():
            continue
        x = bisect_right(xs, words['left'][index] + words['width'][index] / 2) - 1
        y = bisect_right(ys, words['top'][index] + words['height'][index] / 2) - 1
        if 0 <= x < len(xs)-1 and 0 <= y < len(ys)-1:
            cells[y][x].append(word)
    return [[' '.join(cell) for cell in row] for row in cells]


@ocr_budget()
def from_pdf(raw):
    result = []
    used_ocr = False
    layout = None
    columns = None
    with fitz.open(stream=raw, filetype='pdf') as pdf:
        if pdf.needs_pass or not 1 <= len(pdf) <= 30:
            raise HTTPException(422, 'Choose an unlocked PDF of up to 30 pages.')
        for page in pdf:
            _remaining_time()
            if len(page.get_text().strip()) < 40:
                used_ocr = True
                tables = [scanned_cells(page)]
            else:
                tables = [table.extract() for table in page.find_tables().tables]
                if not tables:
                    tables = [table.extract() for table in page.find_tables(strategy='text').tables]
            for cells in tables:
                count = len(cells[0]) if cells else 0
                previous = layout if len(tables) == 1 and count == columns else None
                rows, found = read_rows(cells, result[-1].row if result else 0, previous)
                if found is not None:
                    result.extend(rows)
                    layout, columns = found, count
                    break
            else:
                raise HTTPException(422, f'Could not identify the company table on page {page.number + 1}. {COLUMN_ERROR}')
            if len(result) > MAX_ROWS:
                raise HTTPException(413, f'Use a file with at most {MAX_ROWS} company rows.')
    return result, used_ocr


def read_company_file(filename, raw):
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, 'Company import files must be 10 MB or smaller.')
    extension = Path(filename or '').suffix.lower()
    try:
        if extension == '.csv':
            rows, used_ocr = from_csv(raw), False
        elif extension == '.xlsx':
            rows, used_ocr = from_excel(raw), False
        elif extension == '.pdf':
            rows, used_ocr = from_pdf(raw)
        else:
            raise HTTPException(415, 'Choose an Excel (.xlsx), CSV, or PDF file.')
    except (pytesseract.TesseractError, pytesseract.TesseractNotFoundError, RuntimeError) as error:
        raise HTTPException(422, 'OCR could not read this scan. Try a clearer PDF, Excel or CSV.') from error
    except (ValueError, BadZipFile, fitz.FileDataError, KeyError, csv.Error, OSError) as error:
        raise HTTPException(422, 'The file could not be read. Save a fresh copy and try again.') from error
    if not rows:
        raise HTTPException(422, 'The file contains no company rows. ' + COLUMN_ERROR)
    return rows, used_ocr


def notarized_date(value):
    for fmt in DateFormats:
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            continue
    match = re.fullmatch(r'(\d{1,2})[/-](\d{1,2})[/-](\d{4})', value)
    if match:
        first, second, year = map(int, match.groups())
        if first > 12 or second > 12 or first == second:
            try:
                return date(year, first, second) if first <= 12 else date(year, second, first)
            except ValueError:
                pass
    return None


def normalize(row):
    if any(len(cell) > MAX_CELL or '\x00' in cell for cell in row.cells):
        return None, ['A cell is too long or contains invalid text.'], []
    name, industry, coverage, partnership, address, signed, year, duration, contact = (cell.strip() for cell in row.cells)
    parsed = notarized_date(signed) if signed else None
    reported_year = int(year) if re.fullmatch(r'\d{4}', year) else None
    numeric_duration = re.fullmatch(r'(\d{1,4})(?:\s*years?)?', duration, flags=re.I)
    errors = []
    warnings = []
    if signed and not parsed:
        errors.append('Enter the notarization date as YYYY-MM-DD or clear it if unknown.')
    if year and reported_year is None:
        errors.append('Enter a four-digit notarization year.')
    if parsed and reported_year is not None and parsed.year != reported_year:
        errors.append('The notarization date and year disagree.')
    if not signed:
        warnings.append('No notarization date supplied.')
    notes = None
    if duration and not numeric_duration:
        warnings.append('Non-year MOA effectivity will be saved as a note for verification.')
        notes = 'Imported MOA effectivity: ' + duration

    emails, phones = EMAIL.findall(contact), []
    contact_name = EMAIL.sub('', contact)
    for match in PHONE.finditer(contact_name):
        candidate = match.group().strip()
        if 7 <= len(re.sub(r'\D', '', candidate)) <= 15 and len(candidate) <= 20:
            phones.append(candidate)
    for phone in phones:
        contact_name = contact_name.replace(phone, '')
    contact_name = ' '.join(contact_name.split()).strip(' ,;:/-–')
    if len(emails) > 1 or len(phones) > 1:
        warnings.append('Only the first email and phone can be saved. Check which contact to use.')
    try:
        data = CompanyBase(name=' '.join(name.split()), industry=industry or None,
            ustp_coverage=coverage or None, nature_of_partnership=partnership or None, address=address or None,
            moa_notarized_at=parsed, moa_notarized_year=parsed.year if parsed else reported_year,
            moa_effectivity_years=int(numeric_duration[1]) if numeric_duration else None,
            moa_notarized=True if parsed else None, description=notes or None,
            contact_person=contact_name or None, contact_email=emails[0] if emails else None,
            contact_phone=phones[0] if phones else None)
    except ValidationError as error:
        for issue in error.errors(include_input=False, include_url=False):
            label = str(issue['loc'][0]).replace('_', ' ').capitalize()
            errors.append(f"{label}. {issue['msg']}")
        data = None
    return data, errors, warnings


def preview_rows(rows, existing, used_ocr):
    duplicates = Counter(company_key(row.cells[0]) for row in rows)
    result = []
    for row in rows:
        _, errors, warnings = normalize(row)
        name = company_key(row.cells[0])
        status = 'existing' if name in existing else 'invalid' if errors else 'review' if (
            warnings or used_ocr or duplicates[name] > 1) else 'ready'
        if used_ocr:
            warnings.append('Check these fields against the PDF. Text was read using OCR.')
        if name and duplicates[name] > 1:
            warnings.append('This name appears more than once. Select one row or name the branches explicitly.')
        result.append({**row.model_dump(), 'status': status, 'errors': errors, 'warnings': warnings})
    return result
