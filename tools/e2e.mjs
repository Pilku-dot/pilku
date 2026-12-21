// Runs the whole story on Stellar's test network with temporary accounts and test money.
import assert from "node:assert/strict";
import { XLM, createAccount, txUrl } from "../web/src/chain.js";
import { fake, honest, input, model } from "./fixtures.mjs";

import { readFileSync } from "node:fs";
import { catalog, Image, OUT } from "../web/src/image.js";
import { provider as loadModel } from "../web/src/provider.js";
const REVIEW = 60;
const started = Date.now();
const log = (text, sent) => {
  const r = sent?.response;
  console.log(`${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s  ${text}`);
  if (sent) {
    console.log(`       ${txUrl(sent.hash)}  ${r.status}`);
    console.log(
      `       ${r.envelopeXdr.toXDR().length} bytes, ${r.envelopeXdr.value.tx.ext.value.resources.instructions} instructions declared, ${Number(r.resultXdr.feeCharged) / Number(XLM)} XLM`,
    );
  }
};

const [buyer, provider] = await Promise.all([createAccount(), createAccount()]);
log(`buyer ${buyer.address}\n       provider ${provider.address}`);
const terms = {
  provider: provider.address,
  fee: 10n * XLM,
  bond: 20n * XLM,
  input,
  deliverSecs: 600,
  reviewSecs: REVIEW,
  answerSecs: 60,
};

// Twenty different photos, one changed pixel in the final photo.
const inputs = catalog(readFileSync(new URL("../fixtures/catalog.bin", import.meta.url)), input);
assert.equal(inputs.length, 20);
const run = await loadModel(readFileSync(new URL("../web/src/provider.wasm", import.meta.url)), model);
const outputs = inputs.slice(0, -1).map((photo) => new Image(run(photo.pixels), OUT));
const altered = honest.pixels.slice();
altered[243 * OUT + 353] = 166;
outputs.push(new Image(altered, OUT));
const batch = await buyer.open({ ...terms, input: inputs });
log(`batch job ${batch.value} opened`, batch);
log("20 outputs committed", await provider.deliver(batch.value, outputs));
const loss = await buyer.dispute(batch.value, input, outputs[19], 353, 243, 19);
log("one changed pixel in photo 20 refunded the batch", loss);
assert.equal((await buyer.job(batch.value)).state, "Refunded");
assert.deepEqual({ ...loss.value }, { expected: 209, delivered: 166 });

// 1. A provider that swaps the model loses the fee and the bond.
let sent = await buyer.open(terms);
const resized = sent.value;
log(`job ${resized} opened`, sent);
log("basic resize delivered, deposit locked", await provider.deliver(resized, fake));
log("buyer requested row 243", await buyer.demand(resized, 243));
await assert.rejects(buyer.settle(resized), /still missing/);
await assert.rejects(provider.show(resized, fake, 244), /does not belong/);
const answer = await provider.show(resized, fake, 243);
log("provider revealed row 243", answer);
assert.deepEqual(new Uint8Array(answer.shown.row), fake.record(243));
assert.equal((await buyer.job(resized)).answer_by, 0n);
const before = [await buyer.balance(), await provider.balance()];
await assert.rejects(buyer.settle(resized), /too early/);
sent = await buyer.dispute(resized, input, { record: () => answer.shown.row }, 353, 243);
assert.deepEqual({ ...sent.value }, { expected: 209, delivered: 166 });
log("pixel (353, 243): model says 209, provider delivered 166", sent);
assert.equal((await buyer.job(resized)).state, "Refunded");
const gained = (await buyer.balance()) - before[0];
assert.ok(gained > 29 && gained < 30, `buyer gained ${gained}`);
assert.equal(await provider.balance(), before[1]);
log(`buyer got ${gained.toFixed(4)} XLM back (30 minus network fees)`);

// 2. Withholding the requested row costs the provider its deposit.
sent = await buyer.open({ ...terms, answerSecs: 30 });
const silent = sent.value;
log(`job ${silent} opened`, sent);
log("provider committed but withheld the image", await provider.deliver(silent, honest));
const request = await buyer.demand(silent, 243);
log("buyer requested missing row", request);
const pending = await buyer.job(silent);
assert.equal(pending.answer_secs, 30n);
assert.equal(pending.answer_by, BigInt(request.response.createdAt) + pending.answer_secs);

// 3. An honest provider cannot be punished and gets paid.
const payoutReview = 30;
sent = await buyer.open({ ...terms, reviewSecs: payoutReview });
const fair = sent.value;
log(`job ${fair} opened`, sent);
log("honest image delivered, bond locked", await provider.deliver(fair, honest));
await assert.rejects(buyer.dispute(fair, input, honest, 353, 243), /matches the agreed model/);
await assert.rejects(buyer.dispute(fair, input, fake, 353, 243), /does not belong to this job/);
log("false dispute refused");
await new Promise((resolve) => setTimeout(resolve, (payoutReview + 8) * 1000));
const held = await provider.balance();
log("review window over, provider paid", await buyer.settle(fair));
assert.equal((await provider.balance()) - held, 30);
assert.equal((await buyer.job(fair)).state, "Paid");
const prior = await buyer.balance();
log("missed response deadline, buyer refunded", await provider.default(silent));
assert.equal((await buyer.job(silent)).state, "Refunded");
assert.equal((await buyer.balance()) - prior, 30);
log("all checks passed");
