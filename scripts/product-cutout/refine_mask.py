"""Remove thin background structures (cables, cords) that a foreground mask merged into the product.

usage: python refine_mask.py <original.jpg> <mask.png> <out-prefix> [--open-px 64] [--keep-px 10] [--exclude "x,y x,y ..."]...

Morphological opening at 1/4 scale removes anything thinner than --open-px (full-resolution pixels); the original
mask is then kept only within --keep-px of the opened shape, so the product outline itself is not redrawn or smoothed.
Only the largest connected component survives. Each --exclude is a manual polygon (full-frame pixel coordinates)
removed from the mask before the component step: the manual-mask fallback for background objects touching the product. Writes <prefix>.mask.png (full frame), <prefix>.cutout.png
(RGBA, cropped, pixels copied from the original — no colour change, no metadata) and <prefix>.report.json.
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter, ImageOps

args = sys.argv[1:]
src, mask_path, prefix = Path(args[0]), Path(args[1]), args[2]
pairs = list(zip(args[3::2], args[4::2]))
opt = {k: int(v) for k, v in pairs if k != '--exclude'}
opt = {**opt}
excludes = [[tuple(int(c) for c in pt.split(',')) for pt in v.split()] for k, v in pairs if k == '--exclude']
open_px, keep_px = opt.get('--open-px', 64), opt.get('--keep-px', 10)

orig = ImageOps.exif_transpose(Image.open(src)).convert('RGB')
mask = Image.open(mask_path).convert('L')
assert mask.size == orig.size, (mask.size, orig.size)
W, H = orig.size
small = mask.resize((W // 4, H // 4), Image.BILINEAR)
k = max(3, (open_px // 4) | 1)
opened = small.filter(ImageFilter.MinFilter(k)).filter(ImageFilter.MaxFilter(k))
kk = max(3, ((keep_px // 4) * 2 + 1))
gate = opened.filter(ImageFilter.MaxFilter(kk)).resize((W, H), Image.BILINEAR)
m = (np.array(mask) > 127) & (np.array(gate) > 127)
if excludes:
    from PIL import ImageDraw
    ex = Image.new('L', (W, H), 0); d = ImageDraw.Draw(ex)
    for poly in excludes: d.polygon(poly, fill=255)
    m &= np.array(ex) == 0

# Largest 4-connected component (iterative flood fill on a 1/4 grid seed, then full-res fill).
def largest_component(b):
    lab = np.zeros(b.shape, np.int32); best, best_n, cur = 0, 0, 0
    ys, xs = np.nonzero(b)
    for y0, x0 in zip(ys[::997], xs[::997]):
        if lab[y0, x0]: continue
        cur += 1; stack = [(y0, x0)]; lab[y0, x0] = cur; n = 0
        while stack:
            y, x = stack.pop(); n += 1
            for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                yy, xx = y + dy, x + dx
                if 0 <= yy < b.shape[0] and 0 <= xx < b.shape[1] and b[yy, xx] and not lab[yy, xx]:
                    lab[yy, xx] = cur; stack.append((yy, xx))
        if n > best_n: best, best_n = cur, n
    return lab == best
m = largest_component(m)

# --hole-clear-px N: background seen THROUGH the product (e.g. the gap between gimbal arm and camera). Enclosed
# transparent regions are found; within N px of them, bright or saturated-blue pixels (not the product's dark body)
# are removed. Off by default.
hole_px = opt.get('--hole-clear-px', 0)
if hole_px:
    inv = ~m
    # BFS on a 1/2 grid for speed.
    inv2 = inv[::2, ::2]; h2, w2 = inv2.shape; seen = np.zeros_like(inv2)
    q = [(y, x) for y in (0, h2 - 1) for x in range(w2) if inv2[y, x]] + [(y, x) for x in (0, w2 - 1) for y in range(h2) if inv2[y, x]]
    for y, x in q: seen[y, x] = True
    while q:
        y, x = q.pop()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            yy, xx = y + dy, x + dx
            if 0 <= yy < h2 and 0 <= xx < w2 and inv2[yy, xx] and not seen[yy, xx]:
                seen[yy, xx] = True; q.append((yy, xx))
    holes2 = inv2 & ~seen
    near = Image.fromarray((holes2 * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter((hole_px // 2) | 1)).resize((W, H), Image.NEAREST)
    near = np.array(near) > 127
    rgb = np.array(orig).astype(np.int16)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    bg = (np.maximum(np.maximum(r, g), b) > 115) | ((b - r > 45) & (b > 100))
    removed = m & near & bg
    m &= ~removed
    m = largest_component(m)
    opt['holeClearedPx'] = int(removed.sum())

# Soft edge: keep Vision's anti-aliased alpha on the kept pixels' boundary only.
alpha = np.where(m, np.array(mask), 0).astype(np.uint8)
ys, xs = np.nonzero(m)
margin = 24
x0, y0 = max(0, xs.min() - margin), max(0, ys.min() - margin)
x1, y1 = min(W, xs.max() + 1 + margin), min(H, ys.max() + 1 + margin)
rgba = np.dstack([np.array(orig), alpha])[y0:y1, x0:x1]
Image.fromarray(np.where(m, 255, 0).astype(np.uint8), 'L').save(f'{prefix}.mask.png', optimize=True)
Image.fromarray(rgba, 'RGBA').save(f'{prefix}.cutout.png', optimize=True)  # PIL writes no EXIF unless asked
report = {'method': 'Apple Vision foreground instance mask + morphological opening (thin structures) + largest component',
          'source': src.name, 'openPx': open_px, 'excludePolygons': excludes, 'keepPx': keep_px, 'crop': [int(x0), int(y0), int(x1 - x0), int(y1 - y0)],
          'coverage': float(m.mean()), 'holeClearPx': hole_px, 'holeClearedPixels': opt.get('holeClearedPx', 0), 'cutout': Path(f'{prefix}.cutout.png').name, 'mask': Path(f'{prefix}.mask.png').name}
Path(f'{prefix}.report.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report))
