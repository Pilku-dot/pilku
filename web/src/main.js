import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import modelUrl from "../../fixtures/model.bin?url";
import inputUrl from "../../fixtures/input.bin?url";
import catalogUrl from "../../fixtures/catalog.bin?url";
import { wall } from "./wall.js";
import { resize } from "./provider.js";
import { XLM, CONTRACT, contractUrl, createAccount, ledgerTime, opening, txUrl } from "./chain.js";
import { IN, Image, OUT, catalog, personalPhoto, clearest, roots } from "./image.js";
import { pixel } from "./model.js";

// The photo fills the top-left part of the square the model works on.
let WIDTH, HEIGHT;
const FEE = 10;
const BOND = 20;
const CHECKS = 5;
// A real job would allow hours. The honest demo is short so you can see the payout.
const REVIEW_SECS = { honest: 45, fake: 900, missing: 900 };
const MISSING_ROW = 243;

const $ = (id) => document.getElementById(id);
const photo = $("photo").getContext("2d");
$("contract").href = contractUrl;

let model, input, samples, buyer, provider, startBalances;
let photos, strip, selected, worker;
let locked = false;
const session = "pixel-court-" + CONTRACT;
function remember(state) {
  if (state) sessionStorage.setItem(session, JSON.stringify(state));
  else sessionStorage.removeItem(session);
}
// Save the signed hash before submission so a reload can recover the receipt.
const saveHash = (key) => (hash) => remember({ ...JSON.parse(sessionStorage.getItem(session)), [key]: hash });

async function accounts() {
  if (!buyer)
    [buyer, provider] = await Promise.all(["shop", "provider"].map((role) => createAccount(session + role)));
}
const references = new Map();

async function enlarge(original) {
  if (references.has(original)) return references.get(original).image;
  worker ??= new Worker(new URL("./enlarge.worker.js", import.meta.url), { type: "module" });
  const { pixels, ms } = await new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data));
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      reject(new Error("Your browser couldn’t start the enlargement. Reload the page to try again."));
    };
    worker.postMessage({ model, pixels: original.pixels });
  });
  const image = new Image(pixels, OUT);
  references.set(original, { image, ms });
  return image;
}
let round = null; // The job being judged: { id, kind, image, until, checked }

// ---------- Small helpers ----------

async function bytes(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Couldn’t load the photo. Reload the page.");
  return new Uint8Array(await response.arrayBuffer());
}

