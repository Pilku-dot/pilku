import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import modelUrl from "../../fixtures/model.bin?url";
import inputUrl from "../../fixtures/input.bin?url";
import catalogUrl from "../../fixtures/catalog.bin?url";
import { wall } from "./wall.js";
import { resize } from "./provider.js";
import { XLM, CONTRACT, contractUrl, createAccount, opening, txUrl } from "./chain.js";
import { IN, Image, OUT, catalog, personalPhoto, clearest, roots } from "./image.js";
import { pixel } from "./model.js";

// The photo fills the top-left part of the square the model works on.
let WIDTH, HEIGHT;
const FEE = 10;
const BOND = 20;
const CHECKS = 5;
// A real job would allow hours. The honest demo is short so you can see the payout.
const REVIEW_SECS = { honest: 45, fake: 900 };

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
async function accounts() {
  if (!buyer)
    [buyer, provider] = await Promise.all(["shop", "provider"].map((role) => createAccount(session + role)));
}
const references = new Map();

async function enlarge(original) {
  if (references.has(original)) return references.get(original);
  worker ??= new Worker(new URL("./enlarge.worker.js", import.meta.url), { type: "module" });
  const result = await new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => (data.error ? reject(new Error(data.error)) : resolve(data.pixels));
    worker.onerror = () => {
      worker.terminate();
      worker = null;
      reject(new Error("Couldn’t start the photo worker."));
    };
    worker.postMessage({ model, pixels: original.pixels });
  });
  const image = new Image(result, OUT);
  references.set(original, image);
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

function busy(message) {
  show(element("p", { className: "busy" }, message));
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
      element("h2", {}, "That didn’t go through"),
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
          ? [button("Back to the shop", "link", chooseProvider)]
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
  const data = photo.createImageData(WIDTH, HEIGHT);
  let wrong = 0;
  for (let y = 0, i = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++, i += 4) {
      const difference = Math.abs(round.image.at(x, y) - references.get(input).at(x, y));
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
    side("what the AI makes", (px, py) => pixel(model, input, px, py), expected),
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
  const link = element("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, "See transaction");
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
      ($("photo").parentElement.classList.contains("live") ? ". Tap to check" : "");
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
    element("h2", {}, "You run the shop. What will the provider do?"),
    text(`One payment of ${FEE} test XLM covers the order. The provider puts down ${BOND} XLM.`),
    element(
      "div",
      { className: "row" },
      button("Cheat with a basic resize", "wax", () => attempt(() => order("fake"))),
      button("Use the real AI", "main", () => attempt(() => order("honest"))),
    ),
    element(
      "div",
      { className: "row" },
      size,
      file,
      button("Try your own photo", "link", () => file.click()),
    ),
    text("Your own photo stays on this device. Only the sample photos use the test network.", "soft"),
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
      text("Nothing was uploaded. No payment was made."),
      text(
        best
          ? `The biggest difference is at (${best.join(", ")}). The AI gives ${enlarged.at(...best)} and a basic resize gives ${basic.at(...best)}.`
          : "Both versions match.",
      ),
      button(useAI ? "Compare basic resize" : "See AI enlargement", "main", () => compare(!useAI)),
      button("Back to the shop", "link", chooseProvider),
    );
  }
  compare(true);
}

async function order(kind) {
  busy("Opening two test accounts…");
  await accounts();
  startBalances = null;
  await showMoney(0);
  busy("Locking your payment in the contract…");
  const state = { kind, size: photos.length, startBalances };
  const opened = await buyer.open(
    {
      provider: provider.address,
      fee: BigInt(FEE) * XLM,
      bond: BigInt(BOND) * XLM,
      input: photos.map((p) => p.input),
      deliverSecs: 900,
      reviewSecs: REVIEW_SECS[kind],
    },
    (hash) => remember({ ...state, hash }),
  );
  remember({ ...state, id: opened.value, hash: opened.hash });
  record(`Job ${opened.value} · Shop locked ${FEE} XLM`, opened.hash);
  await deliver(opened.value, kind);
}

