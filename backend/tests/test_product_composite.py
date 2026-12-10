import io

import pytest
from PIL import Image, ImageDraw

from app.services.product_composite import ProductCompositeError, compose_product


def png(image: Image.Image) -> bytes:
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def test_composite_copies_photo_colors_and_uses_only_mask_alpha():
    source = Image.new("RGB", (12, 16), (24, 81, 173))
    source.putpixel((3, 4), (201, 182, 139))
    mask = Image.new("RGBA", source.size, (255, 0, 10, 0))
    ImageDraw.Draw(mask).rectangle((3, 4, 7, 9), fill=(255, 0, 10, 255))
    mask.putpixel((5, 6), (255, 0, 10, 0))
    plate = Image.new("RGB", (3, 4), (217, 209, 192))
    data, geometry = compose_product(png(source), png(mask), png(plate))

    with Image.open(io.BytesIO(data)) as result:
        assert result.size == (1200, 1600)
        assert geometry["source_box"] == [3, 4, 8, 10]
        left, top, right, bottom = geometry["output_box"]
        assert (right - left, bottom - top) == (5, 6)
        assert result.getpixel((left, top)) == source.getpixel((3, 4))
        assert result.getpixel((left + 1, top + 1)) == source.getpixel((4, 5))
        assert result.getpixel((left + 2, top + 2)) == plate.getpixel((0, 0))
        assert result.getpixel((0, 0)) == plate.getpixel((0, 0))


@pytest.mark.parametrize(
    ("mode", "size", "failure"),
    [("L", (10, 10), "尺寸一致"), ("RGB", (12, 16), "透明通道"), ("L", (12, 16), "主体和背景")],
)
def test_composite_rejects_unusable_masks(mode, size, failure):
    with pytest.raises(ProductCompositeError, match=failure):
        compose_product(
            png(Image.new("RGB", (12, 16))), png(Image.new(mode, size)), png(Image.new("RGB", (3, 4))),
        )
