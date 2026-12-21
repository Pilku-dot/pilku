// Run node tools/measure.mjs after npm ci in web. No network calls.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { input, model } from "./fixtures.mjs";
import { catalog, Image, OUT } from "../web/src/image.js";
import { pixel } from "../web/src/model.js";
import { provider } from "../web/src/provider.js";

const read = (name) => readFileSync(new URL("../" + name, import.meta.url));
const images = catalog(read("fixtures/catalog.bin"), input);
assert.equal(images.length, 20);
const run = await provider(read("web/src/provider.wasm"), model);

function enlarge() {
  const start = performance.now();
  const photos = images.map((image) => run(image.pixels));
  return { photos, ms: performance.now() - start };
}

function check(photos, round) {
  // Five distinct positions spread across the order, including later batches.
  const samples = Array.from({ length: 5 }, (_, i) => {
    const index = (round * 17 + i * 23) % photos.length;
    const source = images[index % images.length];
    const x = (round * 133 + i * 47 + 41) % (source === input ? 600 : OUT);
    const y = (round * 89 + i * 59 + 127) % (source === input ? 399 : OUT);
    return { source, pixels: photos[index], x, y };
  });
  const start = performance.now();
  const delivered = samples.map(({ pixels }) => new Image(pixels, OUT));
  const middle = performance.now();
  const values = samples.map(({ source, x, y }) => pixel(model, source, x, y));
  const end = performance.now();
  samples.forEach(({ x, y }, i) => assert.equal(delivered[i].at(x, y), values[i]));
  return { fingerprints: middle - start, pixels: end - middle, total: end - start };
}

function report(photos, redo) {
  const rounds = Array.from({ length: 5 }, (_, i) => check(photos, i));
  // Show the two parts of the median total so they refer to the same round.
  const { fingerprints, pixels, total } = rounds.sort((a, b) => a.total - b.total)[2];
  console.log(
    [
      photos.length,
      redo.toFixed(0),
      fingerprints.toFixed(2),
      pixels.toFixed(2),
      total.toFixed(2),
      Math.round(redo / total) + "×",
    ].join(" | "),
  );
}

check(enlarge().photos, 0); // Discard one warm-up.
const batches = Array.from({ length: 5 }, enlarge);
const times = batches.map(({ ms }) => ms).sort((a, b) => a - b);
console.log(process.version, process.platform, process.arch);
console.log("Photos | Redo ms | Fingerprints ms | Pixels ms | Check ms | Redo/check");
report(batches[0].photos, times[2]);
report(
  batches.flatMap(({ photos }) => photos),
  times.reduce((a, b) => a + b, 0),
);
