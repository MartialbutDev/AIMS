"""Convert supported document photos to single-page PDFs for existing review workflows."""
from io import BytesIO

from PIL import Image, ImageOps

PHOTO_EXTENSIONS = {".jpg", ".jpeg", ".png"}


def photo_to_pdf(content: bytes) -> bytes:
    with Image.open(BytesIO(content), formats=("JPEG", "PNG")) as source:
        if source.width * source.height > 24_000_000 or getattr(source, "n_frames", 1) != 1:
            raise ValueError("Expected one image of at most 24 megapixels.")
        with ImageOps.exif_transpose(source) as oriented:
            oriented.thumbnail((2400, 2400))
            with oriented.convert("RGBA") as rgba, Image.new("RGB", rgba.size, "white") as page:
                page.paste(rgba, mask=rgba.getchannel("A"))
                output = BytesIO()
                page.save(output, "PDF", resolution=180, quality=90)
                return output.getvalue()


PHOTO_ERRORS = (ValueError, RuntimeError, OSError, Image.DecompressionBombError)