async function compute(kind) {
  const outputs = [];
  for (const { input } of photos) {
    busy(`Enlarging photo ${outputs.length + 1} of ${photos.length}…`);
    outputs.push(kind === "honest" ? await enlarge(input) : new Image(resize(input), OUT));
  }
  return outputs;
}

async function deliver(id, kind) {
  await showMoney(FEE);
  const outputs = await compute(kind);
  busy("The provider is delivering and locking a deposit…");
  const sent = await provider.deliver(id, outputs);
  remember({ ...JSON.parse(sessionStorage.getItem(session)), delivery: sent.hash });
  record(`Job ${id} · Provider delivered and locked ${BOND} XLM`, sent.hash);
  await inspect(await buyer.job(id), id, kind, outputs);
}

async function resume() {
  const state = JSON.parse(sessionStorage.getItem(session));
  busy("Checking the last order on Stellar…");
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
  if (!$("log").childElementCount) {
    record(`Job ${id} · Shop locked ${FEE} XLM`, state.hash);
    if (state.delivery) record(`Job ${id} · Provider delivered and locked ${BOND} XLM`, state.delivery);
  }
  if (job.state === "Open") {
    if (Number(job.deliver_by) > Date.now() / 1000) return deliver(id, kind);
    const sent = await buyer.cancel(id);
    record(`Job ${id} · Undelivered order cancelled`, sent.hash);
  }
  if (job.state === "Delivered") {
    if (Number(job.review_until) + 6 <= Date.now() / 1000) {
      round = { id };
      await showMoney(FEE + BOND);
      return show(
        element("h2", {}, "The time to dispute is over"),
        button("Pay the provider", "main", () => attempt(settle)),
      );
    }
    return inspect(job, id, kind, await compute(kind));
  }
  await showMoney(0);
  remember(null);
  const status =
    job.state === "Paid"
      ? "The provider got paid"
      : job.state === "Refunded"
        ? "The shop was refunded"
        : "The order was cancelled";
  show(element("h2", {}, status), button("Run another job", "main", chooseProvider));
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
  $("edge-right").textContent = `Job ${id}`;
  review();
}

function review() {
  show(
    element("h2", {}, "Delivery arrived. Is it the real thing?"),
    text(
      photos.length > 1
        ? "Check a random pixel on each of five different photos, or pick a photo and tap any spot."
        : "Your browser can check a few pixels without redoing the whole photo.",
    ),
    element("div", { className: "row" }, button(`Check ${CHECKS} random pixels`, "main", checkRandom)),
  );
}

function check(x, y) {
  const result = {
    index: selected,
    x,
    y,
    expected: pixel(model, input, x, y),
    delivered: round.image.at(x, y),
  };
  mark(x, y, result.expected !== result.delivered);
  strip.mark(selected, result.expected !== result.delivered);
  round.checked.push(result);
  return result;
}

function checkRandom() {
  const random = crypto.getRandomValues(new Uint32Array(3 * CHECKS));
  const available = photos.map((_, i) => i);
  for (let i = 0; i < CHECKS; i++) {
    select(photos.length === 1 ? 0 : available.splice(random[i * 3] % available.length, 1)[0]);
    check(random[i * 3 + 1] % WIDTH, random[i * 3 + 2] % HEIGHT);
  }
  judge();
}

