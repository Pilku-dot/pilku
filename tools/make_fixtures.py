# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy==2.3.5", "onnx==1.19.0", "scikit-image==0.25.2"]
# ///
"""Rebuilds fixtures/ from the public AI model and a public-domain photo.

    uv run tools/make_fixtures.py

model.bin   the AI's weights as whole numbers, so every computer gets the same answer
input.bin   the small photo, 224 x 224 brightness values
honest.bin  what the AI makes of it, 672 x 672
fake.bin    a plain bilinear resize, the demo's cheat
"""

import hashlib
import urllib.request
from pathlib import Path

import numpy as np
import onnx
from skimage import data

URL = "https://media.githubusercontent.com/media/onnx/models/main/validated/vision/super_resolution/sub_pixel_cnn_2016/model/super-resolution-10.onnx"
SOURCE_HASH = "85f36ff88cc504a24af5e0602148bc56a8aa09a58eca8c0da2756f3e8186035e"
MODEL_HASH = "ee93290176ac51f0e8246991cf780d2d34c717852479e2c914f0e7fe97378292"
OUT = Path(__file__).parent.parent / "fixtures"

source = urllib.request.urlopen(URL).read()
assert hashlib.sha256(source).hexdigest() == SOURCE_HASH, "The published model changed"
params = {
    p.name: onnx.numpy_helper.to_array(p).astype(float)
    for p in onnx.load_from_string(source).graph.initializer
}

# Weights become multiples of 1/16384. Each layer ends with a shift back to its output scale.
layers, blob = [], b""
for i, (scale_in, scale_out) in enumerate([(255, 2040), (2040, 2040), (2040, 2040), (2040, 255)], 1):
    weights = params[f"conv{i}.weight"].transpose(0, 2, 3, 1)
    count, kernel = weights.shape[:2]
    weights = np.rint(weights.reshape(count, -1) * 2**14).astype("<i2")
    bias = np.rint(params[f"conv{i}.bias"] * scale_in * 2**14).astype("<i4")
    shift = 14 + int(np.log2(scale_in / scale_out))
    layers.append((kernel, weights, bias, shift))
    blob += bias.tobytes() + weights.tobytes()
assert hashlib.sha256(blob).hexdigest() == MODEL_HASH


def upscale(image):
    """Runs the whole model. The sums stay below 2^53, so float64 holds them exactly."""
    values = image[..., None].astype(float)
    for kernel, weights, bias, shift in layers:
        pad = kernel // 2
        padded = np.pad(values, ((pad, pad), (pad, pad), (0, 0)))
        patches = np.lib.stride_tricks.sliding_window_view(padded, (kernel, kernel), axis=(0, 1))
        patches = patches.transpose(0, 1, 3, 4, 2).reshape(224 * 224, -1)
        sums = patches @ weights.T.astype(float) + bias
        values = np.clip(np.floor((sums + 2 ** (shift - 1)) / 2**shift), 0, 16383)
        values = values.reshape(224, 224, -1)
    pixels = values.reshape(224, 224, 3, 3).transpose(0, 2, 1, 3).reshape(672, 672)
    return np.minimum(pixels, 255).astype("u1")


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

OUT.mkdir(exist_ok=True)
(OUT / "model.bin").write_bytes(blob)
for name, image in {"input": small, "honest": upscale(small), "fake": resize(small)}.items():
    (OUT / f"{name}.bin").write_bytes(image.tobytes())
print("Wrote", OUT)