function element(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function button(label, className, onclick) {
  return element("button", { type: "button", className, onclick }, label);
}

function show(...nodes) {
  $("step").replaceChildren(...nodes);
}

function text(content, className = "") {
  return element("p", { className }, content);
}

function busy(message, step) {
  // Progress replaces the controls. Keep the live region available to screen readers.
  $("step").inert = false;
  const status = text(message, "busy");
  if (!step) return show(status);
  show(
    element("strong", {}, `Step ${step} of 4`),
    status,
    text("Stellar transactions can take several seconds to confirm.", "soft"),
  );
}

/** Runs one step. If it fails, says why and offers the same step again. */
async function attempt(step) {
  if (locked) return;
  locked = true;
  $("step").inert = true;
  try {
    await step();
  } catch (error) {
    console.warn(error);
    show(
      element("h2", {}, "Unable to complete this step"),
      text(
        error.message?.includes("fetch")
          ? "Can’t reach the test network. Check your connection and try again."
          : error.message?.slice(0, 220) || "The test network didn’t answer.",
      ),
      element(
        "div",
        { className: "row" },
        button("Try again", "main", () => attempt(sessionStorage.getItem(session) ? resume : step)),
        ...(!sessionStorage.getItem(session) && samples
          ? [button("Back to sample photos", "link", chooseProvider)]
          : []),
      ),
    );
  } finally {
    locked = false;
    $("step").inert = false;
  }
}

// ---------- Drawing ----------

function drawPhoto(image, scale = 1) {
  const data = photo.createImageData(WIDTH, HEIGHT);
  for (let y = 0, i = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++, i += 4) {
      data.data.fill(image.at(Math.floor(x / scale), Math.floor(y / scale)), i, i + 3);
      data.data[i + 3] = 255;
    }
  photo.putImageData(data, 0, 0);
}

function drawMistakes() {
  const expected = references.get(input).image;
  const data = photo.createImageData(WIDTH, HEIGHT);
  let wrong = 0;
  for (let y = 0, i = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++, i += 4) {
      const difference = Math.abs(round.image.at(x, y) - expected.at(x, y));
      if (difference) wrong++;
      const heat = difference ? 70 + Math.min(185, difference * 9) : 0;
      data.data.set([heat, heat * 0.27, heat * 0.16, 255], i);
    }
  photo.putImageData(data, 0, 0);
  $("marks").classList.add("on-map");
  return wrong / (WIDTH * HEIGHT);
}

function mark(x, y, wrong) {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  // Wrong pixels get a loose hand-drawn loop, like wax pencil on a contact sheet.
  path.setAttribute(
    "d",
    wrong
      ? `M${x - 13} ${y + 3} C${x - 15} ${y - 13} ${x + 13} ${y - 17} ${x + 14} ${y - 1} C${x + 15} ${y + 14} ${x - 12} ${y + 16} ${x - 14} ${y - 4}`
      : `M${x - 5} ${y} L${x + 5} ${y} M${x} ${y - 5} L${x} ${y + 5}`,
  );
  path.setAttribute("class", `mark ${wrong ? "bad" : "ok"}`);
  $("marks").append(path);
}

function closeUp(x, y, value) {
  const canvas = element("canvas", { width: 231, height: 231 });
  const context = canvas.getContext("2d");
  for (let v = 0; v < 11; v++)
    for (let u = 0; u < 11; u++) {
      const [px, py] = [x + u - 5, y + v - 5];
      const level = px >= 0 && py >= 0 && px < OUT && py < OUT ? value(px, py) : 0;
      context.fillStyle = `rgb(${level} ${level} ${level})`;
      context.fillRect(u * 21, v * 21, 21, 21);
    }
  context.strokeStyle = "#ff4a2e";
  context.lineWidth = 3;
  context.strokeRect(5 * 21 - 1, 5 * 21 - 1, 23, 23);
  return canvas;
}

function showLoupe(check, ...words) {
  const { x, y, expected, delivered } = check;
  const side = (title, value, level) =>
    element(
      "figure",
      {},
      closeUp(x, y, value),
      element("figcaption", {}, element("b", {}, String(level)), title),
    );
  $("loupe").replaceChildren(
    side("delivered", (px, py) => round.image.at(px, py), delivered),
    side("expected", (px, py) => pixel(model, input, px, py), expected),
    element("div", { className: "words" }, ...words),
  );
  $("loupe").hidden = false;
}

// ---------- Money and record ----------

async function showMoney(held) {
  const [shop, seller] = await Promise.all([buyer.balance(), provider.balance()]);
  startBalances ??= [shop, seller];
  const write = (id, now, start) => {
    const change = now - start;
    const sign = change > 0.5 ? "+" : "";
    const note = Math.abs(change) < 0.5 ? "" : `${sign}${change.toFixed(1)} XLM`.replace("-", "−");
    $(id).replaceChildren(Math.round(now).toLocaleString("en"), element("small", {}, note));
  };
  write("money-buyer", shop, startBalances[0]);
  write("money-provider", seller, startBalances[1]);
  $("money-held").replaceChildren(String(held), element("small", {}, held ? "XLM locked" : ""));
}

function record(message, hash) {
  $("record").hidden = false;
  const link = element("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, "View transaction");
  $("log").append(element("li", {}, message, link));
}

// ---------- The story ----------

function select(index) {
  selected = index;
  strip.select(index);
  ({ input, width: WIDTH, height: HEIGHT } = photos[index]);
  $("photo").width = WIDTH;
  $("photo").height = HEIGHT;
  $("marks").setAttribute("viewBox", `0 0 ${WIDTH} ${HEIGHT}`);
  $("marks").classList.remove("on-map");
  $("marks").replaceChildren();
  const label = photos.length > 1 ? `Photo ${index + 1} of ${photos.length} · ` : "";
  if (round?.outputs) {
    round.image = round.outputs[index];
    drawPhoto(round.image);
    for (const c of round.checked) if (c.index === index) mark(c.x, c.y, c.expected !== c.delivered);
    $("caption").textContent =
      label +
      `Delivered, ${WIDTH} × ${HEIGHT}` +
      ($("photo").parentElement.classList.contains("live") ? " · Tap a pixel to check it" : "");
  } else {
    drawPhoto(input, 3);
    $("caption").textContent = label + `Original, ${WIDTH / 3} × ${HEIGHT / 3}`;
  }
}

function setPhotos(list) {
  photos = list;
  strip = wall(photos, (i) => {
    if (locked) return;
    select(i);
  });
  select(list.length - 1);
}

function chooseProvider() {
  round = null;
  $("log").replaceChildren();
  $("record").hidden = true;
  $("marks").replaceChildren();
  $("marks").classList.remove("on-map");
  $("loupe").hidden = true;
  $("photo").parentElement.classList.remove("live");
  $("edge-right").textContent = "";
  references.clear();
  setPhotos(samples);
  const size = button("Use one photo", "link", () => {
    const batch = photos.length === 1;
    setPhotos(batch ? samples : samples.slice(-1));
    size.textContent = batch ? "Use one photo" : "Use all 20 photos";
  });
  const file = element("input", { type: "file", accept: "image/jpeg,image/png,image/webp", hidden: true });
  file.onchange = () => {
    const [chosen] = file.files;
    if (chosen) attempt(() => preview(chosen));
  };
  show(
    element("h2", {}, "What did the provider deliver?"),
    text(
      `Choose a scenario to try. The contract holds the shop’s ${FEE} test XLM payment and the provider’s ${BOND} XLM deposit.`,
    ),
    element(
      "div",
      { className: "choices" },
      button("A basic resize instead of the agreed AI", "", () => attempt(() => order("fake"))),
      button("The agreed AI enlargement", "", () => attempt(() => order("honest"))),
      button("No photos", "", () => attempt(() => order("missing"))),
    ),
    element(
      "div",
      { className: "row" },
      size,
      file,
      button("Preview your own photo", "link", () => file.click()),
    ),
    text("Personal photos stay on this device. Payments use sample photos only.", "soft"),
  );
}

async function preview(file) {
  busy("Enlarging your photo on this device…");
  const personal = await personalPhoto(file);
  setPhotos([personal]);
  const enlarged = await enlarge(input);
  const basic = new Image(resize(input), OUT);
  const best = clearest(basic, enlarged, WIDTH, HEIGHT);
  function compare(useAI) {
    drawPhoto(useAI ? enlarged : basic);
    $("marks").replaceChildren();
    if (best) mark(...best, true);
    $("caption").textContent = (useAI ? "AI enlargement" : "Basic resize") + ` · ${WIDTH} × ${HEIGHT}`;
    show(
      element("h2", {}, "Private preview"),
      text("This comparison runs on your device without a payment."),
      text(
        best
          ? `At (${best.join(", ")}), the model produced a brightness of ${enlarged.at(...best)} and the basic resize produced ${basic.at(...best)}. This is the largest difference in the photo.`
          : "Both versions match.",
      ),
      button(useAI ? "Compare basic resize" : "See AI enlargement", "main", () => compare(!useAI)),
      button("Back to sample photos", "link", chooseProvider),
    );
  }
  compare(true);
}

async function order(kind) {
  busy(buyer ? "Checking account balances…" : "Setting up temporary test accounts…", 1);
  await accounts();
  startBalances = null;
  await showMoney(0);
  busy("Locking the payment on Stellar…", 2);
  const state = { kind, size: photos.length, startBalances };
  const opened = await buyer.open(
    {
      provider: provider.address,
      fee: BigInt(FEE) * XLM,
      bond: BigInt(BOND) * XLM,
      input: photos.map((p) => p.input),
      deliverSecs: 900,
      reviewSecs: REVIEW_SECS[kind],
      answerSecs: 30,
    },
    (hash) => remember({ ...state, hash }),
  );
  remember({ ...state, id: opened.value, hash: opened.hash });
  record(`Order ${opened.value} · Shop paid ${FEE} XLM into the contract`, opened.hash);
  await deliver(opened.value, kind);
}

async function compute(kind, step) {
  const outputs = [];
  for (const { input } of photos) {
    busy(`Processing photo ${outputs.length + 1} of ${photos.length}…`, step);
    // Basic resizing runs on the main thread. Let the browser paint the counter.
    if (kind === "fake") await new Promise((resolve) => setTimeout(resolve, 0));
    outputs.push(kind === "fake" ? new Image(resize(input), OUT) : await enlarge(input));
  }
  return outputs;
}

async function deliver(id, kind) {
  await showMoney(FEE);
  const outputs = await compute(kind, 3);
  busy("Recording the delivery and deposit on Stellar…", 4);
  const sent = await provider.deliver(id, outputs, saveHash("delivery"));
  recordDelivery(id, kind, sent.hash);
  const job = await buyer.job(id);
  if (kind === "missing") {
    references.clear();
    return missingPhotos(id, job);
  }
  await inspect(job, id, kind, outputs);
}

function recordDelivery(id, kind, hash) {
  const action = kind === "missing" ? "recorded the results but sent no photos" : "submitted the work";
  record(`Order ${id} · Provider deposited ${BOND} XLM and ${action}`, hash);
}

function requestLabel(id, index) {
  return `Order ${id} · Shop requested row ${MISSING_ROW} of photo ${index + 1}`;
}

async function missingPhotos(id, job) {
  $("edge-right").textContent = `Order ${id}`;
  await showMoney(FEE + BOND);
  if (!job.answer_by) {
    const index = photos.length - 1;
    const request = async () => {
      busy("Requesting a row on Stellar…");
      const sent = await buyer.demand(id, MISSING_ROW, index, saveHash("request"));
      record(requestLabel(id, index), sent.hash);
      await missingPhotos(id, await buyer.job(id));
    };
    return show(
      element("h2", {}, "No photos received"),
      text(
        `The provider recorded the results on Stellar but kept the files. Request row ${MISSING_ROW} of photo ${index + 1} to pause payment. The provider has ${job.answer_secs} seconds to reply.`,
      ),
      button("Request a row", "main", () => attempt(request)),
    );
  }

  const clock = text("");
  const claim = button(`Claim ${FEE + BOND} test XLM`, "main", () =>
    attempt(async () => {
      busy("Claiming the payment and deposit…");
      const sent = await buyer.default(id, saveHash("refund"));
      await missingRefund(id, sent.hash);
    }),
  );
  show(
    element("h2", {}, "Payment paused"),
    text(
      `The shop requested row ${job.requested} of photo ${job.photo + 1}. If the provider misses the deadline, the shop can claim the payment and deposit.`,
    ),
    clock,
    claim,
  );
  // Count from the last closed ledger so the device clock cannot shorten the wait.
  claim.disabled = true;
  const deadline = Number(job.answer_by);
  const remaining = Math.min(Number(job.answer_secs), deadline - (await ledgerTime()));
  const end = performance.now() + remaining * 1000;
  while (clock.isConnected) {
    const left = Math.ceil((end - performance.now()) / 1000);
    if (left <= 0) {
      clock.textContent = "Waiting for Stellar to confirm the deadline…";
      if ((await ledgerTime()) >= deadline) break;
    } else {
      clock.textContent = `${left} s left to reply`;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  clock.textContent = "The provider missed the deadline.";
  claim.disabled = false;
}

async function missingRefund(id, hash) {
  await showMoney(0);
  record(`Order ${id} · No reply in time. Shop received ${FEE + BOND} XLM`, hash);
  remember(null);
  show(
    element("h2", {}, `Shop received ${FEE + BOND} test XLM`),
    text(
      `The provider never sent the row. The shop recovered its ${FEE} XLM payment and received the ${BOND} XLM deposit. Network fees are separate.`,
    ),
    button("Start another order", "main", chooseProvider),
  );
}

async function resume() {
  const state = JSON.parse(sessionStorage.getItem(session));
  busy("Restoring the order from Stellar…");
  await accounts();
  startBalances = state.startBalances;
  setPhotos(samples.slice(-state.size));
  if (state.id == null) {
    state.id = await opening(state.hash);
    if (state.id == null) {
      remember(null);
      return chooseProvider();
    }
    remember(state);
  }
  const { id, kind } = state;
  const job = await buyer.job(id);
  if (
    job.buyer !== buyer.address ||
    job.provider !== provider.address ||
    !same(roots(photos.map((p) => p.input)), job.input)
  )
    throw new Error("This order belongs to a different session.");
  $("log").replaceChildren();
  record(`Order ${id} · Shop paid ${FEE} XLM into the contract`, state.hash);
  if (state.delivery && job.state !== "Open" && job.state !== "Cancelled")
    recordDelivery(id, kind, state.delivery);
  if (state.request && job.demands) record(requestLabel(id, job.photo), state.request);
  if (state.refund && job.state === "Refunded") return missingRefund(id, state.refund);
  if (job.state === "Open") {
    if (Number(job.deliver_by) > Date.now() / 1000) return deliver(id, kind);
    const sent = await buyer.cancel(id);
    record(`Order ${id} · Cancelled after the delivery deadline`, sent.hash);
  }
  if (job.state === "Delivered") {
    if (kind === "missing" && (job.answer_by || Number(job.review_until) > Date.now() / 1000))
      return missingPhotos(id, job);
    if (Number(job.review_until) + 6 <= Date.now() / 1000) {
      round = { id };
      await showMoney(FEE + BOND);
      return show(
        element("h2", {}, "The review period has ended"),
        button("Pay the provider", "main", () => attempt(settle)),
      );
    }
    return inspect(job, id, kind, await compute(kind));
  }
  await showMoney(0);
  remember(null);
  const status =
    job.state === "Paid"
      ? "Payment sent to the provider"
      : job.state === "Refunded"
        ? "Payment refunded to the shop"
        : "The order was cancelled";
  show(element("h2", {}, status), button("Start another order", "main", chooseProvider));
}

function same(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function inspect(job, id, kind, outputs) {
  if (!same(roots(outputs), job.output)) throw new Error("The delivery doesn’t match the order.");
  round = { id, kind, outputs, until: Number(job.review_until), checked: [] };
  await showMoney(FEE + BOND);
  $("photo").parentElement.classList.add("live");
  select(photos.length - 1);
  $("edge-right").textContent = `Order ${id}`;
  review();
}

function review() {
  show(
    element("h2", {}, "Review the delivery"),
    text(
      photos.length > 1
        ? "Check one random pixel in each of five photos, or select a photo and tap a pixel."
        : "Check five random pixels or tap a spot on the photo. Your browser compares the brightness with the model’s result.",
    ),
    element("div", { className: "row" }, button(`Check ${CHECKS} random pixels`, "main", checkRandom)),
  );
}

function check(x, y) {
  const start = performance.now();
  const expected = pixel(model, input, x, y);
  const ms = performance.now() - start;
  const result = { index: selected, x, y, expected, delivered: round.image.at(x, y) };
  mark(x, y, result.expected !== result.delivered);
  strip.mark(selected, result.expected !== result.delivered);
  round.checked.push(result);
  return ms;
}

function checkRandom() {
  const random = crypto.getRandomValues(new Uint32Array(3 * CHECKS));
  const available = photos.map((_, i) => i);
  let ms = 0;
  for (let i = 0; i < CHECKS; i++) {
    select(photos.length === 1 ? 0 : available.splice(random[i * 3] % available.length, 1)[0]);
    ms += check(random[i * 3 + 1] % WIDTH, random[i * 3 + 2] % HEIGHT);
  }
  round.checkMs = ms;
  judge();
}

function duration(ms) {
  if (ms < 1) return "under 1 ms";
  return ms < 1000 ? `about ${Math.round(ms)} ms` : `about ${(ms / 1000).toFixed(1)} s`;
}

function timing() {
  if (!Number.isFinite(round.checkMs)) return [];
  const checkTime = `Checking ${CHECKS} random pixels took ${duration(round.checkMs)}.`;
  const times = photos.map(({ input }) => references.get(input)?.ms);
  if (round.kind !== "honest" || !times.every(Number.isFinite)) return [text(checkTime, "timing")];
  const count = photos.length === 1 ? "1 photo" : `${photos.length} photos`;
  const total = times.reduce((sum, ms) => sum + ms, 0);
  return [text(`On this device, enlarging ${count} took ${duration(total)}. ${checkTime}`, "timing")];
}

function judge() {
  const gap = (c) => Math.abs(c.expected - c.delivered);
  const wrong = round.checked.filter(gap);
  const total = round.checked.length;
  if (!wrong.length) return waitForPayout(total);

  const worst = wrong.reduce((a, b) => (gap(b) > gap(a) ? b : a));
  select(worst.index);
  const find = button("Find the largest difference", "link", () =>
    attempt(async () => {
      select(worst.index);
      busy("Comparing every pixel in this photo…");
      const best = clearest(round.image, await enlarge(input), WIDTH, HEIGHT);
      if (best) check(...best);
      judge();
    }),
  );
  const map = button("Show differences on the photo", "link", () =>
    attempt(async () => {
      select(worst.index);
      map.disabled = true;
      map.textContent = "Calculating the differences…";
      await enlarge(input);
      const share = drawMistakes();
      $("caption").textContent =
        `${(share * 100).toFixed(0)}% of pixels differ. Brighter red shows a larger difference.`;
      map.remove();
    }),
  );
  show(
    element(
      "h2",
      {},
      total === 1
        ? "Pixel differs from the model"
        : `${wrong.length} of ${total} pixels differed from the model`,
    ),
    element(
      "p",
      {},
      `${photos.length > 1 ? "Photo " + (worst.index + 1) + " · " : ""}At (${worst.x}, ${worst.y}), the provider returned `,
      element("strong", {}, String(worst.delivered)),
      ". The expected brightness was ",
      element("strong", {}, String(worst.expected)),
      ".",
    ),
    ...timing(),
    element(
      "div",
      { className: "row" },
      button("Dispute this pixel", "wax", () => attempt(() => dispute(worst))),
    ),
    find,
    map,
  );
  showLoupe(worst, text("The red outline marks the pixel the contract will check."));
}

function reviewSummary() {
  const count = round.checked.length;
  const full = references.size;
  if (full === photos.length) return "The shop compared the full order.";
  const checked = `The shop checked ${count} ${count === 1 ? "pixel" : "pixels"}`;
  const extra = full ? ` and compared ${full} full ${full === 1 ? "photo" : "photos"}` : "";
  const order = photos.length === 1 ? "the whole photo" : `all ${photos.length} photos`;
  return `${checked}${extra}. Redoing the order would have required running the AI on ${order}.`;
}

async function dispute(evidence) {
  $("photo").parentElement.classList.remove("live");
  busy("Verifying the pixel on Stellar…");
  select(evidence.index);
  const { id, image } = round;
  const sent = await buyer.dispute(id, input, image, evidence.x, evidence.y, evidence.index);
  const verdict = sent.value;
  record(`Order ${id} · Refund issued for the mismatch at (${evidence.x}, ${evidence.y})`, sent.hash);
  await showMoney(0);
  remember(null);
  showLoupe(
    { ...evidence, ...verdict },
    element("h2", {}, `Verified pixel value · ${verdict.expected}`),
    text(
      `The contract calculated ${verdict.expected} from the original photo. The provider delivered ${verdict.delivered}.`,
    ),
  );
  show(
    element("h2", {}, `Shop received ${FEE + BOND} test XLM`),
    text(
      `The contract returned the ${FEE} XLM payment and transferred the provider’s ${BOND} XLM deposit to the shop. Network fees are separate.`,
    ),
    text(`${reviewSummary()} The contract recalculated one pixel.`),
    element("div", { className: "row" }, button("Start another order", "main", chooseProvider)),
  );
}

function waitForPayout(total) {
  const { id, until } = round;
  const heading = element("h2", {}, `${total} ${total === 1 ? "pixel matched" : "pixels matched"} the model`);
  const clock = text("");
  const pay = button("Pay the provider", "main", () => attempt(settle));
  show(
    heading,
    ...timing(),
    text("A small sample can miss changes. You can check more pixels during the review period."),
    clock,
    element("div", { className: "row" }, pay, button(`Check ${CHECKS} more`, "", checkRandom)),
  );
  const tick = () => {
    if (round?.id !== id || !clock.isConnected) return;
    // A few extra seconds, because the network's clock moves once per block.
    const left = until + 6 - Math.floor(Date.now() / 1000);
    pay.disabled = left > 0;
    clock.textContent = left > 0 ? `Payment available in ${left} s.` : "The review period has ended.";
    if (left > 0) setTimeout(tick, 500);
  };
  tick();
}

async function settle() {
  $("photo").parentElement.classList.remove("live");
  busy("Paying the provider…");
  const { id } = round;
  if (round.outputs) select(selected);
  const sent = await buyer.settle(id);
  record(`Order ${id} · Payment released after review`, sent.hash);
  await showMoney(0);
  remember(null);
  show(
    element("h2", {}, "Payment sent to the provider"),
    text(`The provider received the shop’s ${FEE} test XLM payment and recovered the ${BOND} XLM deposit.`),
    element("div", { className: "row" }, button("Start another order", "main", chooseProvider)),
  );
}

$("photo").addEventListener("click", (event) => {
  if (locked || !$("photo").parentElement.classList.contains("live")) return;
  const box = $("photo").getBoundingClientRect();
  const x = Math.floor(((event.clientX - box.left) / box.width) * WIDTH);
  const y = Math.floor(((event.clientY - box.top) / box.height) * HEIGHT);
  check(Math.min(x, WIDTH - 1), Math.min(y, HEIGHT - 1));
  judge();
});

attempt(async () => {
  busy("Loading sample photos…");
  const [m, i, batch] = await Promise.all([modelUrl, inputUrl, catalogUrl].map(bytes));
  model = m;
  samples = catalog(batch, new Image(i, IN)).map((input) => ({ input, width: OUT, height: OUT }));
  Object.assign(samples.at(-1), { width: 600, height: 399 });
  $("money-held").textContent = "0";
  if (sessionStorage.getItem(session)) return resume();
  chooseProvider();
});
