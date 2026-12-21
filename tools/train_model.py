# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy==2.3.5", "pillow==12.0.0", "torch==2.9.1"]
# [[tool.uv.index]]
# name = "cpu"
# url = "https://download.pytorch.org/whl/cpu"
# explicit = true
# [tool.uv.sources]
# torch = { index = "cpu" }
# ///
"""Trains the 3x photo enlarger behind fixtures/model.bin.

    uv run tools/train_model.py photos/ model.bin [minutes]

Downloads the photos in training-photos.txt to photos/ (about 160 MB), then trains
on the processor. The model here took 28 minutes. Training stops by the clock, so a
new run gives a similar model, not the same bytes. The contract accepts only
fixtures/model.bin: a new model needs its hash in contract/src/model.rs, new
fixtures and a new deployment.
"""

import io
import json
import random
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

CHANNELS, LAYERS = 32, 7
MARGIN = LAYERS + 1
LUMA = [0.299, 0.587, 0.114]
FILTERS = [Image.BOX, Image.BICUBIC, Image.LANCZOS, Image.BILINEAR, Image.HAMMING]


# ---------- Photos ----------

def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": "photo-enlarger-training/1.0"})
    for wait in (5, 20, 60, None):
        try:
            return urllib.request.urlopen(request, timeout=30).read()
        except urllib.error.HTTPError as error:
            if error.code != 429 or wait is None:
                raise
            time.sleep(wait)


def download(folder):
    """Gets each photo from Wikimedia Commons, 1280 pixels wide. Skips finished ones."""
    folder.mkdir(parents=True, exist_ok=True)
    names = (Path(__file__).parent / "training-photos.txt").read_text().splitlines()
    for start in range(0, len(names), 50):
        group = {f"File:{name}": index for index, name in enumerate(names[start : start + 50], start)}
        if all((folder / f"{index:03}.jpg").exists() for index in group.values()):
            continue
        query = {"action": "query", "format": "json", "prop": "imageinfo", "iiprop": "url", "iiurlwidth": 1280}
        query["titles"] = "|".join(group)
        reply = json.loads(fetch("https://commons.wikimedia.org/w/api.php?" + urllib.parse.urlencode(query)))
        for page in reply["query"]["pages"].values():
            path = folder / f"{group[page['title']]:03}.jpg"
            if "imageinfo" in page and not path.exists():
                path.write_bytes(fetch(page["imageinfo"][0]["thumburl"]))
                time.sleep(0.15)
    # Every eighth photo of the first 200 stays out of training, for testing.
    files = sorted(folder.glob("*.jpg"))
    held = {f"{index:03}.jpg" for index in range(0, 200, 8)}
    return [f for f in files if f.name not in held], [f for f in files if f.name in held]


def brightness(image):
    return np.rint(np.asarray(image.convert("RGB")) @ LUMA).astype("u1")


