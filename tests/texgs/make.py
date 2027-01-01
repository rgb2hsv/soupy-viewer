# Makes this folder's files, with Texture-GS's own rasterizer (https://github.com/slothfulxtx/diff-gauss-uv-tex) and antsy-library's src/flow/TrainTextureGS.py, which
# writes .texgs files:
#   python make.py <TrainTextureGS.py>
# splats.texgs has some splats in a texture, and expected.png how Texture-GS draws them over black from the camera at the origin that looks along z, 400 x 300 pixels with a
# focal length of 500.
import importlib.util
import math
import os
import sys

import numpy as np
import torch
from diff_gauss_uv_tex import GaussianRasterizationSettings, GaussianRasterizer
from PIL import Image

here = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("traintexturegs", sys.argv[1])
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)

random = np.random.default_rng(3)
Side, Bases, Width, Height, Focal = 16, 15, 400, 300, 500.0
rows = []


def splat(center, sizes, turn, opacity, way, across, change=0.0):
    """`turn` is an axis and an angle in degrees: at 0 the splat's third axis is z. `way` is where its center is on the sphere, and a deviation goes `across` along it."""
    axis, angle = np.array(turn[0], float), math.radians(turn[1])
    q = np.array([math.cos(angle / 2), *(axis / np.linalg.norm(axis) * math.sin(angle / 2))])
    way = np.array(way, float) / np.linalg.norm(way)
    one = np.cross(way, [0.3, -0.5, 0.8])
    one /= np.linalg.norm(one)
    axes = script.axesOf(q[None])[0]
    slope = across * (np.outer(one, axes[:, 0]) / sizes[0] + np.outer(np.cross(way, one), axes[:, 1]) / sizes[1])
    rows.append((np.array(center, float), opacity, np.array(sizes, float), q, way, slope, random.uniform(-change, change, (Bases, 3))))


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
# No two of these are equally far, as the order that they're drawn in would be anyone's.
splat((-1.1, -0.6, 5.2), (0.5, 0.3, 0.01), (Z, 30), 0.98, (0.1, 0.2, 1), 0.2)  # large enough to see its texels
splat((0, -0.6, 5.1), (0.35, 0.35, 0.01), (Z, 0), 0.98, (1, 0.9, 0.2), 0.2)  # over an edge of the cube
splat((1.1, -0.6, 5), (0.4, 0.4, 0.01), (Y, 20), 0.98, (-1, 1, -1), 0.25)  # around a corner
splat((-1.1, 0.5, 4.9), (0.4, 0.4, 0.01), (X, 200), 0.98, (0, -1, 0.05), 0.5, 0.4)  # from behind, a large part of the sphere
splat((0, 0.5, 4.8), (0.4, 0.01, 0.3), (Z, 15), 0.9, (-1, 0, 0), 0.1)  # nearly edge-on
splat((1.1, 0.5, 4.5), (0.01, 0.3, 0.3), (Y, 75), 0.9, (0, 0, -1), 0.2, 0.4)  # flat along its first axis
splat((0.4, 0.9, 4), (1e-4, 1e-4, 1e-5), (Z, 0), 0.98, (1, 1, 1), 0.01)  # far smaller than a pixel
splat((0.02, 0.02, 0.15), (0.003, 0.002, 0.001), (Y, 60), 0.9, (1, 0, 0), 0.1)  # nearer than it draws
for _ in range(40):
    sizes = np.exp(random.uniform(-4.5, -1.5, 3))
    sizes[random.integers(3)] *= 0.05
    splat((random.uniform(-2, 2), random.uniform(-1.2, 1.2), random.uniform(5, 9)), sizes, (random.normal(0, 1, 3), random.uniform(0, 180)), random.uniform(0.1, 0.98), random.normal(0, 1, 3),
          random.uniform(0.02, 0.3), 0.3)
places, opacities, sizes, turns, ways, slopes, rest = (np.array(v, np.float32) for v in zip(*rows))
# Each face has a color of its own, that changes along it, with texels that stand out, a few of them past black and white.
down, along = np.mgrid[:Side, :Side]
texture = np.stack([random.uniform(0.2, 0.8, 3) + 0.4 * (along / Side - 0.5)[..., None] * [1, 0, -1] + 0.4 * (down / Side - 0.5)[..., None] * [0, 1, -1] + 0.25 * ((along + down) % 2 * 2 - 1)[..., None]
                    for _ in range(6)])
texture = ((texture - 0.5) / script.C0).astype(np.float32)
script.save(os.path.join(here, "splats.texgs"), places, np.log(opacities / (1 - opacities)), np.log(sizes), turns, rest, ways, slopes, texture)

gpu = lambda v: torch.from_numpy(np.ascontiguousarray(v)).float().cuda()
near, far = 0.01, 100.0
projection = np.array([[2 * Focal / Width, 0, 0, 0], [0, 2 * Focal / Height, 0, 0], [0, 0, far / (far - near), -far * near / (far - near)], [0, 0, 1, 0]])
settings = GaussianRasterizationSettings(image_height=Height, image_width=Width, tanfovx=Width / 2 / Focal, tanfovy=Height / 2 / Focal, bg=torch.zeros(3).cuda(), scale_modifier=1.0,
                                         viewmatrix=torch.eye(4).cuda(), projmatrix=gpu(projection.T), sh_degree=3, campos=torch.zeros(3).cuda(), prefiltered=False, debug=False)
with torch.no_grad():
    drawn = GaussianRasterizer(settings)(means3D=gpu(places), means2D=torch.zeros(len(places), 3).cuda(), shs=gpu(rest), opacities=gpu(opacities[:, None]), scales=gpu(sizes), rotations=gpu(turns),
                                         uvs=gpu(ways), gradient_uvs=gpu(slopes.reshape(-1, 9)), texture=gpu(texture))[0].clamp(0, 1)
Image.fromarray(np.round(drawn.permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)).save(os.path.join(here, "expected.png"), optimize=True)
print(len(rows), "splats")
