"""Tách nền đồng màu khỏi GIF: python remove_bg.py <in.gif> <out.gif> [thresh]"""
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageSequence
from scipy import ndimage as ndi

MARK = (255, 0, 255)

def clear_bg(frame, thresh):
    rgb = frame.convert("RGB")
    w, h = rgb.size
    alpha = frame.convert("RGBA").split()[3]
    for seed in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if rgb.getpixel(seed) != MARK:
            ImageDraw.floodfill(rgb, seed, MARK, thresh=thresh)
    out = frame.convert("RGBA")
    px, ap = out.load(), rgb.load()
    for y in range(h):
        for x in range(w):
            if ap[x, y] == MARK:
                px[x, y] = (0, 0, 0, 0)
    return out

def remove_watermark(img):
    """Xóa chữ trắng nhỏ ở sát mép trên/dưới (watermark) và vá bằng màu xung quanh."""
    a = np.array(img)
    h, w = a.shape[:2]
    # mảnh vụn nhỏ (viền chữ còn sót) ở sát mép trên/dưới -> trong suốt
    lab0, _ = ndi.label(a[..., 3] > 0)
    for i, sl in enumerate(ndi.find_objects(lab0), 1):
        ys, xs = sl
        cy = (ys.start + ys.stop) / 2
        if (lab0[sl] == i).sum() < 600 and (xs.stop - xs.start) < 60 and (ys.stop - ys.start) < 40 \
                and (cy < 0.18 * h or cy > 0.82 * h):
            a[sl][lab0[sl] == i] = 0
    img = Image.fromarray(a)
    white = (a[..., :3].min(axis=2) >= 235) & (a[..., 3] > 0)
    lab, n = ndi.label(white)
    mask = np.zeros_like(white)
    for i, sl in enumerate(ndi.find_objects(lab), 1):
        ys, xs = sl
        area = (lab[sl] == i).sum()
        cy = (ys.start + ys.stop) / 2
        if area < 500 and (ys.stop - ys.start) < 32 and (xs.stop - xs.start) < 32 \
                and (cy < 0.30 * h or cy > 0.85 * h):
            mask[sl] |= lab[sl] == i
    if not mask.any():
        return img
    mask = ndi.binary_dilation(mask, iterations=2)
    out = a.copy()
    R = 6
    for y, x in zip(*np.nonzero(mask)):
        y0, y1, x0, x1 = max(0, y - R), min(h, y + R + 1), max(0, x - R), min(w, x + R + 1)
        win, m = a[y0:y1, x0:x1], mask[y0:y1, x0:x1]
        ok = ~m
        if not ok.any():
            continue
        op = ok & (win[..., 3] > 0)
        if op.sum() * 2 < ok.sum():
            out[y, x] = (0, 0, 0, 0)
        else:
            out[y, x, :3] = win[op][:, :3].mean(axis=0)
            out[y, x, 3] = 255
    return Image.fromarray(out)

def save(frames, durations, path):
    outs = []
    for f in frames:
        p = f.convert("RGB").quantize(colors=255, method=Image.MEDIANCUT)
        pal = p.getpalette()[:765]
        pal += [0] * (768 - len(pal))
        p.putpalette(pal)
        mask = f.split()[3].point(lambda a: 255 if a < 128 else 0)
        p.paste(255, mask)
        outs.append(p)
    outs[0].save(path, save_all=True, append_images=outs[1:], duration=durations,
                 loop=0, transparency=255, disposal=2, optimize=False)

if __name__ == "__main__":
    src, dst = sys.argv[1], sys.argv[2]
    thresh = int(sys.argv[3]) if len(sys.argv) > 3 else 40
    im = Image.open(src)
    frames, durs = [], []
    for fr in ImageSequence.Iterator(im):
        frames.append(remove_watermark(clear_bg(fr.copy(), thresh)))
        durs.append(fr.info.get("duration", 100) or 100)
    save(frames, durs, dst)
    print("OK", dst, len(frames))
