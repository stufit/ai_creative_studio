#!/usr/bin/env python3
"""Synthetic, neutral inputs for the Wan Animate compatibility smoke (no real people, no third-party content).

Writes next to this file:
  animate_driving_480x832_30fps_2s.mp4   a drawn mannequin waving one arm and swaying (driving / source video)
  animate_character_480x832.png          a different drawn mannequin, standing (character image)
  animate_mask_480x832.png               white box over the mannequin of the video (optional mix mask)

Run with the wan-animate-mlx venv python (needs Pillow, numpy, imageio-ffmpeg).
"""
import math
from pathlib import Path

import imageio
import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
W, H, FPS, SECONDS = 480, 832, 30, 2


def limb(d, a, b, width, color):
    d.line([a, b], fill=color, width=width)
    for p in (a, b):
        d.ellipse([p[0] - width / 2, p[1] - width / 2, p[0] + width / 2, p[1] + width / 2], fill=color)


def mannequin(t, skin, shirt, trousers, background, floor, wave=True):
    """One frame: t in [0, 1). Front view, arms and legs as thick rounded limbs."""
    im = Image.new("RGB", (W, H), background)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 650, W, H], fill=floor)
    sway = 14 * math.sin(2 * math.pi * t) if wave else 0
    cx, top = W / 2 + sway, 170
    neck, hip = (cx, top + 95), (cx + sway * 0.3, top + 330)
    ls, rs = (neck[0] - 62, neck[1] + 18), (neck[0] + 62, neck[1] + 18)
    lh, rh = (hip[0] - 34, hip[1]), (hip[0] + 34, hip[1])
    # legs
    for hp, foot_x in ((lh, cx - 48), (rh, cx + 48)):
        knee = ((hp[0] + foot_x) / 2, hp[1] + 130)
        limb(d, hp, knee, 44, trousers)
        limb(d, knee, (foot_x, hp[1] + 265), 38, trousers)
        d.ellipse([foot_x - 30, hp[1] + 255, foot_x + 30, hp[1] + 290], fill=(60, 50, 45))
    # torso
    d.rounded_rectangle([ls[0] - 8, ls[1] - 22, rs[0] + 8, hip[1] + 14], radius=30, fill=shirt)
    # left arm hangs, right arm waves
    limb(d, ls, (ls[0] - 22, ls[1] + 105), 34, shirt)
    limb(d, (ls[0] - 22, ls[1] + 105), (ls[0] - 26, ls[1] + 205), 28, skin)
    if wave:
        a = math.radians(-65 + 30 * math.sin(4 * math.pi * t))
        elbow = (rs[0] + 70, rs[1] - 40)
        hand = (elbow[0] + 95 * math.cos(a), elbow[1] + 95 * math.sin(a))
    else:
        elbow, hand = (rs[0] + 22, rs[1] + 105), (rs[0] + 26, rs[1] + 205)
    limb(d, rs, elbow, 34, shirt)
    limb(d, elbow, hand, 28, skin)
    d.ellipse([hand[0] - 20, hand[1] - 20, hand[0] + 20, hand[1] + 20], fill=skin)
    # neck + head with a schematic face
    limb(d, (cx, top + 70), neck, 30, skin)
    d.ellipse([cx - 52, top - 40, cx + 52, top + 78], fill=skin)
    d.pieslice([cx - 54, top - 46, cx + 54, top + 40], 180, 360, fill=(70, 50, 40))
    for ex in (-20, 20):
        d.ellipse([cx + ex - 6, top + 10, cx + ex + 6, top + 22], fill=(40, 40, 50))
    d.line([cx, top + 22, cx, top + 40], fill=(150, 110, 90), width=3)
    d.arc([cx - 18, top + 36, cx + 18, top + 60], 20, 160, fill=(150, 60, 60), width=4)
    return im, (int(cx - 150), 100, int(cx + 200), 800)


def main():
    frames, box = [], None
    for i in range(FPS * SECONDS):
        im, b = mannequin(i / (FPS * SECONDS), (232, 190, 160), (60, 110, 190), (55, 60, 75), (205, 215, 225), (150, 150, 155))
        frames.append(np.asarray(im))
        box = b if box is None else (min(box[0], b[0]), box[1], max(box[2], b[2]), box[3])
    imageio.mimwrite(str(HERE / "animate_driving_480x832_30fps_2s.mp4"), frames, fps=FPS, codec="libx264", quality=8, macro_block_size=16)
    character, _ = mannequin(0.0, (225, 180, 150), (200, 70, 60), (70, 90, 60), (235, 225, 205), (170, 150, 130), wave=False)
    character.save(HERE / "animate_character_480x832.png")
    mask = Image.new("L", (W, H), 0)
    ImageDraw.Draw(mask).rectangle([max(0, box[0]), box[1], min(W, box[2]), box[3]], fill=255)
    mask.save(HERE / "animate_mask_480x832.png")


if __name__ == "__main__":
    main()
