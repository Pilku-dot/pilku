# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy==2.3.5", "scikit-image==0.25.2"]
# ///
"""Rebuilds the test images in fixtures/ from model.bin and a public-domain photo.

    uv run tools/make_fixtures.py

input.bin   the small photo, 224 x 224 brightness values
honest.bin  what the AI in model.bin makes of it, 672 x 672
fake.bin    the example's basic bilinear resize

This is written separately from the contract, the page and the training script,
so the tests compare independent versions of the same model.
"""

from pathlib import Path

import numpy as np
from skimage import data

OUT = Path(__file__).parent.parent / "fixtures"
CHANNELS, LAYERS, REACH = 32, 7, 7
blob = (OUT / "model.bin").read_bytes()
place = 0


def read(count, kind):
    global place
    values = np.frombuffer(blob, kind, count, place)
    place += values.nbytes
    return values.astype(np.int64)


# Each output of a layer has a bias and its weights. The last layer also reads the photo directly.
layers = []
for index in range(LAYERS):
    first, last = index == 0, index == LAYERS - 1
    records = [
        (read(1, "<i4")[0], read(25, "<i2") if last else None, read(9 * (1 if first else CHANNELS), "<i2" if first or last else "i1"))
        for _ in range(9 if last else CHANNELS)
    ]
    biases, direct, weights = zip(*records)
    layers.append((np.array(biases), np.array(direct) if last else None, np.array(weights), 12 if first or last else 7))
assert place == len(blob)


def windows(values, size):
    """Every size x size neighborhood, flattened row by row."""
    found = np.lib.stride_tricks.sliding_window_view(values, (size, size), axis=(0, 1))
    return found.transpose(0, 1, 3, 4, 2).reshape(found.shape[0], found.shape[1], -1)


def upscale(image):
    # Outside the photo, repeat the nearest edge pixel.
    photo = np.pad(image.astype(np.int64), REACH, mode="edge")[..., None]
    values = photo
    for biases, direct, weights, shift in layers:
        sums = windows(values, 3) @ weights.T + biases
        if direct is not None:
            inner = photo[REACH - 2 : 2 - REACH, REACH - 2 : 2 - REACH]
            sums += windows(inner, 5) @ direct.T
        values = np.clip((sums + 2 ** (shift - 1)) >> shift, 0, 255)
    side = len(image)
    return values.reshape(side, side, 3, 3).transpose(0, 2, 1, 3).reshape(3 * side, 3 * side).astype("u1")


def resize(image):
    centers = np.arange(224) * 3 + 1
    stretch = lambda rows: np.array([np.interp(np.arange(672), centers, row) for row in rows])
    return np.rint(stretch(stretch(image).T).T).astype("u1")


# The photo is shrunk to a third and mirrored at the edges to fill the model's square.
photo = np.rint(data.coffee().astype(float) @ [0.299, 0.587, 0.114])
height, width = photo.shape[0] // 3, photo.shape[1] // 3
small = photo[: 3 * height, : 3 * width].reshape(height, 3, width, 3).mean(axis=(1, 3))
small = np.rint(small).astype("u1")
small = np.pad(small, ((0, 224 - height), (0, 224 - width)), mode="reflect")

for name, image in {"input": small, "honest": upscale(small), "fake": resize(small)}.items():
    (OUT / f"{name}.bin").write_bytes(image.tobytes())
print("Wrote", OUT)
