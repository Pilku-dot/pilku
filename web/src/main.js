import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import modelUrl from "../../fixtures/model.bin?url";
import inputUrl from "../../fixtures/input.bin?url";
import honestUrl from "../../fixtures/honest.bin?url";
import fakeUrl from "../../fixtures/fake.bin?url";
import { XLM, contractUrl, createAccount, txUrl } from "./chain.js";
import { IN, Image, OUT } from "./image.js";
import { pixel } from "./model.js";

// The photo fills the top-left part of the square the model works on.
const WIDTH = 600;
const HEIGHT = 399;
const FEE = 10;
const BOND = 20;
const CHECKS = 5;
// A real job would allow hours. The honest demo is short so you can see the payout.
const REVIEW_SECS = { honest: 45, fake: 900 };
// Found beforehand by comparing both images. The button that uses it says so.
const CLEAREST = [353, 243];

const $ = (id) => document.getElementById(id);
const photo = $("photo").getContext("2d");
$("contract").href = contractUrl;

let model, input, images, buyer, provider, startBalances;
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
  try {
    await step();
  } catch (error) {
    console.error(error);
    show(
      element("h2", {}, "That didn’t go through"),
      text(error.message?.slice(0, 220) || "The test network didn’t answer."),
      element("div", { className: "row" }, button("Try again", "main", () => attempt(step))),
    );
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
      const difference = Math.abs(round.image.at(x, y) - images.honest.at(x, y));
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

function chooseProvider() {
  round = null;
  $("marks").replaceChildren();
  $("marks").classList.remove("on-map");
  $("loupe").hidden = true;
  $("photo").parentElement.classList.remove("live");
  $("edge-right").textContent = "";
  $("caption").textContent = "The shop’s small original, 200 × 133";
  drawPhoto(input, 3);
  show(
    element("h2", {}, "You run the shop. What will the provider do?"),
    text(`You pay ${FEE} XLM. The provider must lock ${BOND} XLM of their own.`),
    element(
      "div",
      { className: "row" },
      button("Cheat with a basic resize", "wax", () => attempt(() => order("fake"))),
      button("Use the real AI", "main", () => attempt(() => order("honest"))),
    ),
  );
}

async function order(kind) {
  const image = images[kind];
  busy("Locking your payment in the contract…");
  const opened = await buyer.open({
    provider: provider.address,
    fee: BigInt(FEE) * XLM,
    bond: BigInt(BOND) * XLM,
    input,
    deliverSecs: 900,
    reviewSecs: REVIEW_SECS[kind],
  });
  const id = opened.value;
  record(`Job ${id}: shop locked ${FEE} XLM`, opened.hash);
  await showMoney(FEE);

  busy("The provider is delivering and locking a deposit…");
  const delivered = await provider.deliver(id, image);
  record(`Job ${id}: provider delivered and locked ${BOND} XLM`, delivered.hash);
  const job = await buyer.job(id);
  round = { id, kind, image, until: Number(job.review_until), checked: [] };
  await showMoney(FEE + BOND);

  drawPhoto(image);
  $("photo").parentElement.classList.add("live");
  $("edge-right").textContent = `Job ${id}`;
  $("caption").textContent = "Delivered, 600 × 399. Click any pixel to check it";
  review();
}

function review() {
  show(
    element("h2", {}, "The photo arrived. Is it the real thing?"),
    text("Your browser can check a few pixels without redoing the whole photo."),
    element(
      "div",
      { className: "row" },
      button(`Check ${CHECKS} random pixels`, "main", checkRandom),
    ),
  );
}

function check(x, y) {
  const result = { x, y, expected: pixel(model, input, x, y), delivered: round.image.at(x, y) };
  mark(x, y, result.expected !== result.delivered);
  round.checked.push(result);
  return result;
}

function checkRandom() {
  const random = crypto.getRandomValues(new Uint32Array(2 * CHECKS));
  for (let i = 0; i < CHECKS; i++) check(random[2 * i] % WIDTH, random[2 * i + 1] % HEIGHT);
  judge();
}

function judge() {
  const gap = (c) => Math.abs(c.expected - c.delivered);
  const wrong = round.checked.filter(gap);
  const total = round.checked.length;
  if (!wrong.length) return waitForPayout(total);

  const worst = wrong.reduce((a, b) => (gap(b) > gap(a) ? b : a));
  const clearest = button("Use the clearest mistake (picked beforehand)", "link", () => {
    check(...CLEAREST);
    judge();
  });
  const map = button("Show every wrong pixel", "link", () => {
    const share = drawMistakes();
    $("caption").textContent = `${(share * 100).toFixed(0)}% of pixels are wrong. Brighter means further off`;
    map.remove();
  });
  show(
    element("h2", {}, `${wrong.length} of ${total} checked pixels ${wrong.length === 1 ? "is" : "are"} wrong`),
    text(`At (${worst.x}, ${worst.y}) the agreed AI gives ${worst.expected}. You received ${worst.delivered}.`),
    element(
      "div",
      { className: "row" },
      button("Dispute this pixel", "wax", () => attempt(() => dispute(worst))),
    ),
    ...(gap(worst) < 80 ? [clearest] : []),
    map,
  );
  showLoupe(worst, text("Each square is one pixel of the photo. The outlined one goes to court."));
}

async function dispute(evidence) {
  $("photo").parentElement.classList.remove("live");
  busy("The contract is recalculating that pixel…");
  const { id, image } = round;
  const sent = await buyer.dispute(id, input, image, evidence.x, evidence.y);
  const verdict = sent.value;
  record(`Job ${id}: pixel (${evidence.x}, ${evidence.y}) proven wrong, shop refunded`, sent.hash);
  await showMoney(0);
  showLoupe(
    { ...evidence, ...verdict },
    element("h2", {}, `The contract got ${verdict.expected} too`),
    text("It worked that out from the original photo and the agreed AI, without trusting either side."),
  );
  show(
    element("h2", {}, `You got ${FEE + BOND} XLM`),
    text(`That’s your ${FEE} XLM back, plus the provider’s ${BOND} XLM deposit. Network fees were a fraction of 1 XLM.`),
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
    text("That isn’t proof about every pixel, but faking most of the photo would almost surely show."),
    clock,
    element("div", { className: "row" }, pay, button(`Check ${CHECKS} more`, "", checkRandom)),
  );
  const tick = () => {
    if (round?.id !== id || !clock.isConnected) return;
    // A few extra seconds, because the network's clock moves once per block.
    const left = until + 6 - Math.floor(Date.now() / 1000);
    pay.disabled = left > 0;
    clock.textContent =
      left > 0 ? `You can still dispute. The provider can be paid in ${left} s.` : "The time to dispute is over.";
    if (left > 0) setTimeout(tick, 500);
  };
  tick();
}

async function settle() {
  $("photo").parentElement.classList.remove("live");
  busy("Paying the provider…");
  const { id } = round;
  const sent = await buyer.settle(id);
  record(`Job ${id}: no wrong pixel proven, provider paid`, sent.hash);
  await showMoney(0);
  show(
    element("h2", {}, "The provider got paid"),
    text(`They received your ${FEE} XLM and their ${BOND} XLM deposit back.`),
    element("div", { className: "row" }, button("Run another job", "main", chooseProvider)),
  );
}

$("photo").addEventListener("click", (event) => {
  if (!$("photo").parentElement.classList.contains("live")) return;
  const box = $("photo").getBoundingClientRect();
  const x = Math.floor(((event.clientX - box.left) / box.width) * WIDTH);
  const y = Math.floor(((event.clientY - box.top) / box.height) * HEIGHT);
  check(Math.min(x, WIDTH - 1), Math.min(y, HEIGHT - 1));
  judge();
});

attempt(async () => {
  busy("Opening two test accounts…");
  if (!images) {
    const [m, i, h, f] = await Promise.all([modelUrl, inputUrl, honestUrl, fakeUrl].map(bytes));
    model = m;
    input = new Image(i, IN);
    images = { honest: new Image(h, OUT), fake: new Image(f, OUT) };
    drawPhoto(input, 3);
  }
  [buyer, provider] = await Promise.all([createAccount(), createAccount()]);
  await showMoney(0);
  chooseProvider();
});
