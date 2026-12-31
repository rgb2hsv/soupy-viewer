# Makes this folder's files, with GStex's own renderer (https://github.com/victor-rong/GStex) and antsy-library's src/flow/TrainGStex.py, which writes
# .gstex files:
#   python make.py <GStex> <TrainGStex.py>
# splats.gstex has some splats with textures, and expected.png how GStex draws them over black from the camera at the origin that looks along z, 400 x 300
# pixels with a focal length of 500.
import importlib.util
import math
import os
import sys
import tempfile

import numpy as np
import torch
from PIL import Image
from plyfile import PlyData, PlyElement

here = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("traingstex", sys.argv[2])
script = importlib.util.module_from_spec(spec)
spec.loader.exec_module(script)
gstex = script.withoutViewer(sys.argv[1])
from nerfstudio.cameras.cameras import Cameras  # noqa: E402

random = np.random.default_rng(3)
bases = 15
rows = []


def splat(center, sizes, turn, opacity, change=0.0):
    """`turn` is an axis and an angle in degrees: at 0 the splat faces along z."""
    axis, angle = np.array(turn[0], float), math.radians(turn[1])
    q = [math.cos(angle / 2), *(axis / np.linalg.norm(axis) * math.sin(angle / 2))]
    rows.append([*center, 0, 0, 0, 0, 0, 0, *random.uniform(-change, change, bases * 3), math.log(opacity / (1 - opacity)), *np.log(sizes), *q])


X, Y, Z = (1, 0, 0), (0, 1, 0), (0, 0, 1)
splat((0, 0.9, 3), (2, 0.7), (X, 84), 0.97)  # the ground, which reaches almost to the camera
splat((-1.1, -0.6, 5), (0.5, 0.3), (Z, 30), 0.98)  # large enough to see its texels
splat((0.2, -0.5, 5), (0.4, 0.4), (Y, 80), 0.9)  # nearly edge-on
splat((1.1, -0.6, 4), (0.4, 0.3), (Y, -55), 0.98, 0.4)
splat((1.3, 0.3, 4.5), (0.5, 0.25), (X, 200), 0.8, 0.4)  # from behind
splat((-0.4, -0.95, 4), (1e-4, 1e-4), (Z, 0), 0.98)  # far smaller than a pixel
splat((-0.2, -0.95, 4), (0.2, 1e-5), (Z, 0), 0.98)  # and a thin line
splat((0.02, 0.02, 0.15), (0.003, 0.002), (Y, 60), 0.7)  # nearer than 2DGS draws
for _ in range(40):
    splat((random.uniform(-2, 2), random.uniform(-1.2, 0.6), random.uniform(3, 9)), np.exp(random.uniform(-4.5, -1.3, 2)), (random.normal(0, 1, 3), random.uniform(0, 180)),
          random.uniform(0.1, 0.98), 0.3)
names = ["x", "y", "z", "nx", "ny", "nz", *(f"f_dc_{k}" for k in range(3)), *(f"f_rest_{k}" for k in range(bases * 3)), "opacity", "scale_0", "scale_1", *(f"rot_{k}" for k in range(4))]
with tempfile.TemporaryDirectory() as folder:
    PlyData([PlyElement.describe(np.array([tuple(r) for r in rows], [(n, "f4") for n in names]), "vertex")]).write(folder + "/start.ply")
    config = gstex.GStexModelConfig(init_ply=folder + "/start.ply", sh_degree=3, pixel_num=3000.0, background_color="black", fix_init=False, sigma_factor=script.REACH, enable_collider=False)
    model = gstex.GStexModel(config, scene_box=None, num_train_data=1).to("cuda")
model.train()
model.build_charts()
model.step = 10**9  # all harmonics
# Each texture has a color of its own, that changes along both axes, with texels that stand out, a few of them past black and white.
dims = model.texture_dims.cpu().numpy()[:, :2].astype(int)
texels = []
for h, w in dims:
    i, j = np.mgrid[:h, :w]
    color = random.uniform(0.1, 0.9, 3) + 0.3 * (i / h - 0.5)[..., None] * [1, 0, -1] + 0.3 * (j / w - 0.5)[..., None] * [0, 1, -1] + 0.25 * ((i + j) % 2 * 2 - 1)[..., None]
    texels.append(color.reshape(-1, 3))
texels = ((np.concatenate(texels) - 0.5) / script.C0).astype(np.float32)
model.texture_dc.texture.data[:len(texels)] = torch.from_numpy(texels).cuda()

cpu = lambda t: t.detach().cpu().numpy()
script.save(os.path.join(here, "splats.gstex"), cpu(model.means), cpu(model.opacities)[:, 0], cpu(model.scales)[:, :2], cpu(model.quats), cpu(model.features_rest), dims, texels)
value = lambda v: torch.tensor([[v]], dtype=torch.float32)
pose = torch.tensor([[[1, 0, 0, 0], [0, -1, 0, 0], [0, 0, -1, 0]]], dtype=torch.float32)  # Nerfstudio's cameras have y up and look along -z
camera = Cameras(pose, value(500.0), value(500.0), value(200.0), value(150.0), torch.tensor([[400]]), torch.tensor([[300]])).to("cuda")
with torch.no_grad():
    drawn = model(camera)["rgb"].clamp(0, 1)
Image.fromarray(np.round(cpu(drawn) * 255).astype(np.uint8)).save(os.path.join(here, "expected.png"), optimize=True)
print(len(rows), "splats,", len(texels), "texels")
