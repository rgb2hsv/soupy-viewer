# Makes this folder's files, with 2D Gaussian Splatting's own renderer (https://github.com/hbb1/2d-gaussian-splatting) and antsy-library's
# src/flow/Train2dgs.py, which writes .2dgs files:
#   python make.py <2d-gaussian-splatting> <Train2dgs.py>
# splats.ply has some splats as 2DGS saves them, splats.2dgs the same, and expected.png how 2DGS draws them over black from the camera at the
# origin that looks along z, 400 x 300 pixels with a focal length of 500.
import importlib.util
import math
import os
import sys
import types

import numpy as np
import torch
from PIL import Image
from plyfile import PlyData, PlyElement

here = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
from gaussian_renderer import render  # noqa: E402
from scene.gaussian_model import GaussianModel  # noqa: E402
from utils.graphics_utils import getProjectionMatrix  # noqa: E402

random = np.random.default_rng(3)
C0, bases = 0.28209479177387814, 15
rows = []


def splat(center, sizes, turn, color, opacity, change=0.0):
    """`turn` is an axis and an angle in degrees: at 0 the splat faces along z."""
    axis, angle = np.array(turn[0], float), math.radians(turn[1])
    q = [math.cos(angle / 2), *(axis / np.linalg.norm(axis) * math.sin(angle / 2))]
    rest = random.uniform(-change, change, bases * 3)
    rows.append([*center, 0, 0, 0, *((np.array(color) - 0.5) / C0), *rest, math.log(opacity / (1 - opacity)), *np.log(sizes), *q])


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
splat((0, 0.9, 3), (3, 0.8), (X, 84), (0.55, 0.6, 0.7), 0.97)  # the ground, which reaches almost to the camera
splat((-1.2, -0.3, 5), (0.35, 0.12), (Z, 30), (0.9, 0.2, 0.1), 0.95)
splat((0.2, -0.5, 5), (0.4, 0.4), (Y, 80), (0.1, 0.8, 0.2), 0.9)  # nearly edge-on
splat((1.1, -0.6, 4), (0.3, 0.2), (Y, -55), (0.2, 0.3, 0.95), 0.8, 0.4)
splat((1.3, -0.5, 4.5), (0.5, 0.25), (X, 40), (0.95, 0.9, 0.2), 0.6, 0.4)
splat((-0.4, -0.9, 4), (1e-4, 1e-4), (Z, 0), (1, 1, 1), 0.98)  # far smaller than a pixel
splat((-0.2, -0.9, 4), (0.2, 1e-5), (Z, 0), (1, 1, 1), 0.98)  # and a thin line
splat((0.5, 0.1, 0.3), (0.05, 0.05), (Y, 60), (0.8, 0.1, 0.8), 0.7)  # right before the camera
splat((0.0, 0.0, 0.15), (0.05, 0.05), (Z, 0), (1, 1, 1), 0.98)  # nearer than 2DGS draws
for _ in range(60):
    splat((random.uniform(-2, 2), random.uniform(-1.2, 0.6), random.uniform(3, 9)), np.exp(random.uniform(-4.5, -1.3, 2)), (random.normal(0, 1, 3), random.uniform(0, 180)),
          random.uniform(0, 1, 3), random.uniform(0.1, 0.98), 0.3)
names = ["x", "y", "z", "nx", "ny", "nz", *(f"f_dc_{k}" for k in range(3)), *(f"f_rest_{k}" for k in range(bases * 3)), "opacity", "scale_0", "scale_1", *(f"rot_{k}" for k in range(4))]
ply, zipped = os.path.join(here, "splats.ply"), os.path.join(here, "splats.2dgs")
PlyData([PlyElement.describe(np.array([tuple(r) for r in rows], [(n, "f4") for n in names]), "vertex")]).write(ply)
spec = importlib.util.spec_from_file_location("train2dgs", sys.argv[2])
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)
script.compress(ply, zipped)

width, height, focal = 400, 300, 500.0
fovX, fovY = 2 * math.atan(width / 2 / focal), 2 * math.atan(height / 2 / focal)
view = torch.eye(4).cuda()
projection = getProjectionMatrix(0.01, 100.0, fovX, fovY).transpose(0, 1).cuda()
camera = types.SimpleNamespace(FoVx=fovX, FoVy=fovY, image_width=width, image_height=height, znear=0.01, zfar=100.0, world_view_transform=view,
                               projection_matrix=projection, full_proj_transform=view @ projection, camera_center=torch.zeros(3).cuda())
gaussians = GaussianModel(3)
gaussians.load_ply(ply)
gaussians.active_sh_degree = 3
pipe = types.SimpleNamespace(compute_cov3D_python=False, convert_SHs_python=False, depth_ratio=0.0, debug=False)
with torch.no_grad():
    drawn = render(camera, gaussians, pipe, torch.zeros(3).cuda())["render"].clamp(0, 1)
Image.fromarray(np.round(drawn.permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)).save(os.path.join(here, "expected.png"), optimize=True)
