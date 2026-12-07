"""Turn an uploaded file into text plus a page map.

`extract(filename, data)` is the only entry point. It dispatches on extension and
returns `{title, text, kind, blocks[, pages]}`, where `blocks` maps character
spans back to pages so a downstream chunk can cite one.

Supported
---------
.pdf        pypdf text layer only - a scanned PDF has no text and is rejected
.png .jpg .jpeg .webp .bmp .tif .tiff .gif
            OCR via Tesseract, which must be installed
.docx       paragraph text only - tables, headers, footers and text boxes are not read
.txt .md .csv, and files with no extension
            UTF-8, falling back to latin-1 with replacement

Deliberate limits
-----------------
* A PDF with no selectable text is rejected with a message telling the user to
  upload page images instead. There is no PDF-to-image OCR fallback here.
* Every result is sliced to `AI_MAX_EXTRACT_CHARS` (default 200 000), and blocks
  are clipped to stay addressable within the cut.
* Tesseract is resolved once at import from `$TESSERACT_CMD`, then the standard
  install locations. If none exists, OCR fails at call time with a 503 rather than
  at import, so the rest of the service still works.
"""

import io
import os
import re

import pytesseract
from PIL import Image
from pypdf import PdfReader
from docx import Document

TESSERACT_CANDIDATES = [
    os.environ.get('TESSERACT_CMD', ''),
    r'C:\Program Files\Tesseract-OCR\tesseract.exe',
    '/usr/bin/tesseract',
    '/usr/local/bin/tesseract',
]
for candidate in TESSERACT_CANDIDATES:
    if candidate and os.path.exists(candidate):
        pytesseract.pytesseract.tesseract_cmd = candidate
        break

IMAGE_EXTENSIONS = {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff', '.gif'}
TEXT_EXTENSIONS = {'.txt', '.md', '.csv'}
DEFAULT_MAX_CHARS = 200000


def max_chars():
    try:
        return max(1000, int(os.environ.get('AI_MAX_EXTRACT_CHARS', DEFAULT_MAX_CHARS)))
    except (TypeError, ValueError):
        return DEFAULT_MAX_CHARS


class ExtractError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _clean(text):
    text = '\n'.join(line.strip() for line in str(text or '').splitlines())
    return re.sub(r'\n{3,}', '\n\n', text).strip()


def _block(page, char_start, char_end):
    return {'page': page, 'charStart': char_start, 'charEnd': char_end}


def _join_pages(pages):
    """Join page texts with a blank-line separator, recording each page's
    character span in the joined string so a chunk can be mapped back to a page."""
    parts = []
    blocks = []
    cursor = 0
    separator = '\n\n'

    for index, raw in enumerate(pages):
        text = _clean(raw)
        if not text:
            continue
        if parts:
            cursor += len(separator)
        start = cursor
        parts.append(text)
        cursor += len(text)
        blocks.append(_block(index + 1, start, cursor))

    return separator.join(parts), blocks


def _slice(text, blocks, limit):
    """Truncate the text to `limit` characters and clip the page map to match,
    so every block stays addressable inside the returned string."""
    if len(text) <= limit:
        return text, blocks

    clipped = text[:limit]
    kept = []
    for block in blocks:
        if block['charStart'] >= limit:
            break
        kept.append(
            _block(block['page'], block['charStart'], min(block['charEnd'], limit))
        )
    return clipped, kept


def page_for(blocks, char_index):
    """The page number containing a character offset, or None when unknown."""
    for block in blocks:
        if block['charStart'] <= char_index < block['charEnd']:
            return block['page']
    return blocks[-1]['page'] if blocks else None


def extract(filename, data):
    """Read a PDF, image (OCR), DOCX or plain-text file and return its text."""
    name = os.path.basename(str(filename or 'upload'))
    stem, extension = os.path.splitext(name)
    extension = extension.lower()
    title = (stem or 'Uploaded source')[:120]

    if extension == '.pdf':
        try:
            reader = PdfReader(io.BytesIO(data))
        except Exception:
            raise ExtractError('Could not open that PDF — it may be corrupted')
        text, blocks = _join_pages([page.extract_text() or '' for page in reader.pages])
        if not text:
            raise ExtractError(
                'No selectable text in this PDF (it looks scanned) — upload page images instead'
            )
        text, blocks = _slice(text, blocks, max_chars())
        return {
            'title': title,
            'text': text,
            'kind': 'pdf',
            'pages': len(reader.pages),
            'blocks': blocks,
        }

    if extension in IMAGE_EXTENSIONS:
        try:
            image = Image.open(io.BytesIO(data))
            image.load()
        except Exception:
            raise ExtractError('Could not read that image file')
        text = _clean(pytesseract.image_to_string(image))
        if not text:
            raise ExtractError('No readable text found in the image — try a sharper capture')
        text, blocks = _slice(text, [_block(1, 0, len(text))], max_chars())
        return {'title': title, 'text': text, 'kind': 'image', 'blocks': blocks}

    if extension == '.docx':
        try:
            document = Document(io.BytesIO(data))
        except Exception:
            raise ExtractError('Could not open that DOCX file')
        text = _clean('\n'.join(paragraph.text for paragraph in document.paragraphs))
        if not text:
            raise ExtractError('That document appears to be empty')
        text, blocks = _slice(text, [_block(1, 0, len(text))], max_chars())
        return {'title': title, 'text': text, 'kind': 'docx', 'blocks': blocks}

    if extension in TEXT_EXTENSIONS or extension == '':
        try:
            decoded = data.decode('utf-8')
        except UnicodeDecodeError:
            decoded = data.decode('latin-1', 'replace')
        text = _clean(decoded)
        if not text:
            raise ExtractError('That file appears to be empty')
        text, blocks = _slice(text, [_block(1, 0, len(text))], max_chars())
        return {'title': title, 'text': text, 'kind': 'text', 'blocks': blocks}

    raise ExtractError(
        f'Unsupported file type "{extension or "unknown"}" — use PDF, PNG/JPG, DOCX, TXT or MD'
    )
