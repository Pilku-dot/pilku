import { IN, OUT } from "./image.js";
import { MODEL_BYTES } from "./model.js";

export async function provider(wasm, model) {
  const { instance } = await WebAssembly.instantiate(wasm);
  const { memory, MODEL, INPUT, OUTPUT, run } = instance.exports;
  if (model.length !== MODEL_BYTES) throw new Error("The model did not load.");
  const view = (ptr, size) => new Uint8Array(memory.buffer, ptr.value, size);
  view(MODEL, model.length).set(model);
  return (pixels) => {
    if (pixels.length !== IN * IN) throw new Error("Wrong input size");
    view(INPUT, IN * IN).set(pixels);
    run();
    return view(OUTPUT, OUT * OUT).slice();
  };
}

// The shortcut uses ordinary bilinear interpolation at pixel centers.
export function resize(input) {
  const pixels = new Uint8Array(OUT * OUT);
  const clamp = (v) => Math.min(IN - 1, Math.max(0, v));
  for (let y = 0; y < OUT; y++) {
    const py = (y - 1) / 3,
      top = Math.floor(py),
      v = py - top;
    for (let x = 0; x < OUT; x++) {
      const px = (x - 1) / 3,
        left = Math.floor(px),
        u = px - left;
      const a = clamp(left),
        b = clamp(left + 1),
        c = clamp(top),
        d = clamp(top + 1);
      pixels[y * OUT + x] = Math.round(
        (1 - v) * ((1 - u) * input.at(a, c) + u * input.at(b, c)) +
          v * ((1 - u) * input.at(a, d) + u * input.at(b, d)),
      );
    }
  }
  return pixels;
}
