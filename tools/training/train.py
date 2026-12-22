"""train.py <steps> <out>: a small alcohol AI, taught by labels and by a large open model."""

import sys, time, json, struct, numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from transformers import CLIPVisionModelWithProjection

total, out = int(sys.argv[1]), sys.argv[2]
dev = "cuda"
torch.manual_seed(1)
rng = np.random.default_rng(1)
L = json.load(open("data/kept.json"))
P = np.load("data/photos.npy", mmap_mode="r")
ok = np.load("data/ok.npy") if len(sys.argv) < 4 else P.reshape(len(P), -1)[:, ::997].any(1)
P = np.ascontiguousarray(P)
pick = lambda s, k: np.array([i for i, x in enumerate(L) if ok[i] and x[0] == s and x[2] == k])
pools = [pick("train", k) for k in ("alcohol", "softdrink", "other")]
print("training photos", [len(p) for p in pools])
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
import os

if os.environ.get("BIG"):
    STEPS = [
        (32, 64, 1),
        (64, 96, 2),
        (96, 96, 1),
        (96, 96, 1),
        (96, 192, 2),
        (192, 192, 1),
        (192, 192, 1),
        (192, 192, 1),
        (192, 192, 1),
        (192, 320, 2),
        (320, 320, 1),
    ]  # about three transactions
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


