// Runs the whole story on Stellar's test network with temporary accounts and test money.
import assert from "node:assert/strict";
import { XLM, createAccount, txUrl } from "../web/src/chain.js";
import { fake, honest, input } from "./fixtures.mjs";

const REVIEW = 60;
const started = Date.now();
const log = (text, sent) => {
  const r = sent?.response;
  console.log(`${((Date.now() - started) / 1000).toFixed(0).padStart(4)}s  ${text}`);
  if (sent) {
    console.log(`       ${txUrl(sent.hash)}  ${r.status}`);
    console.log(`       ${r.envelopeXdr.toXDR().length} bytes, ${r.envelopeXdr.value.tx.ext.value.resources.instructions} instructions declared, ${Number(r.resultXdr.feeCharged)/Number(XLM)} XLM`);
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
};

// 1. A provider that swaps the model loses the fee and the bond.
let sent = await buyer.open(terms);
const cheated = sent.value;
log(`job ${cheated} opened`, sent);
log("fake delivered, bond locked", await provider.deliver(cheated, fake));
log("buyer requested row 243", await buyer.demand(cheated, 243));
await assert.rejects(buyer.settle(cheated), /still missing/);
await assert.rejects(provider.show(cheated, fake, 244), /does not belong/);
const answer = await provider.show(cheated, fake, 243);
log("provider revealed row 243", answer);
assert.deepEqual(new Uint8Array(answer.shown.row), fake.record(243));
assert.equal((await buyer.job(cheated)).answer_by, 0n);
const before = [await buyer.balance(), await provider.balance()];
await assert.rejects(buyer.settle(cheated), /too early/);
sent = await buyer.dispute(cheated, input, { record: () => answer.shown.row }, 353, 243);
assert.deepEqual({ ...sent.value }, { expected: 255, delivered: 166 });
log("pixel (353, 243): model says 255, provider delivered 166", sent);
assert.equal((await buyer.job(cheated)).state, "Refunded");
const gained = (await buyer.balance()) - before[0];
assert.ok(gained > 29 && gained < 30, `buyer gained ${gained}`);
assert.equal(await provider.balance(), before[1]);
log(`buyer got ${gained.toFixed(4)} XLM back (30 minus network fees)`);

// 2. Withholding the requested row costs the provider its deposit.
sent = await buyer.open(terms);
const silent = sent.value;
log(`job ${silent} opened`, sent);
log("provider committed but withheld the image", await provider.deliver(silent, honest));
log("buyer requested missing row", await buyer.demand(silent, 243));

// 3. An honest provider cannot be punished and gets paid.
sent = await buyer.open(terms);
const fair = sent.value;
log(`job ${fair} opened`, sent);
log("honest image delivered, bond locked", await provider.deliver(fair, honest));
await assert.rejects(buyer.dispute(fair, input, honest, 353, 243), /matches the agreed model/);
await assert.rejects(buyer.dispute(fair, input, fake, 353, 243), /does not belong to this job/);
log("false dispute refused");
await new Promise((resolve) => setTimeout(resolve, (REVIEW + 8) * 1000));
const held = await provider.balance();
log("review window over, provider paid", await buyer.settle(fair));
assert.equal((await provider.balance()) - held, 30);
assert.equal((await buyer.job(fair)).state, "Paid");
const prior = await buyer.balance();
log("missed response deadline, buyer refunded", await provider.default(silent));
assert.equal((await buyer.job(silent)).state, "Refunded");
assert.equal((await buyer.balance()) - prior, 30);
log("all checks passed");
