"""The brand on a finished film: a small see-through mark while it runs, and the last card with the logo and the address.

Everything comes from the brand record (`config.yaml`): the logo, the colours, the headline font and the address. A logo of
one tone is set in the card's own ink. A logo with colours keeps them and stands on the brand's light or dark ground.
"""
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from . import brand as brands

W, H = 1080, 1920
MARK_W, MARK_H = 170, 84  # the largest the mark may be
MARK_X, MARK_Y = 48, 250  # from the right and from the top: under the channels' own bar, away from their buttons
MARK_LOW = 384  # from the top, for a film with words in its upper part
MARK_SHOWS = 0.72  # how solid the mark is
CARD_W, CARD_H = 640, 420  # the largest the logo may be on the card
COLOURED = 0.18  # a logo whose colours are richer than this keeps them
GAP = 84  # between the logo, the address and the line


def font(brand, size, weight=600):
    """The brand's headline font at this size, or Pillow's own when the brand has none that opens."""
    try:
        face = ImageFont.truetype(str(brand.font), size)
    except (OSError, ValueError):
        return ImageFont.load_default(size)
    try:
        axes = face.get_variation_axes()
        face.set_variation_by_axes([min(max(weight, axis["minimum"]), axis["maximum"]) if b"eight" in axis["name"] else axis["default"] for axis in axes])
    except (OSError, NotImplementedError):  # a font with one weight
        pass
    return face


def fitted(text, brand, size, width):
    face = font(brand, size)
    while size > 28 and face.getlength(text) > width:
        size -= 2
        face = font(brand, size)
    return face


def lettered(brand):
    """The brand's name in its own letters, for a brand without a logo that can be opened."""
    face = fitted(brand.name, brand, 220, W * 1.6)
    left, top, right, bottom = map(round, face.getbbox(brand.name))
    out = Image.new("RGBA", (right - left + 8, bottom - top + 8), (0, 0, 0, 0))
    ImageDraw.Draw(out).text((4 - left, 4 - top), brand.name, font=face, fill=brand.ink)
    return out


def logo_of(brand):
    """(the logo without its empty border, what was used in words)."""
    if brand.mark and brand.mark.suffix.lower() != ".svg":
        try:
            pic = Image.open(brand.mark).convert("RGBA")
            return pic.crop(pic.getchannel("A").getbbox() or (0, 0, *pic.size)), brand.mark.name
        except OSError:
            pass
    return lettered(brand), "the name in letters: the record has no logo as a picture (PNG, WebP or JPG)"


def tone(pic):
    """`tile` for a logo with its own ground, `colour` for one with colours, else `one`: it may be set in any ink."""
    if pic.getchannel("A").resize((64, 64)).getextrema()[0] > 200:
        return "tile"
    seen = [p for p in pic.resize((96, 96)).getdata() if p[3] > 160]
    rich = sum((max(p[:3]) - min(p[:3])) / 255 for p in seen) / max(1, len(seen))
    spread = max((sum(p[:3]) for p in seen), default=0) - min((sum(p[:3]) for p in seen), default=0)
    return "colour" if rich > COLOURED or spread > 300 else "one"


def inked(pic, colour):
    out = Image.new("RGBA", pic.size, colour)
    out.putalpha(pic.getchannel("A"))
    return out


def within(pic, width, height):
    scale = min(width / pic.width, height / pic.height)
    return pic.resize((max(1, round(pic.width * scale)), max(1, round(pic.height * scale))), Image.Resampling.LANCZOS)


def watermark(brand, low=False):
    """A see-through picture of the film's size with the small mark in it, to be laid over every frame."""
    pic, _ = logo_of(brand)
    small = within(inked(pic, "#ffffff") if tone(pic) == "one" else pic, MARK_W, MARK_H)
    x, y = W - MARK_X - small.width, MARK_LOW if low else MARK_Y
    shade = Image.new("L", (W, H), 0)
    shade.paste(small.getchannel("A"), (x, y))
    shade = shade.filter(ImageFilter.GaussianBlur(7)).point(lambda v: min(150, round(v * 1.1)))
    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    out.putalpha(shade)  # a soft shadow, so that a white mark is seen on a white wall
    out.alpha_composite(small, (x, y))
    out.putalpha(out.getchannel("A").point(lambda v: round(v * MARK_SHOWS)))
    return out


def card(brand, line=""):
    """The last picture of the film: the logo, the address and at most one short line."""
    pic, _ = logo_of(brand)
    kind = tone(pic)
    if kind == "one":
        ground = brands.painted(brand, brand.accent)
        wall, ink = ground["wall"], ground["ink"]
        pic = inked(pic, ink)
    else:
        seen = [sum(p[:3]) / 765 for p in pic.resize((64, 64)).getdata() if p[3] > 160]
        pale = kind == "colour" and sum(seen) / max(1, len(seen)) > 0.72
        wall, ink = (brand.ink, brand.paper) if pale else (brand.paper, brand.ink)
    pic = within(pic, CARD_W, CARD_H)
    out = Image.new("RGB", (W, H), wall)
    draw = ImageDraw.Draw(out)
    words = [(text, fitted(text, brand, size, W - 160)) for text, size in ((brand.url, 60), (line, 46)) if text]
    y = round((H - pic.height - GAP * len(words)) / 2) - 40
    out.paste(pic.convert("RGB"), ((W - pic.width) // 2, y), pic.getchannel("A"))
    y += pic.height + GAP
    for text, face in words:
        draw.text((W // 2, y), text, font=face, fill=ink, anchor="mm")
        y += GAP
    return out
