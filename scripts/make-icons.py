# Renders the placeholder app icon (icons/icon.svg geometry) to PNG with only the Python
# standard library, so no image tool is needed. Run: python3 scripts/make-icons.py
import struct, zlib, pathlib

BG = (0x0f, 0x76, 0x6e)      # accent
PAPER = (0xf0, 0xfd, 0xfa)
OUT = pathlib.Path(__file__).resolve().parent.parent / 'icons'

def in_round_rect(x, y, size=512, r=112):
    cx = min(max(x, r), size - r)
    cy = min(max(y, r), size - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def in_bookmark(x, y):
    if not (152 <= x <= 360 and 104 <= y <= 408):
        return False
    lim = 408 - (x - 152) * 68 / 104 if x <= 256 else 340 + (x - 256) * 68 / 104
    return y <= lim

BARS = [(196, 168, 316, 192), (196, 224, 316, 248), (196, 280, 276, 304)]

def colour(x, y, full_bleed):
    if not full_bleed and not in_round_rect(x, y):
        return None
    if in_bookmark(x, y) and not any(a <= x <= c and b <= y <= d for a, b, c, d in BARS):
        return PAPER
    return BG

def render(size, full_bleed=False, ss=3):
    rows = []
    k = 512 / size
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            r = g = b = a = 0
            for sy in range(ss):
                for sx in range(ss):
                    c = colour((px + (sx + .5) / ss) * k, (py + (sy + .5) / ss) * k, full_bleed)
                    if c:
                        r += c[0]; g += c[1]; b += c[2]; a += 1
            n = ss * ss
            row += bytes([r // a, g // a, b // a, 255 * a // n]) if a else b'\0\0\0\0'
        rows.append(bytes(row))
    raw = zlib.compress(b''.join(rows), 9)
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', raw) + chunk(b'IEND', b''))

(OUT / 'icon-192.png').write_bytes(render(192))
(OUT / 'icon-512.png').write_bytes(render(512))
(OUT / 'icon-maskable-512.png').write_bytes(render(512, full_bleed=True))
print('wrote', *sorted(p.name for p in OUT.glob('*.png')))
