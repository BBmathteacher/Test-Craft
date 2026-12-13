"""印刷された数学の問題を想定した合成画像を作る（合成データ。実在の教材・生徒情報は含まない）。
使い方: python3 tests/integration/make-fixtures.py  → tests/integration/fixtures/*.png
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import random

FONT = next((p for p in ["/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf",
                         "/usr/share/fonts/truetype/fonts-japanese-gothic.ttf"] if Path(p).exists()), None)
OUT = Path(__file__).resolve().parent / "fixtures"
PROBLEMS = {
    "p1-compute": ("(1) 次の計算をせよ。", "3^2-4"),
    "p2-fraction": ("(2) 次の計算をせよ。", "1/2+1/3"),
    "p3-quadratic": ("(3) 次の方程式を解け。", "x^2-5x+6=0"),
}


def render(text, math, seed):
    rnd = random.Random(seed)
    img = Image.new("L", (1400, 360), 255)
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype(FONT, 48) if FONT else ImageFont.load_default()
    d.text((60, 70), text, fill=0, font=font)
    d.text((120, 190), math, fill=0, font=font)
    # 印刷・撮影らしさ：わずかな回転とぼかし、紙のノイズ
    img = img.rotate(rnd.uniform(-0.8, 0.8), fillcolor=255, resample=Image.BICUBIC)
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    px = img.load()
    for _ in range(4000):
        x, y = rnd.randrange(img.width), rnd.randrange(img.height)
        px[x, y] = max(0, px[x, y] - rnd.randrange(40))
    return img.convert("RGB")


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    parts = []
    for i, (name, (text, math)) in enumerate(PROBLEMS.items()):
        img = render(text, math, i)
        img.save(OUT / f"{name}.png")
        parts.append(img)
        print(OUT / f"{name}.png")
    # 3問を縦に並べた「印刷されたプリント1枚」
    page = Image.new("RGB", (1400, 360 * len(parts)), "white")
    for i, img in enumerate(parts):
        page.paste(img, (0, 360 * i))
    page.save(OUT / "page.png")
    print(OUT / "page.png")
