import assert from "node:assert/strict";
import { test } from "node:test";
import { pixel } from "../web/src/model.js";
import { OUT } from "../web/src/image.js";
import { fake, honest, input, model } from "./fixtures.mjs";

test("the browser model matches the reference image, corners included", () => {
  const spots = [[0, 0], [671, 0], [0, 671], [671, 671], [353, 243]];
  for (let i = 0; i < 400; i++) spots.push([(i * 211) % OUT, (i * 397) % OUT]);
  for (const [x, y] of spots) assert.equal(pixel(model, input, x, y), honest.at(x, y), `${x},${y}`);
});

test("the fake differs at the demo pixel", () => {
  assert.equal(pixel(model, input, 353, 243), 255);
  assert.equal(fake.at(353, 243), 166);
});
