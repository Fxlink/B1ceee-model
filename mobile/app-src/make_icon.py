# -*- coding: utf-8 -*-
"""生成小冰第一步启动图标：深色圆角底 + 六瓣雪花，输出五档 mipmap。"""
import math
import os
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(ROOT, 'res')
SIZE = 512
BG = (15, 22, 34, 255)
FG = (127, 212, 255, 255)
WHITE = (235, 244, 255, 255)

def snowflake(draw, cx, cy, r, w):
    arms = 6
    for i in range(arms):
        a = math.radians(i * 60)
        x2 = cx + r * math.cos(a)
        y2 = cy + r * math.sin(a)
        draw.line([(cx, cy), (x2, y2)], fill=FG, width=w)
        # 枝杈
        for frac in (0.55, 0.8):
            bx = cx + r * frac * math.cos(a)
            by = cy + r * frac * math.sin(a)
            for off in (-35, 35):
                ba = a + math.radians(off)
                bl = r * 0.22
                draw.line([(bx, by),
                           (bx + bl * math.cos(ba), by + bl * math.sin(ba))],
                          fill=WHITE, width=int(w * 0.7))
    # 中心圆
    draw.ellipse([cx - w, cy - w, cx + w, cy + w], fill=WHITE)

def make():
    img = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # 圆角底
    radius = int(SIZE * 0.22)
    d.rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=radius, fill=BG)
    snowflake(d, SIZE // 2, SIZE // 2, int(SIZE * 0.30), int(SIZE * 0.055))

    buckets = {
        'mipmap-mdpi': 48,
        'mipmap-hdpi': 72,
        'mipmap-xhdpi': 96,
        'mipmap-xxhdpi': 144,
        'mipmap-xxxhdpi': 192,
    }
    for bucket, px in buckets.items():
        out = os.path.join(RES, bucket, 'ic_launcher.png')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        img.resize((px, px), Image.LANCZOS).save(out, 'PNG')
        print(bucket, px)

if __name__ == '__main__':
    make()
