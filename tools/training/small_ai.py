"""What every training shares: the made-up ads, the large model, and the small AI that the contract
runs. Its structure must stay the same as in contract/src/model.rs."""

import os, struct
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from transformers import CLIPVisionModelWithProjection

dev = "cuda"
Z = np.load("data/layouts.npz")
lay = {s: [torch.tensor(Z[k + s]).to(dev) for k in "CMB"] for s in ("_train", "_test")}
MEAN, STD = (
    torch.tensor(v, device=dev).view(1, 3, 1, 1)
    for v in ([0.48145466, 0.4578275, 0.40821073], [0.26862954, 0.26130258, 0.27577711])
)

def ads(photo, s, which, bend):
    """Puts each photo into a layout. Returns the 128 x 128 ad as whole numbers."""
    C, M, B = (t[which] for t in lay[s])
    n = len(photo)
    x = photo.permute(0, 3, 1, 2).float()
    x0, y0, x1, y1 = B.T
    sx, sy = 128 / (x1 - x0), 128 / (y1 - y0)
    cx, cy = (x0 + x1) / 128 - 1, (y0 + y1) / 128 - 1
    tx = ty = torch.zeros(n, device=dev)
    z = 1.0
    if bend:
        z = 1 - torch.rand(n, device=dev) * 0.3
        tx, ty = ((torch.rand(n, device=dev) * 2 - 1) * (1 - z) for _ in "xy")
        f = torch.where(torch.rand(n, device=dev) < 0.5, -1.0, 1.0)
        sx = sx * f
        x = (
            x
            * (1 + torch.randn(n, 1, 1, 1, device=dev) * 0.15)
            * (1 + torch.randn(n, 3, 1, 1, device=dev) * 0.08)
            + torch.randn(n, 1, 1, 1, device=dev) * 12
        )
    o = torch.zeros_like(cx)
    m = torch.stack(
        [torch.stack([sx * z, o, tx - cx * sx * z], 1), torch.stack([o + 0, sy * z, ty - cy * sy * z], 1)], 1
    )
    x = F.grid_sample(
        x, F.affine_grid(m, (n, 3, 128, 128), align_corners=False), padding_mode="border", align_corners=False
    )
    a = M[:, None].float() / 255
    return (x * a + C.permute(0, 3, 1, 2).float() * (1 - a)).round().clamp(0, 255)


shrink = lambda a: torch.floor((F.avg_pool2d(a, 2) * 4 + 2) / 4)  # what the contract does first
TOP = 4.0
STEP = TOP / 255
STEPS = [
    (16, 32, 1),
    (32, 64, 2),
    (64, 64, 1),
    (64, 128, 2),
    (128, 128, 1),
    (128, 128, 1),
    (128, 128, 1),
    (128, 192, 2),
    (192, 192, 1),
]
IN, END = STEPS[0][0], STEPS[-1][1]
through = lambda x, r: x + (r - x).detach()


class Layer(nn.Module):
    def __init__(s, a, b, k, stride, groups):
        super().__init__()
        s.c = nn.Conv2d(a, b, k, stride, 0, groups=groups, bias=False)
        s.b = nn.BatchNorm2d(b)
        s.stride, s.groups, s.k = stride, groups, k

    def pad(s, x):
        return x if s.k == 1 else F.pad(x, (0, 1, 0, 1) if s.stride == 2 else (1, 1, 1, 1))

    def folded(s, given):
        k = s.b.weight / (s.b.running_var + 1e-5).sqrt()
        w = s.c.weight * k[:, None, None, None]
        b = s.b.bias - s.b.running_mean * k
        u = torch.maximum(w.detach().abs().amax((1, 2, 3)) / 127, b.detach().abs() / (given * 2**27)).clamp(
            min=1e-7
        )
        return w, b, u

    def forward(s, x, add, whole, given):
        if not whole:
            return (s.b(s.c(s.pad(x))) + add).clamp(0, TOP)
        w, b, u = s.folded(given)
        v = u[:, None, None, None]
        x = F.conv2d(s.pad(x), through(w, (w / v).round().clamp(-127, 127) * v), b, s.stride, 0, 1, s.groups)
        x = through(x, (x / STEP).round() * STEP)
        return (x + add).clamp(0, TOP)


class Net(nn.Module):
    def __init__(s):
        super().__init__()
        s.first = Layer(3, IN, 3, 2, 1)
        s.near = nn.ModuleList(Layer(a, a, 3, t, a) for a, _, t in STEPS)
        s.mix = nn.ModuleList(Layer(a, b, 1, 1, 1) for a, b, _ in STEPS)
        s.f = nn.Linear(END, 1)
        s.whole = False

    def body(s, x):
        x = s.first(x, 0, s.whole, 1 / 255)
        for (a, b, t), n, m in zip(STEPS, s.near, s.mix):
            x = m(n(x, 0, s.whole, STEP), x if a == b and t == 1 else 0, s.whole, STEP)
        return x.sum((2, 3))

    def forward(s, x):
        h = s.body(x)
        w = s.f.weight
        if s.whole:
            u = w.detach().abs().max() / 127
            w = through(w, (w / u).round() * u)
        return F.linear(h, w, s.f.bias)[:, 0], h


TEACHER = os.environ.get("TEACHER", "laion/CLIP-ViT-B-32-laion2B-s34B-b79K")
teacher = (
    CLIPVisionModelWithProjection.from_pretrained(TEACHER, torch_dtype=torch.float16).to(dev).eval()
)


def lesson(a):
    with torch.no_grad():
        return F.normalize(
            teacher(
                pixel_values=(
                    (F.interpolate(a / 255, size=224, mode="bicubic", antialias=False) - MEAN) / STD
                ).half()
            ).image_embeds.float(),
            dim=1,
        )


def pack(net):
    """The small AI in whole numbers, without its last layer: the bytes, and what `exact` needs."""
    made = []

    def write(l, given):
        w, b, u = l.folded(given)
        q = (w / u[:, None, None, None]).round().clamp(-127, 127).long()
        bias = (b / (u * given)).double().round().long()
        mult = (u.double() * given / STEP * 2**24).round().long()
        assert bias.abs().max() < 2**28 and mult.max() < 2**31, (bias.abs().max(), mult.max())
        made.append((l, q, bias, mult))
        return b"".join(
            struct.pack("<ii", bias[c], mult[c])
            + q[c].permute(1, 2, 0).cpu().numpy().astype(np.int8).tobytes()
            for c in range(len(q))
        )

    blob = write(net.first, 1 / 255)
    for n, m in zip(net.near, net.mix):
        blob += write(n, STEP) + write(m, STEP)
    return blob, made


def exact(made, x):
    """The 192 sums the contract gets before the last layer."""

    def run(k, x, add):
        l, q, b, m = made[k]
        s = F.conv2d(l.pad(x), q.double(), b.double(), l.stride, 0, 1, l.groups)
        return (torch.floor((s * m.double()[None, :, None, None] + 2**23) / 2**24) + add).clamp(0, 255)

    x = run(0, x.double(), 0)
    for k, (a, b, t) in enumerate(STEPS):
        x = run(2 * k + 2, run(2 * k + 1, x, 0), x if a == b and t == 1 else 0)
    return x.sum((2, 3)).long()
