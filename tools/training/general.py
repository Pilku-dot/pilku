"""general.py [steps]: a small AI that describes any picture. Owners teach it their own rule later.

It gets no labels. It learns to place pictures near or far from each other as a large open model
does. It uses the training photos of every folder in out."""

import json, pathlib, struct, sys, time
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from small_ai import END, Net, ads, dev, lesson, pack, shrink

total = int(sys.argv[1]) if len(sys.argv) > 1 else 35000
SIZE = 128  # numbers we keep of each answer of the large model
COPIES = 6
BATCH = 768
torch.manual_seed(1)
rng = np.random.default_rng(1)

photos, known = [], set()
for folder in sorted(p.parent for p in pathlib.Path("out").glob("*/ok.npy")):
    listed, ok = json.load(open(folder / "photos.json")), np.load(folder / "ok.npy")
    use = []
    for i, (split, name, _) in enumerate(listed):
        if split == "train" and ok[i] and name not in known:
            known.add(name)
            use.append(i)
    photos.append(np.load(folder / "photos.npy", mmap_mode="r")[use])
photos = np.concatenate(photos)
n = len(photos)
print("training photos", n, flush=True)

start = time.time()
X = np.empty((n * COPIES, 64, 64, 3), np.uint8)
E = torch.empty(n * COPIES, 512, dtype=torch.half)
with torch.no_grad():  # each photo in several ads, with the large model's view of each one
    for k in range(COPIES):
        for c in np.array_split(np.arange(n), max(1, n // 512)):
            layouts = torch.randint(4000, (len(c),), device=dev)
            a = ads(torch.from_numpy(photos[c]).to(dev), "_train", layouts, True)
            E[c + k * n] = lesson(a).half().cpu()
            X[c + k * n] = shrink(a).permute(0, 2, 3, 1).byte().cpu().numpy()
        print("prepared", k + 1, "of", COPIES, round(time.time() - start), "s", flush=True)

# The directions in which the large model's answers differ most.
some = E[torch.randperm(len(E))[:200_000]].float()
middle = some.mean(0)
axes = torch.linalg.svd(some[:60_000] - middle, full_matrices=False)[2][:SIZE].T
T = torch.cat([F.normalize((e.float() - middle) @ axes, dim=1).half() for e in E.split(50_000)])
del E

net = Net().to(dev)
match = nn.Linear(END, SIZE).to(dev)
both = nn.ModuleList([net, match])
learned = [p for p in net.parameters() if p is not net.f.weight and p is not net.f.bias]
opt = torch.optim.AdamW([*learned, *match.parameters()], 3e-3, weight_decay=0.02)
slow = None
start = time.time()
for step in range(total):
    d = step / total
    if d > 0.8 and not net.whole:
        both.load_state_dict(slow)
        slow = None
        net.eval()
        net.whole = True
        print("whole numbers from here", flush=True)
    for g in opt.param_groups:
        top = 1.5e-3 if net.whole else 4e-3
        g["lr"] = top * min(1, (step + 1) / 500) * (0.5 + 0.5 * np.cos(np.pi * d)) + 2e-6
    i = np.sort(rng.integers(0, len(X), BATCH))
    x = torch.from_numpy(X[i]).to(dev).permute(0, 3, 1, 2).float() / 255
    t = T[i].to(dev).float()
    x = torch.where(torch.rand(BATCH, 1, 1, 1, device=dev) < 0.5, x.flip(3), x)
    r = rng.integers(0, 9, 2)
    x = F.pad(x, (4, 4, 4, 4), mode="replicate")[:, :, r[0] : r[0] + 64, r[1] : r[1] + 64]
    q = F.normalize(match(net.body(x) / 16), dim=1)
    near = (t @ t.T / 0.1).softmax(1)  # which pictures the large model finds alike
    loss = 2 * (1 - (q * t).sum(1)).mean() + 0.5 * F.cross_entropy(q @ t.T / 0.1, near)
    opt.zero_grad()
    loss.backward()
    nn.utils.clip_grad_norm_(both.parameters(), 2.0)
    opt.step()
    now = both.state_dict()  # a slow average of the weights is steadier than the last step
    slow = (
        {k: v.clone() for k, v in now.items()}
        if slow is None
        else {k: v.lerp(now[k], 0.002) if v.is_floating_point() else now[k].clone() for k, v in slow.items()}
    )
    if step % 2000 == 0:
        alike = (q * t).sum(1).mean()
        print(f"step {step} {time.time() - start:.0f} s loss {loss.item():.3f} alike {alike:.3f}", flush=True)

both.load_state_dict(slow)
net.eval()
net.whole = True
with torch.no_grad():
    blob, _ = pack(net)
out = pathlib.Path("out/general")
out.mkdir(parents=True, exist_ok=True)
# The last layer is empty and the limits never decide: the owner's lessons do.
(out / "ai.bin").write_bytes(blob + struct.pack("<i", 0) + bytes(END))
json.dump({"name": "General", "low": -(2**31), "high": 2**31 - 1}, open(out / "ai.json", "w"))
print("done, see", out / "ai.bin")
