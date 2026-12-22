"""train.py <rule> [steps]: a small AI for one rule, taught by labels and by a large open model."""

import json, pathlib, struct, sys, time
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from small_ai import END, STEP, Net, ads, dev, exact, lesson, pack, shrink

out = pathlib.Path("out") / pathlib.Path(sys.argv[1]).stem
total = int(sys.argv[2]) if len(sys.argv) > 2 else 16000
rule = json.load(open(out / "rule.json"))
only = rule["mode"] == "only"
torch.manual_seed(1)
rng = np.random.default_rng(1)
L = json.load(open(out / "photos.json"))
P = np.load(out / "photos.npy")
ok = np.load(out / "ok.npy")
KINDS = ("subject", "close", "other")
pick = lambda s, k: np.array([i for i, x in enumerate(L) if ok[i] and x[0] == s and x[2] == k])
pools = [pick("train", k) for k in KINDS]
print("training photos", [len(p) for p in pools])
net = Net().to(dev)
nn.init.zeros_(net.f.weight)
head = nn.Linear(512, 1).to(dev)
match = nn.Linear(END, 512).to(dev)
ho = torch.optim.Adam(head.parameters(), 1e-2)
opt = torch.optim.AdamW(
    [{"params": [p for p in net.parameters()]}, {"params": match.parameters()}], 3e-3, weight_decay=0.02
)
copies = 12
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
with torch.no_grad():
    blob, made = pack(net)
    u = net.f.weight.abs().max() / 127
    fq = (net.f.weight / u).round().long()
    fb = (net.f.bias / (u * STEP)).round().long()
    if only:  # it learned to find the subject, and here the subject is what may go up
        fq, fb = -fq, -fb
    blob += struct.pack("<i", fb[0]) + fq[0].cpu().numpy().astype(np.int8).tobytes()
    open(out / "ai.bin", "wb").write(blob)


def scores(split, kind):
    """The small AI's scores on ads made with photos and layouts it never saw."""
    i = pick(split, kind)
    r = []
    with torch.no_grad():
        for c in np.array_split(np.arange(len(i)), max(1, len(i) // 256)):
            photos = torch.from_numpy(P[i[c]]).to(dev)
            a = ads(photos, "_test", torch.tensor(c % 1500, device=dev), False)
            seen = exact(made, shrink(a)).double()
            r.append(F.linear(seen, fq.double(), fb.double())[:, 0].long())
    return torch.cat(r).cpu().numpy()


# Below low an ad goes up, from high on it is refused. 5% of the ads to refuse score below low,
# and 5% of the others score high or more.
S = {k: scores("validation", k) for k in KINDS}
others = np.concatenate([S["close"], S["other"]])
bad, good = (others, S["subject"]) if only else (S["subject"], others)
low, high = int(np.quantile(bad, 0.05)), int(np.quantile(good, 0.95))
if low > high:  # it separates them so well that nothing has to wait
    low = high = (low + high) // 2
json.dump({"name": rule["name"], "low": low, "high": high}, open(out / "ai.json", "w"))

print(f"\n{rule['name']}: low {low}, high {high}, {len(blob):,} bytes. On photos it never saw:")
print(f"{'':10}{'photos':>8}{'goes up':>10}{'waits':>10}{'refused':>10}")
for k in KINDS:
    x = scores("test", k)
    parts = [(x < low).mean(), ((x >= low) & (x < high)).mean(), (x >= high).mean()]
    print(f"{k:10}{len(x):8}" + "".join(f"{p:10.1%}" for p in parts))