function judge() {
  const gap = (c) => Math.abs(c.expected - c.delivered);
  const wrong = round.checked.filter(gap);
  const total = round.checked.length;
  if (!wrong.length) return waitForPayout(total);

  const worst = wrong.reduce((a, b) => (gap(b) > gap(a) ? b : a));
  select(worst.index);
  const find = button("Find the clearest mistake", "link", () =>
    attempt(async () => {
      select(worst.index);
      busy("Comparing every pixel in this photo…");
      const best = clearest(round.image, await enlarge(input), WIDTH, HEIGHT);
      if (best) check(...best);
      judge();
    }),
  );
  const map = button("Show every wrong pixel", "link", () =>
    attempt(async () => {
      select(worst.index);
      map.disabled = true;
      map.textContent = "Calculating the differences…";
      await enlarge(input);
      const share = drawMistakes();
      $("caption").textContent =
        `${(share * 100).toFixed(0)}% of this photo differs. Brighter means further off`;
      map.remove();
    }),
  );
  show(
    element(
      "h2",
      {},
      `${wrong.length} of ${total} checked pixels ${wrong.length === 1 ? "is" : "are"} wrong`,
    ),
    text(
      `On photo ${worst.index + 1}, the AI gives ${worst.expected} at (${worst.x}, ${worst.y}). You received ${worst.delivered}.`,
    ),
    element(
      "div",
      { className: "row" },
      button("Dispute this pixel", "wax", () => attempt(() => dispute(worst))),
    ),
    find,
    map,
  );
  showLoupe(worst, text("Each square is one pixel of the photo. The outlined one goes to court."));
}

async function dispute(evidence) {
  $("photo").parentElement.classList.remove("live");
  busy("The contract is recalculating that pixel…");
  select(evidence.index);
  const { id, image } = round;
  const sent = await buyer.dispute(id, input, image, evidence.x, evidence.y, evidence.index);
  const verdict = sent.value;
  record(`Job ${id}: pixel (${evidence.x}, ${evidence.y}) proven wrong, shop refunded`, sent.hash);
  await showMoney(0);
  remember(null);
  showLoupe(
    { ...evidence, ...verdict },
    element("h2", {}, `The contract got ${verdict.expected} too`),
    text("It worked that out from the original photo and the agreed AI, without trusting either side."),
  );
  show(
    element("h2", {}, `You got ${FEE + BOND} XLM`),
    text(
      `That’s your ${FEE} XLM back, plus the provider’s ${BOND} XLM deposit. The network charges separate fees.`,
    ),
    element("div", { className: "row" }, button("Run another job", "main", chooseProvider)),
  );
}

function waitForPayout(total) {
  const { id, until } = round;
  const heading = element("h2", {}, `All ${total} checked pixels are right`);
  const clock = text("");
  const pay = button("Pay the provider", "main", () => attempt(settle));
  show(
    heading,
    text("A few checks can miss small changes. You can check more pixels until time runs out."),
    clock,
    element("div", { className: "row" }, pay, button(`Check ${CHECKS} more`, "", checkRandom)),
  );
  const tick = () => {
    if (round?.id !== id || !clock.isConnected) return;
    // A few extra seconds, because the network's clock moves once per block.
    const left = until + 6 - Math.floor(Date.now() / 1000);
    pay.disabled = left > 0;
    clock.textContent =
      left > 0
        ? `You can still dispute. The provider can be paid in ${left} s.`
        : "The time to dispute is over.";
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
  record(`Job ${id}: no wrong pixel proven, provider paid`, sent.hash);
  await showMoney(0);
  remember(null);
  show(
    element("h2", {}, "The provider got paid"),
    text(`They received your ${FEE} XLM and their ${BOND} XLM deposit back.`),
    element("div", { className: "row" }, button("Run another job", "main", chooseProvider)),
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
  busy("Loading the shop’s photos…");
  const [m, i, batch] = await Promise.all([modelUrl, inputUrl, catalogUrl].map(bytes));
  model = m;
  samples = catalog(batch, new Image(i, IN)).map((input) => ({ input, width: OUT, height: OUT }));
  Object.assign(samples.at(-1), { width: 600, height: 399 });
  $("money-held").textContent = "0";
  if (sessionStorage.getItem(session)) return resume();
  chooseProvider();
});
