import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Image, OUT, REACH } from "../web/src/image.js";
import { pixel } from "../web/src/model.js";
import { join, locate, split, tint } from "../web/src/photo.js";
import { provider } from "../web/src/provider.js";
import { model } from "./fixtures.mjs";

const run = await provider(readFileSync(new URL("../web/src/provider.wasm", import.meta.url)), model);

// A repeatable color photo with fine detail everywhere, including at tile borders.
function picture(width, height) {
  const rgba = new Uint8ClampedArray(4 * width * height);
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4)
      rgba.set([(x * 7 + y * 3) % 256, (x * y) % 251, 128 + 120 * Math.sin(x / 5 + y / 9), 255], i);
  return rgba;
}

function enlarge(photo) {
  return photo.tiles.map((tile) => new Image(run(tile.pixels), OUT));
}

test("tiles join without seams", () => {
  const [width, height] = [300, 230];
  const rgba = picture(width, height);
  const whole = join(split(rgba, width, height), enlarge(split(rgba, width, height)));
  // Cut off 50 columns. The tile borders move, and the rest of the photo must not change.
  const cut = 50;
  const part = new Uint8ClampedArray(4 * (width - cut) * height);
  for (let y = 0; y < height; y++)
    part.set(rgba.subarray(4 * (y * width + cut), 4 * (y + 1) * width), 4 * y * (width - cut));
  const photo = split(part, width - cut, height);
  const moved = join(photo, enlarge(photo));
  for (let y = 0; y < 3 * height; y++)
    for (let x = 3 * REACH; x < photo.width; x++)
      assert.equal(moved[y * photo.width + x], whole[y * 3 * width + x + 3 * cut], `${x},${y}`);
});

test("every checked pixel points at the tile that made it", () => {
  for (const [width, height] of [[1, 1], [3, 260], [210, 210], [211, 421], [500, 300]]) {
    const photo = split(picture(width, height), width, height);
    assert.equal(photo.tiles.length, Math.ceil(width / 210) * Math.ceil(height / 210));
    const outputs = enlarge(photo);
    const joined = join(photo, outputs);
    for (let i = 0; i < 40; i++) {
      const [x, y] = [(i * 997) % photo.width, (i * 577) % photo.height];
      const at = locate(photo, x, y);
      assert.equal(outputs[at.index].at(at.x, at.y), joined[y * photo.width + x]);
      assert.equal(pixel(model, photo.tiles[at.index], at.x, at.y), joined[y * photo.width + x]);
    }
  }
});

test("color keeps the enlarged brightness", () => {
  const rgba = Uint8ClampedArray.of(100, 120, 140, 255);
  tint(rgba, [130]);
  assert.ok(Math.abs(0.299 * rgba[0] + 0.587 * rgba[1] + 0.114 * rgba[2] - 130) < 1);
  assert.equal(rgba[2] - rgba[0], 40);
});
