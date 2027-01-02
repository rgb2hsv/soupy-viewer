# Makes this folder's files, with BBSplat's own renderer (https://github.com/david-svitov/BBSplat) and antsy-library's src/flow/TrainBBSplat.py, which writes
# .bbsplat files:
#   python make.py <BBSplat> <TrainBBSplat.py>
# splats.bbsplat has some billboards, and expected.png how BBSplat draws them over black from the camera at the origin that looks along z, 400 x 300 pixels
# with a focal length of 500.
import importlib.util
import json
import math
import os
import sys
import zipfile
from types import SimpleNamespace

import numpy as np
import torch
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("trainbbsplat", os.path.abspath(sys.argv[2]))
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)
train = script.bbsplat(os.path.abspath(sys.argv[1]))
from utils import graphics_utils  # noqa: E402

random = np.random.default_rng(3)
side, bases = 16, 15
places, sizes, turns, bright, rests = [], [], [], [], []


def billboard(center, size, turn, opacity, change=0.0):
    """`turn` is an axis and an angle in degrees: at 0 the billboard faces along z."""
    axis, angle = np.array(turn[0], float), math.radians(turn[1])
    places.append(center)
    sizes.append(np.log(size))
    turns.append([math.cos(angle / 2), *(axis / np.linalg.norm(axis) * math.sin(angle / 2))])
    bright.append(opacity)
    rests.append(random.uniform(-change, change, (bases, 3)))


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
# Each at a depth of its own: which of two at the same depth is in front isn't told.
billboard((0, 0.9, 3), (4, 2), (X, 84), 0.97)  # the ground, which reaches almost to the camera
billboard((-1.1, -0.6, 5), (1, 0.6), (Z, 30), 1)  # large enough to see its texels
billboard((0.2, -0.5, 5.1), (0.8, 0.8), (Y, 80), 0.9)  # nearly edge-on
billboard((1.1, -0.6, 4), (0.8, 0.6), (Y, -55), 1, 0.4)
billboard((1.3, 0.3, 4.5), (1, 0.5), (X, 200), 0.8, 0.4)  # from behind
billboard((-0.4, -0.95, 4.1), (1e-4, 1e-4), (Z, 0), 1)  # far smaller than a pixel: most of them show nowhere
billboard((-0.2, -0.95, 4.2), (0.2, 1e-5), (Z, 0), 1)
billboard((0.02, 0.02, 0.15), (0.01, 0.01), (Y, 60), 0.7)  # nearer than BBSplat draws
for depth in random.permutation(np.linspace(3.1, 9, 40)):
    billboard((random.uniform(-2, 2), random.uniform(-1.2, 0.6), depth + 0.0123), 2 * np.exp(random.uniform(-4.5, -1.3, 2)), (random.normal(0, 1, 3), random.uniform(0, 180)), random.uniform(0.1, 1), 0.3)

# Each texture has a color of its own that changes along both axes, and texels that stand out. It fades to its edge, and every other one has a hole.
count = len(places)
i, j = np.mgrid[:side, :side] / (side - 1)
checks = (np.add(*np.mgrid[:side, :side]) % 2 * 2 - 1) * 0.12
color, alpha = np.zeros((count, 3, side, side)), np.zeros((count, side, side))
for k in range(count):
    for c, slope in enumerate((i - 0.5, j - 0.5, 1 - i - j)):
        color[k, c] = random.uniform(0.15, 0.6) + 0.3 * slope + checks
    alpha[k] = bright[k] * np.clip(4 * np.minimum(np.minimum(i, 1 - i), np.minimum(j, 1 - j)) + 0.3, 0, 1)
    if k % 2:
        alpha[k, 4:7, 8:13] = 0
base = random.uniform(-1.2, 0.6, (count, 3))  # a few of them under black with what the view adds

packed = os.path.join(here, "splats.bbsplat")
script.save(packed, *(np.array(v, np.float32) for v in (places, base, sizes, turns, rests, color, alpha)))


def read(file):
    """What the README says is in a .bbsplat: BBSplat draws that, rounding and all, so that only how it's drawn is compared."""
    with zipfile.ZipFile(file) as z:
        about = json.loads(z.read("bbsplat.json"))
        bytesOf = lambda name: np.frombuffer(z.read(name), np.uint8)
        b, harmonics = (bytesOf(name).astype(np.int64).reshape(-1, count) for name in ("splats.bin", "harmonics.bin"))
        textures = bytesOf("textures.bin").reshape(4, count, side, side).copy()
    zigzag = [sum(b[a * 4 + k] << 8 * k for k in range(4)) for a in range(3)]
    places = np.stack([np.cumsum(v >> 1 ^ -(v & 1)) * about["positionStep"] for v in zigzag], 1)
    colors = np.stack([about["colors"]["low"] + about["colors"]["step"] * (b[13 + c * 2] | b[14 + c * 2] << 8) for c in range(3)], 1)
    sizes = (about["sizes"]["low"] + about["sizes"]["step"] * b[19:21]).T
    word, turns = sum(b[21 + k] << 8 * k for k in range(4)), np.zeros((count, 4))
    for i in range(count):
        largest, rest = word[i] >> 30, [k for k in range(4) if k != word[i] >> 30]
        for n, k in enumerate(rest):
            turns[i, k] = ((word[i] >> 10 * (2 - n) & 1023) - 511) / 511 / math.sqrt(2)
        turns[i, largest] = math.sqrt(1 - (turns[i] ** 2).sum())
    textures[:, :, :, 0] = np.cumsum(textures[:, :, :, 0], 2, dtype=np.uint8)
    textures = np.cumsum(textures, 3, dtype=np.uint8) / 255
    rests = (harmonics.T - 128) * about["harmonicSteps"][0]
    return places, colors, sizes, turns, rests.reshape(count, bases, 3), textures[:3].transpose(1, 0, 2, 3), textures[3]


arrays = [np.array(v, np.float32) for v in read(packed)]
places, base, sizes, turns, rests, color, alpha = (torch.from_numpy(v).cuda() for v in arrays)
model = SimpleNamespace(get_xyz=places, active_sh_degree=3, max_sh_degree=3, get_scaling=sizes.exp(), get_rotation=torch.nn.functional.normalize(turns), get_features=torch.cat((base[:, None], rests), 1),
                        get_texture_alpha=alpha, get_texture_color=color)
lens = (400, 300, 500.0, 500.0, 200.0, 150.0)
camera = script.View(graphics_utils, np.eye(4)[:3], lens, np.zeros((300, 400, 3), np.uint8), None)
with torch.no_grad():
    drawn = train.render(camera, model, SimpleNamespace(compute_cov3D_python=False, convert_SHs_python=False, depth_ratio=0.0), torch.zeros(3, device="cuda"))["render"].clamp(0, 1)
Image.fromarray(np.round(drawn.permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)).save(os.path.join(here, "expected.png"), optimize=True)
print(count, "billboards")