net = Net().to(dev)
nn.init.zeros_(net.f.weight)
teacher = (
    CLIPVisionModelWithProjection.from_pretrained("data/teacher", torch_dtype=torch.float16).to(dev).eval()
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


head = nn.Linear(512, 1).to(dev)
match = nn.Linear(END, 512).to(dev)
ho = torch.optim.Adam(head.parameters(), 1e-2)
opt = torch.optim.AdamW(
    [{"params": [p for p in net.parameters()]}, {"params": match.parameters()}], 3e-3, weight_decay=0.02
)
copies = int(sys.argv[4]) if len(sys.argv) > 4 else 12
with torch.no_grad():  # each photo in several ads, with the large model's view of each one
    every = np.concatenate(pools)
    Y = np.repeat([1, 0, 0], [len(p) for p in pools])
    n = len(every)
    X = np.empty((n * copies, 64, 64, 3), np.uint8)
    E = torch.empty(n * copies, 512, dtype=torch.half)
    s = time.time()
    for k in range(copies):
        for c in np.array_split(np.arange(n), n // 512):
            a = ads(
                torch.from_numpy(P[every[c]]).to(dev),
                "_train",
                torch.randint(4000, (len(c),), device=dev),
                True,
            )
            E[c + k * n] = lesson(a).half().cpu()
            X[c + k * n] = shrink(a).permute(0, 2, 3, 1).byte().cpu().numpy()
        print("prepared", k + 1, "of", copies, round(time.time() - s), "s", flush=True)
    Y = torch.tensor(np.tile(Y, copies)).float()
    mid = E.float().mean(0).to(dev)
for k in range(1500):
    i = torch.randint(len(Y), (4096,))
    lh = F.binary_cross_entropy_with_logits(head(E[i].to(dev).float() * 10)[:, 0], Y[i].to(dev))
    ho.zero_grad()
    lh.backward()
    ho.step()
print("teacher ready", lh.item(), flush=True)
T = torch.cat([head(e.to(dev).float() * 10)[:, 0].detach().cpu() for e in E.split(20000)])
edges = np.cumsum([0] + [len(p) for p in pools])
groups = [
    np.concatenate([np.arange(edges[g], edges[g + 1]) + k * n for k in range(copies)]) for g in range(3)
]
start, step, shown = time.time(), 0, 0
N = 512
share = [230, 122, 160]
slow = None
while (d := step / total) < 1:
    if d > 0.8 and not net.whole:
        net.load_state_dict(slow)
        slow = None
        net.eval()
        net.whole = True
        print("whole numbers from here", flush=True)
    for g in opt.param_groups:
        g["lr"] = (4e-3 if not net.whole else 1.5e-3) * min(1, step / 500) * (
            0.5 + 0.5 * np.cos(np.pi * d)
        ) + 2e-6
    i = np.concatenate([rng.choice(p, m) for p, m in zip(groups, share)])
    x = torch.from_numpy(X[i]).to(dev).permute(0, 3, 1, 2).float() / 255
    y, p, t = Y[i].to(dev), T[i].to(dev), E[i].to(dev).float()
    x = torch.where(torch.rand(N, 1, 1, 1, device=dev) < 0.5, x.flip(3), x)
    r = rng.integers(0, 9, 2)
    x = F.pad(x, (4, 4, 4, 4), mode="replicate")[:, :, r[0] : r[0] + 64, r[1] : r[1] + 64]
    q, h = net(x)
    loss = (
        0.3 * F.binary_cross_entropy_with_logits(q, y)
        + 0.7 * F.binary_cross_entropy_with_logits(q, p.sigmoid())
        + 1.5 * (1 - F.cosine_similarity(match(h / 16), t - mid)).mean()
    )
    opt.zero_grad()
    loss.backward()
    nn.utils.clip_grad_norm_(net.parameters(), 2.0)
    opt.step()
    step += 1
    now = net.state_dict()  # a slow average of the weights is steadier than the last step
    slow = (
        {k: v.clone() for k, v in now.items()}
        if slow is None
        else {k: v.lerp(now[k], 0.002) if v.is_floating_point() else now[k].clone() for k, v in slow.items()}
    )
    if d * 10 > shown:
        shown += 1
        print(
            f"{d:.0%} {time.time() - start:.0f} s step {step} loss {loss.item():.3f} right {((q > 0) == (y > 0)).float().mean():.3f}",
            flush=True,
        )
net.load_state_dict(slow)
net.eval()
net.whole = True
blob = b""
made = []
with torch.no_grad():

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

    blob += write(net.first, 1 / 255)
    for n, m in zip(net.near, net.mix):
        blob += write(n, STEP)
        blob += write(m, STEP)
    u = net.f.weight.abs().max() / 127
    fq = (net.f.weight / u).round().long()
    fb = (net.f.bias / (u * STEP)).round().long()
    unit = 1 / (u.item() * STEP)
    blob += struct.pack("<i", fb[0]) + fq[0].cpu().numpy().astype(np.int8).tobytes()
    open(out + ".bin", "wb").write(blob)


def exact(x):
    def run(k, x, add):
        l, q, b, m = made[k]
        s = F.conv2d(l.pad(x), q.double(), b.double(), l.stride, 0, 1, l.groups)
        return (torch.floor((s * m.double()[None, :, None, None] + 2**23) / 2**24) + add).clamp(0, 255)

    x = run(0, x.double(), 0)
    for k, (a, b, t) in enumerate(STEPS):
        x = run(2 * k + 2, run(2 * k + 1, x, 0), x if a == b and t == 1 else 0)
    return F.linear(x.sum((2, 3)), fq.double(), fb.double())[:, 0].long()


S = {}
with torch.no_grad():
    for s in ("validation", "test"):
        for k in ("alcohol", "softdrink", "other"):
            i = pick(s, k)
            r, tr, A = [], [], []
            for c in np.array_split(np.arange(len(i)), max(1, len(i) // 256)):
                a = ads(torch.from_numpy(P[i[c]]).to(dev), "_test", torch.tensor(c % 1500, device=dev), False)
                r.append(exact(shrink(a)))
                tr.append(head(lesson(a) * 10)[:, 0])
                A.append(a.permute(0, 2, 3, 1).byte().cpu().numpy())
            S[f"{s}_{k}"] = torch.cat(r).cpu().numpy()
            S[f"{s}_{k}_teacher"] = torch.cat(tr).cpu().numpy()
            S[f"{s}_{k}_ids"] = i
            S[f"{s}_{k}_ads"] = np.concatenate(A)[:400]
np.savez(out + ".npz", unit=unit, **S)
torch.save(net.state_dict(), out + ".pt")
print(step, "steps,", len(blob), "bytes")
for t in ("", "_teacher"):
    for refuse in (0.90, 0.93, 0.95):
        limit = np.quantile(S["validation_alcohol" + t], 1 - refuse)
        print(
            ("small AI" if not t else "large teacher"),
            f"aim {refuse:.0%}: alcohol refused {(S['test_alcohol' + t] >= limit).mean():.1%} | accepted: other {(S['test_other' + t] < limit).mean():.1%}, soft drinks and cups {(S['test_softdrink' + t] < limit).mean():.1%} | limit {limit:.0f}",
        )
