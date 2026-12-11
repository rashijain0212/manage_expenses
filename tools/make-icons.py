"""Draws the MoneySpace icon PNGs with no dependencies. Run: python3 tools/make-icons.py"""
import math, struct, zlib, os

GREEN, CREAM = (42, 24, 56), (255, 217, 102)
# The mark: a ledger-line "M", drawn on a 512 grid.
POINTS = [(150, 352), (150, 172), (256, 292), (362, 172), (362, 352)]
STROKE = 46

def dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

def render(size, scale=1.0):
    k = size / 512.0
    rows = bytearray()
    for y in range(size):
        rows.append(0)
        for x in range(size):
            # map pixel centre back to the 512 grid, shrinking the mark by `scale` around the centre
            gx = (((x + 0.5) / k) - 256) / scale + 256
            gy = (((y + 0.5) / k) - 256) / scale + 256
            d = min(dist(gx, gy, *POINTS[i], *POINTS[i + 1]) for i in range(len(POINTS) - 1))
            a = max(0.0, min(1.0, (STROKE / 2 - d) * k * scale + 0.5))
            rows.extend(int(round(GREEN[c] + (CREAM[c] - GREEN[c]) * a)) for c in range(3))
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")

out = os.path.join(os.path.dirname(__file__), "..", "icons")
for name, size, scale in [("icon-192.png", 192, 1.0), ("icon-512.png", 512, 1.0), ("icon-maskable-512.png", 512, 0.78), ("apple-touch-icon.png", 180, 0.92)]:
    with open(os.path.join(out, name), "wb") as f:
        f.write(render(size, scale))
    print("wrote", name)