def shrink(image, method, quality=None):
    small = image.resize((image.width // 3, image.height // 3), method)
    if quality:
        file = io.BytesIO()
        small.save(file, "JPEG", quality=quality)
        small = Image.open(file)
    return small


def patches(files):
    """Pairs of 48 x 48 small patches and their 144 x 144 originals.

    Real small photos come from many programs, so the way they were shrunk varies,
    and about a third have JPEG marks.
    """
    chance = random.Random(1)
    large, small = [], []
    for file in files:
        photo = Image.open(file).convert("RGB")
        for _ in range(72):
            zoom = chance.choice([1, 1, 1, 0.75, 0.6])
            size = int(144 / zoom)
            if min(photo.size) <= size:
                continue
            for _ in range(6):  # Prefer places with some detail.
                x, y = chance.randrange(photo.width - size), chance.randrange(photo.height - size)
                crop = photo.crop((x, y, x + size, y + size))
                if np.asarray(crop.convert("L")).std() > 12:
                    break
            crop = crop.resize((144, 144), Image.LANCZOS) if zoom != 1 else crop
            quality = chance.randrange(70, 98) if chance.random() < 0.35 else None
            large.append(brightness(crop))
            small.append(brightness(shrink(crop, chance.choice(FILTERS), quality)))
    return torch.tensor(np.array(large)), torch.tensor(np.array(small))


# ---------- Model ----------

def straight(value, rounded):
    """Uses the rounded value, but learns as if it had not been rounded."""
    return value + (rounded - value).detach()


class Model(torch.nn.Module):
    def __init__(self):
        super().__init__()
        widths = [1] + [CHANNELS] * (LAYERS - 1) + [9]
        self.weights, self.biases = torch.nn.ParameterList(), torch.nn.ParameterList()
        for index, (before, after) in enumerate(zip(widths, widths[1:])):
            weight = torch.nn.init.kaiming_normal_(torch.empty(after, before, 3, 3))
            if before == after:  # Start close to passing values through.
                weight *= 0.4
                weight[range(after), range(after), 1, 1] += 0.7
            if index == LAYERS - 1:
                weight *= 0.02
            self.weights.append(torch.nn.Parameter(weight))
            self.biases.append(torch.nn.Parameter(torch.zeros(after)))
        self.direct = torch.nn.Parameter(bicubic())
        self.powers = None

    def round_from_now(self):
        """Gives each layer the finest power of two that keeps its weights in 8 bits."""
        self.powers = []
        for weight in self.weights:
            size = weight.detach().abs().flatten()
            top = size.kthvalue(int(size.numel() * 0.9995)).values
            self.powers.append(int(torch.floor(torch.log2(127 / top))))
        # The contract divides every hidden layer by the same 2^7.
        self.powers[1:-1] = [7] * (LAYERS - 2)

    def weight(self, index):
        weight = self.weights[index]
        if not self.powers:
            return weight
        unit = 2 ** self.powers[index]
        return straight(weight, (weight * unit).round().clamp(-127, 127) / unit)

    def forward(self, photo):
        values = photo
        for index in range(LAYERS):
            values = F.conv2d(values, self.weight(index), self.biases[index], padding=1)
            if index < LAYERS - 1:
                values = values.clamp(0, 255 / 64)
                values = straight(values, (values * 64).round() / 64) if self.powers else values
        direct = straight(self.direct, (self.direct * 4096).round() / 4096) if self.powers else self.direct
        return F.pixel_shuffle(values + F.conv2d(photo, direct, padding=2), 3)

    def export(self):
        """Whole numbers in the order contract/src/model.rs reads them."""
        blob = b""
        for index in range(LAYERS):
            weight, bias = self.weights[index].detach().double(), self.biases[index].detach().double()
            unit = 2 ** self.powers[index]
            weight = (weight * unit).round().clamp(-127, 127)
            # Hidden values count 64 steps per 1.0, and photos count 255.
            if index == 0:
                weight, bias, kind = weight / unit * 64 / 255 * 4096, bias * 64 * 4096, "<i2"
            elif index == LAYERS - 1:
                weight, bias, kind = weight / unit * 255 / 64 * 4096, bias * 255 * 4096, "<i2"
            else:
                bias, kind = bias * 64 * unit, "i1"
            for channel in range(len(bias)):
                blob += np.array(int(bias[channel].round()), "<i4").tobytes()
                if index == LAYERS - 1:
                    blob += (self.direct[channel, 0].detach().double() * 4096).round().numpy().astype("<i2").tobytes()
                blob += weight[channel].round().permute(1, 2, 0).numpy().astype(kind).tobytes()
        return blob


def bicubic():
    """The direct path starts as an ordinary bicubic resize."""
    def curve(t):
        t = abs(t)
        if t <= 1:
            return 1.5 * t**3 - 2.5 * t**2 + 1
        return -0.5 * t**3 + 2.5 * t**2 - 4 * t + 2 if t < 2 else 0

    middle = [-1 / 3, 0, 1 / 3]
    line = torch.tensor([[curve(i - 2 - m) for i in range(5)] for m in middle])
    return torch.einsum("ai,bj->abij", line, line).reshape(9, 1, 5, 5)


# ---------- Training ----------

def enlarge(model, small):
    with torch.no_grad():
        result = model(torch.tensor(small)[None, None].float() / 255)
    return (result[0, 0] * 255).round().clamp(0, 255).numpy()


def closeness(a, b):
    """Peak signal-to-noise ratio in dB, without the borders. Higher is closer."""
    error = a[9:-9, 9:-9].astype(float) - b[9:-9, 9:-9]
    return 10 * np.log10(255**2 / (error**2).mean())


def test(model, files):
    for name, method, quality in [("area", Image.BOX, None), ("bicubic", Image.BICUBIC, None), ("jpeg", Image.LANCZOS, 85)]:
        scores = []
        for file in files:
            photo = Image.open(file).convert("RGB")
            photo = photo.crop((0, 0, photo.width // 3 * 3, photo.height // 3 * 3)).crop((200, 150, 920, 690))
            small, real = brightness(shrink(photo, method, quality)), brightness(photo)
            plain = Image.fromarray(small).resize(photo.size, Image.LANCZOS)
            scores.append((closeness(np.asarray(plain), real), closeness(enlarge(model, small), real)))
        plain, ours = np.mean(scores, axis=0)
        print(f"shrunk by {name}: Lanczos resize {plain:.2f} dB, this model {ours:.2f} dB")


def train(large, small, minutes):
    torch.manual_seed(1)
    torch.set_num_threads(8)
    model = Model()
    optimizer = torch.optim.Adam(model.parameters(), betas=(0.9, 0.99))
    edge = 3 * MARGIN
    start, step = time.time(), 0
    while (done := (time.time() - start) / 60 / minutes) < 1:
        if done > 0.7 and not model.powers:
            model.round_from_now()
        for group in optimizer.param_groups:
            group["lr"] = 2e-3 * min(1, step / 300) * (0.5 + 0.5 * np.cos(np.pi * done)) + 1e-6
        pick = torch.randint(len(large), (24,))
        x, y = small[pick][:, None].float() / 255, large[pick][:, None].float() / 255
        for turn in (lambda t: t.flip(3), lambda t: t.flip(2), lambda t: t.transpose(2, 3)):
            if torch.rand(1) < 0.5:
                x, y = turn(x), turn(y)
        # The model only has full surroundings away from the borders.
        made, real = (t[:, :, edge:-edge, edge:-edge] for t in (model(x), y))
        waves = torch.fft.rfft2(made, norm="ortho") - torch.fft.rfft2(real, norm="ortho")
        loss = (made - real).abs().mean() + 0.02 * waves.abs().mean()
        optimizer.zero_grad()
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 0.5)
        optimizer.step()
        if step % 1000 == 0:
            print(f"{done:4.0%} step {step} loss {loss.item():.4f}", flush=True)
        step += 1
    return model


if __name__ == "__main__":
    training, testing = download(Path(sys.argv[1]))
    result = train(*patches(training), float(sys.argv[3]) if len(sys.argv) > 3 else 28)
    test(result, testing)
    Path(sys.argv[2]).write_bytes(result.export())
