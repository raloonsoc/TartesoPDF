import hashlib
import io
import pathlib
import sys

import fontTools
from fontTools import subset

FONTTOOLS_VERSION = "4.69.1"
USAGE = (
    f"Uso: uv run --no-project --python 3.13 --with fonttools=={FONTTOOLS_VERSION} "
    "python -I scripts/subset-serif-cjk.py <originales> <salida>"
)

SOURCES = {
    "JP": ("euc_jp", "2c9a12dbd4f2408c4610c7ee84a108b62d7236c3775baed618c64d9cb44b2f04"),
    "KR": ("euc_kr", "5ea012e15cb7eacc1f680aee1703f3b164791b1443ea3e52b65080cca5d179cf"),
    "SC": ("gb2312", "e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3"),
    "TC": ("big5", "63515eb0622d589a2f4062e8757c598b3da3bffd053f69abd181c210158ef10c"),
}

SHARED_RANGES = (
    (0x0020, 0x007E),
    (0x00A0, 0x00FF),
    (0x2010, 0x206F),
    (0x2460, 0x2473),
    (0x3000, 0x312F),
    (0x31F0, 0x31FF),
    (0xFE10, 0xFE19),
    (0xFE30, 0xFE4F),
    (0xFF00, 0xFFEF),
)

LEAD_BYTES = range(0x81, 0xFF)
TRAIL_BYTES = range(0x40, 0xFF)
UNUSED_TABLES = ("BASE", "DSIG", "GDEF", "GPOS", "VORG", "vhea", "vmtx")


def charset(codec):
    found = set()
    for lead in LEAD_BYTES:
        for trail in TRAIL_BYTES:
            try:
                found.update(map(ord, bytes((lead, trail)).decode(codec)))
            except UnicodeDecodeError:
                continue
    return found


def shared_characters():
    return {code for start, end in SHARED_RANGES for code in range(start, end + 1)}


def subsetter_options():
    options = subset.Options()
    options.layout_features = ["vert"]
    options.glyph_names = False
    options.hinting = False
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.drop_tables += list(UNUSED_TABLES)
    return options


def subset_font(source, characters, target):
    options = subsetter_options()
    font = subset.load_font(io.BytesIO(source), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=characters)
    subsetter.subset(font)
    subset.save_font(font, str(target), options)


def main(arguments):
    if len(arguments) != 2 or fontTools.version != FONTTOOLS_VERSION:
        raise SystemExit(USAGE)
    originals, output = map(pathlib.Path, arguments)
    shared = shared_characters()
    for region, (codec, digest) in SOURCES.items():
        name = f"NotoSerif{region}-Regular.otf"
        source = (originals / name).read_bytes()
        if hashlib.sha256(source).hexdigest() != digest:
            raise SystemExit(f"{name} no coincide con el original fijado")
        target = output / name
        subset_font(source, shared | charset(codec), target)
        written = target.read_bytes()
        print(name, len(written), hashlib.sha256(written).hexdigest())


main(sys.argv[1:])
