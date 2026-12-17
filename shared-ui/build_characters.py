"""Quét characters/ và sinh characters.json (chạy lại mỗi khi thêm/sửa nhân vật)."""
import json, re
from pathlib import Path

ROOT = Path(__file__).parent / "characters"
IMG = {".gif", ".png", ".webp"}
SND = [".wav", ".mp3", ".ogg"]
LANG = re.compile(r"^(?P<stem>.+)-(?P<lang>[A-Za-z]{2,3})$")

try:
    from PIL import Image
except ImportError:
    Image = None
THUMB = 128   # ảnh tĩnh nhỏ cho lưới/dải chọn: tránh giải mã hàng chục GIF động cùng lúc (tốn RAM)

def make_thumb(src, dst):
    if dst.exists() and dst.stat().st_mtime >= src.stat().st_mtime:
        return True
    if Image is None:
        return False
    im = Image.open(src)
    im.seek(im.n_frames // 3)
    f = im.convert("RGBA")
    f.thumbnail((THUMB, THUMB), Image.LANCZOS)
    dst.parent.mkdir(exist_ok=True)
    f.save(dst, optimize=True)
    return True

def txt(p):
    return p.read_text(encoding="utf-8").strip() if p.exists() else ""

out = {}
for d in sorted(p for p in ROOT.iterdir() if p.is_dir()):
    imgs = sorted(p for p in d.iterdir() if p.suffix.lower() in IMG)
    stems = {p.stem for p in imgs}
    langs, messages = set(), {}
    for f in d.glob("*.txt"):
        m = LANG.match(f.stem)
        if m and (m["stem"] == "poruke" or m["stem"] in stems):
            langs.add(m["lang"].lower())
        if m and m["stem"] == "poruke":
            lines = [l.strip() for l in f.read_text(encoding="utf-8").splitlines() if l.strip()]
            if lines: messages[m["lang"].lower()] = lines
    f = d / "poruke.txt"
    if f.exists():
        lines = [l.strip() for l in f.read_text(encoding="utf-8").splitlines() if l.strip()]
        if lines: messages[""] = lines
    scenes = []
    for img in imgs:
        texts = {l: txt(d / f"{img.stem}-{l}.txt") for l in langs}
        texts[""] = txt(d / f"{img.stem}.txt")
        snd = next((img.with_suffix(e).name for e in SND if img.with_suffix(e).exists()), None)
        thumb = None
        if img.suffix.lower() == ".gif" and make_thumb(img, d / "thumbs" / f"{img.stem}.png"):
            thumb = f"thumbs/{img.stem}.png"
        scenes.append({"image": img.name, "thumb": thumb, "texts": {k: v for k, v in texts.items() if v}, "sound": snd})
    dflt = next((f"zadano{e}" for e in SND if (d / f"zadano{e}").exists()), None)
    lf = d / "labels-vi.json"
    labels = {"vi": json.loads(lf.read_text(encoding="utf-8"))} if lf.exists() else {}
    out[d.name] = {"labels": labels, "langs": sorted(langs), "scenes": scenes, "messages": messages, "defaultSound": dflt}

# Âm thanh dùng chung: quét audio/ -> audio/sounds.json (danh sách để chọn cho từng GIF)
AUDIO = Path(__file__).parent / "audio"
AUDIO.mkdir(exist_ok=True)
import unicodedata
sounds = [{"file": unicodedata.normalize("NFC", f.name), "label": unicodedata.normalize("NFC", re.sub(r"[-_]+", " ", f.stem).strip())}
          for f in sorted(AUDIO.iterdir(), key=lambda x: x.name.lower()) if f.suffix.lower() in SND]
(AUDIO / "sounds.json").write_text(json.dumps(sounds, ensure_ascii=False, indent=1), encoding="utf-8")
print("Âm thanh:", len(sounds))

(Path(__file__).parent / "characters.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
if Image is None:
    print("Cảnh báo: chưa cài Pillow (pip install pillow) nên không tạo được ảnh thumbnail")
print("OK:", {k: len(v["scenes"]) for k, v in out.items()})
