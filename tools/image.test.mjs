import { Party } from "../web/src/chain.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { pixel } from "../web/src/model.js";
import { OUT } from "../web/src/image.js";
import { fake, honest, input, model } from "./fixtures.mjs";

test("the browser model matches the reference image, corners included", () => {
  const spots = [
    [0, 0],
    [671, 0],
    [0, 671],
    [671, 671],
    [353, 243],
  ];
  for (let i = 0; i < 400; i++) spots.push([(i * 211) % OUT, (i * 397) % OUT]);
  for (const [x, y] of spots) assert.equal(pixel(model, input, x, y), honest.at(x, y), `${x},${y}`);
});

test("the fake differs at the demo pixel", () => {
  assert.equal(pixel(model, input, 353, 243), 209);
  assert.equal(fake.at(353, 243), 166);
});

import { readFileSync } from "node:fs";
import { provider, resize } from "../web/src/provider.js";
import { catalog, clearest, luminance, roots } from "../web/src/image.js";

test("full live delivery matches all reference pixels, including the shortcut", async () => {
  const run = await provider(readFileSync(new URL("../web/src/provider.wasm", import.meta.url)), model);
  assert.deepEqual(run(input.pixels), honest.pixels);
  assert.deepEqual(resize(input), fake.pixels);
  assert.equal(clearest(honest, honest, 600, 399), null);
  const [x, y] = clearest(fake, honest, 600, 399);
  assert.ok(Math.abs(fake.at(x, y) - honest.at(x, y)) >= 89);
});

test("catalog binds twenty distinct inputs in order", () => {
  const photos = catalog(readFileSync(new URL("../fixtures/catalog.bin", import.meta.url)), input);
  assert.equal(new Set(photos.map((p) => String(p.root))).size, 20);
  assert.deepEqual(roots(photos).slice(19 * 32), input.root);
  assert.deepEqual(roots(input), roots([input]));
});

test("a one-row upload reflects its edges", () => {
  const small = luminance([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255], 3, 1);
  assert.deepEqual(Array.from(small.row(223).slice(0, 6)), [76, 150, 29, 150, 76, 150]);
});

test("a competing open can be rebuilt only after a confirmed failure", async () => {
  const hashes = [];
  const outcomes = ["FAILED", "SUCCESS", "NOT_FOUND"];
  const party = new Party(
    { publicKey: () => "shop" },
    {
      async open(terms) {
        assert.equal(terms.answer_secs, 37n);
        const status = outcomes.shift();
        return {
          sign: async () => {},
          signed: { hash: () => [outcomes.length] },
          send: async () => ({
            sendTransactionResponse: { hash: hashes.at(-1) },
            getTransactionResponse: { status },
            get result() {
              assert.equal(status, "SUCCESS");
              return 42;
            },
          }),
        };
      },
    },
  );
  const open = () =>
    party.open({ input, deliverSecs: 90, reviewSecs: 60, answerSecs: 37 }, (hash) => hashes.push(hash));
  assert.equal((await open()).value, 42);
  assert.deepEqual(hashes, ["02", "01"]);
  await assert.rejects(open(), /Check transaction/);
  assert.deepEqual(hashes, ["02", "01", "00"]);
});
