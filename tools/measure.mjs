// Run from the Pixel Court source folder after npm ci in web.
// All work stays local. Measure model execution only, excluding transfer,
// decoding, hashing, initialization, drawing and network calls.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { input, model } from "./fixtures.mjs";
import { catalog, OUT } from "../web/src/image.js";
import { pixel } from "../web/src/model.js";
import { provider } from "../web/src/provider.js";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url));
const images = catalog(read("fixtures/catalog.bin"), input);
assert.equal(images.length, 20);
const run = await provider(read("web/src/provider.wasm"), model);
const full = [],
  checks = [];
// One warm-up round. Rotate through distinct photos at reproducible coordinates.
for (let round = 0; round <= 5; round++) {
  const samples = Array.from({ length: 5 }, (_, i) => {
    const index = (round + 3 * i) % images.length;
    const w = index === 19 ? 600 : OUT;
    const h = index === 19 ? 399 : OUT;
    return [index, (round * 133 + i * 47 + 41) % w, (round * 89 + i * 59 + 127) % h];
  });
  const start = performance.now();
  const photos = images.map((image) => run(image.pixels));
  const middle = performance.now();
  const values = samples.map(([index, x, y]) => pixel(model, images[index], x, y));
  const end = performance.now();
  samples.forEach(([index, x, y], i) => assert.equal(photos[index][y * OUT + x], values[i]));
  if (round) {
    full.push(middle - start);
    checks.push(end - middle);
  }
}
function report(label, times) {
  console.log(
    label,
    "ms",
    times.map((t) => t.toFixed(2)).join(", "),
    "median",
    [...times].sort((a, b) => a - b)[2].toFixed(2),
  );
}
console.log(process.version, process.platform, process.arch);
report("20 full enlargements", full);
report("5 single-pixel calculations", checks);
