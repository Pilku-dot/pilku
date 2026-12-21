// The photo tool. The buyer is the visitor. The provider is a test provider in the same page.
import "@fontsource-variable/archivo/wdth.css";
import "./style.css";
import modelUrl from "../../fixtures/model.bin?url";
import sampleUrl from "../../fixtures/coffee.png?url";
import { XLM, contractUrl, createAccount, txUrl } from "./chain.js";
import { runModel } from "./enlarge.js";
import { Image, OUT, roots } from "./image.js";
import { pixel } from "./model.js";
import { MAX_SIDE, join, locate, split, tint } from "./photo.js";
import { resize } from "./provider.js";
import { bytes, button, closeUp, element, text } from "./ui.js";

const FEE = 10;
const BOND = 20;
const CHECKS = 25;
// Long enough to look and check. A real order would allow hours.
const REVIEW_SECS = 120;
// Stellar's clock moves once per ledger, so wait a little longer before paying.
const LEDGER = 6;

const $ = (id) => document.getElementById(id);

let agreedModel; // The model's bytes once loaded. A failed download can be tried again.
const loadModel = async () => (agreedModel ??= await bytes(modelUrl));
loadModel().catch(() => {});

let accounts, startBalances;
let photo = null; // { name, tiles, columns, width, height, source }
let order = null; // { id, cheats, outputs, brightness, until, checked, closed }
let working = false;

$("contract").href = contractUrl;
$("max").textContent = MAX_SIDE.toLocaleString("en");

// ---------- Page ----------

const show = (...nodes) => $("step").replaceChildren(...nodes);
const row = (...buttons) => element("div", { className: "row" }, ...buttons);
const now = () => Math.floor(Date.now() / 1000);

/** Runs one step. If it fails, says why and offers the same step again. */
async function attempt(step) {
  if (working) return;
  working = true;
  try {
    await step();
  } catch (error) {
    console.warn(error);
    // Once a payment is locked, finish that order before starting another.
    const other = order ? [] : [button("Another photo", "", start)];
    const offline = error.message?.includes("fetch");
    show(
      element("h2", {}, "That didn’t work"),
      text(offline ? "Can’t reach the test network. Check your connection." : error.message.slice(0, 220)),
      row(button("Try again", "main", () => attempt(step)), ...other),
    );
  } finally {
    working = false;
  }
}

/** Lists the stages of an order, so a slow one is never a mystery. */
function progress(current, detail = "") {
  const stages = ["Locking your payment", "The provider is enlarging your photo", "The provider locks a deposit and delivers"];
  show(
    element("h2", {}, "Order in progress"),
    element(
      "ol",
      { className: "stages" },
      ...stages.map((label, i) =>
        element("li", { className: i < current ? "done" : i === current ? "now" : "" }, label + (i === current ? detail : "")),
      ),
    ),
    text("Stellar takes a few seconds to confirm each payment.", "soft"),
  );
}

function openAccounts() {
  accounts ??= Promise.all([createAccount(), createAccount()]).catch((error) => {
    accounts = null;
    throw error;
  });
  return accounts;
}

async function showMoney(held) {
  const balances = await Promise.all((await openAccounts()).map((party) => party.balance()));
  startBalances ??= balances;
  ["money-buyer", "money-provider"].forEach((id, i) => {
    const change = balances[i] - startBalances[i];
    const note = Math.abs(change) < 0.5 ? "" : `${change > 0 ? "+" : "−"}${Math.abs(change).toFixed(1)} XLM`;
    $(id).replaceChildren(Math.round(balances[i]).toLocaleString("en"), element("small", {}, note));
  });
  $("money-held").replaceChildren(String(held), element("small", {}, held ? "XLM locked" : ""));
}

function record(message, hash) {
  $("record").hidden = false;
  const link = element("a", { href: txUrl(hash), target: "_blank", rel: "noreferrer" }, "View transaction");
  $("log").append(element("li", {}, message, link));
}

// ---------- Photo ----------

function start() {
  photo = order = null;
  $("drop").hidden = false;
  $("compare").hidden = $("slide").hidden = $("loupe").hidden = true;
  $("name").textContent = "Your photo";
  $("size").textContent = "";
  $("file").value = "";
  show(
    element("h2", {}, "Start with a photo"),
    text("Small photos benefit most: old pictures, thumbnails, product images."),
    text(
      "Your photo stays on this device. If you dispute a result, a thin gray strip of it becomes public on Stellar as evidence.",
      "soft",
    ),
  );
}

async function load(blob, name) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new Error("That file isn’t a photo this browser can open. Try a JPG, PNG or WebP.");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const source = $("before");
  source.width = width;
  source.height = height;
  const context = source.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff"; // Behind transparent images.
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  photo = { name, source, ...split(context.getImageData(0, 0, width, height).data, width, height) };
  openAccounts().catch(() => {}); // Saves time later. The order step reports any problem.
  ready();
}

function ready() {
  order = null;
  const { width, height } = photo;
  $("compare").hidden = false;
  $("drop").hidden = $("slide").hidden = $("loupe").hidden = true;
  $("marks").replaceChildren();
  $("compare").style.setProperty("--split", "100%");
  $("compare").style.aspectRatio = `${width} / ${height}`;
  $("compare").style.width = `min(100%, ${(72 * width) / height}vh)`; // Tall photos stay on screen.
  $("name").textContent = photo.name;
  $("size").textContent = `${width / 3} × ${height / 3}`;
  show(
    element("h2", {}, `Enlarge to ${width.toLocaleString("en")} × ${height.toLocaleString("en")}`),
    text(`Price: ${FEE} test XLM. The provider must lock ${BOND} XLM of their own, which you receive if they cheat.`),
    row(button(`Order for ${FEE} XLM`, "main", () => attempt(place)), button("Another photo", "", start)),
  );
}

// ---------- Order ----------

/** The test provider. It runs the agreed AI, or cheats with a plain resize. */
async function provide(cheats, onTile) {
  const outputs = [];
  for (const tile of photo.tiles) {
    onTile(outputs.length + 1);
    if (cheats) {
      // Resizing runs on the page itself. Let the browser draw between tiles.
      await new Promise((resolve) => setTimeout(resolve));
      outputs.push(new Image(resize(tile), OUT));
    } else outputs.push((await runModel(agreedModel, tile)).image);
  }
  return outputs;
}

async function place() {
  $("log").replaceChildren();
  progress(0);
  await loadModel();
  const [buyer, provider] = await openAccounts();
  if (!order) {
    startBalances = null;
    await showMoney(0);
    const opened = await buyer.open({
      provider: provider.address,
      fee: BigInt(FEE) * XLM,
      bond: BigInt(BOND) * XLM,
      input: photo.tiles,
      deliverSecs: 900,
      reviewSecs: REVIEW_SECS,
      answerSecs: 60,
    });
    const cheats = crypto.getRandomValues(new Uint8Array(1))[0] < 128;
    order = { id: opened.value, cheats, checked: [] };
    record(`Order ${order.id} · You paid ${FEE} XLM into the contract`, opened.hash);
  }
  const { id } = order;
  await showMoney(FEE);
  progress(1);
  const count = photo.tiles.length;
  order.outputs ??= await provide(order.cheats, (n) => progress(1, count > 1 ? `, part ${n} of ${count}` : ""));
  progress(2);
  let job = await buyer.job(id);
  if (job.state === "Open") {
    const sent = await provider.deliver(id, order.outputs);
    record(`Order ${id} · Provider locked ${BOND} XLM and delivered`, sent.hash);
    job = await buyer.job(id);
  }
  // Only accept files that match what the provider committed to on Stellar.
  const received = roots(order.outputs);
  if (!received.every((byte, i) => byte === job.output[i])) throw new Error("The delivery doesn’t match the order.");
  order.until = Number(job.review_until);
  order.brightness = join(photo, order.outputs);
  await showMoney(FEE + BOND);
  showDelivery();
}

function showDelivery() {
  const { width, height, source } = photo;
  const after = $("after");
  after.width = width;
  after.height = height;
  const context = after.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);
  tint(image.data, order.brightness);
  context.putImageData(image, 0, 0);
  $("marks").setAttribute("viewBox", `0 0 ${width} ${height}`);
  $("slide").hidden = false;
  $("split").value = 50;
  $("compare").style.setProperty("--split", "50%");
  $("size").textContent = `${width} × ${height}`;
  show(
    element("h2", {}, "Your photo is ready"),
    text("Did the provider use the AI you paid for, or a cheaper resize? They can look almost the same."),
    clock(),
    row(button(`Check ${CHECKS} random pixels`, "main", inspect)),
  );
}

/** Counts down the review. When it ends without a dispute, the provider is paid. */
function clock() {
  const label = text("", "soft");
  const { id, until } = order;
  const tick = () => {
    if (order?.id !== id || order.closed || !label.isConnected) return;
    const left = until - now();
    if (left > 0) {
      label.textContent = `The provider gets paid in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} unless you dispute.`;
      setTimeout(tick, 500);
    } else {
      label.textContent = "The time to dispute is over. Paying the provider…";
      setTimeout(() => order?.id === id && attempt(pay), Math.max(0, left + LEDGER) * 1000);
    }
  };
  setTimeout(tick);
  return label;
}

function check(x, y) {
  const at = locate(photo, x, y);
  const expected = pixel(agreedModel, photo.tiles[at.index], at.x, at.y);
  const delivered = order.outputs[at.index].at(at.x, at.y);
  order.checked.push({ x, y, at, expected, delivered, gap: Math.abs(expected - delivered) });
}

function inspect() {
  const { width, height } = photo;
  const random = crypto.getRandomValues(new Uint32Array(2 * CHECKS));
  for (let i = 0; i < CHECKS; i++) check(random[2 * i] % width, random[2 * i + 1] % height);
  drawMarks();
  const wrong = order.checked.filter((c) => c.gap);
  if (!wrong.length) return approve();
  const worst = wrong.reduce((a, b) => (b.gap > a.gap ? b : a));
  showPixel(worst);
  show(
    element("h2", {}, `${wrong.length} of ${order.checked.length} pixels are wrong`),
    text("The provider didn’t deliver what the agreed AI makes. Ask the contract to check the clearest one."),
    clock(),
    row(button("Get my money back", "wax", () => attempt(() => dispute(worst)))),
  );
}

function approve() {
  show(
    element("h2", {}, `${order.checked.length} of ${order.checked.length} pixels match the AI`),
    text("Your photo looks right. A small sample can still miss a few changed pixels."),
    clock(),
    row(button("Download photo", "main", download), button(`Check ${CHECKS} more`, "", inspect)),
  );
}

function drawMarks() {
  const size = Math.max(photo.width, photo.height) / 70;
  $("marks").replaceChildren(
    ...order.checked.map(({ x, y, gap }) => {
      const mark = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      for (const [name, value] of Object.entries({ cx: x, cy: y, r: size, "stroke-width": size / 3 })) mark.setAttribute(name, value);
      mark.setAttribute("class", gap ? "wrong" : "right");
      return mark;
    }),
  );
}

function showPixel({ x, y, at, expected, delivered }, ...words) {
  const { width, height } = photo;
  const value = (px, py) => {
    const near = locate(photo, px, py);
    return pixel(agreedModel, photo.tiles[near.index], near.x, near.y);
  };
  const side = (title, draw, level) =>
    element("figure", {}, closeUp(x, y, draw, width, height), element("figcaption", {}, element("b", {}, String(level)), title));
  $("loupe").replaceChildren(
    side("delivered", (px, py) => order.brightness[py * width + px], delivered),
    side("what the AI makes", value, expected),
    element("div", { className: "words" }, ...words),
  );
  $("loupe").hidden = false;
}

async function dispute(evidence) {
  const { id, outputs } = order;
  const { at } = evidence;
  if (order.until <= now()) return pay();
  show(element("h2", {}, "Checking on Stellar"), text("The contract is calculating that pixel from your original…", "busy"));
  const [buyer] = await accounts;
  const sent = await buyer.dispute(id, photo.tiles[at.index], outputs[at.index], at.x, at.y, at.index);
  order.closed = true;
  record(`Order ${id} · Wrong pixel confirmed, you got ${FEE + BOND} XLM`, sent.hash);
  await showMoney(0);
  showPixel(
    { ...evidence, ...sent.value },
    text(`The contract also got ${sent.value.expected}. It used only your original and the agreed AI.`),
  );
  show(
    element("h2", {}, `You got ${FEE + BOND} XLM`),
    text(`That’s your ${FEE} XLM back and the provider’s ${BOND} XLM deposit. This provider had used a plain resize instead of the AI.`),
    row(button("Order again", "main", ready), button("Another photo", "", start)),
  );
}

async function pay() {
  const { id, cheats } = order;
  const [buyer, provider] = await accounts;
  if ((await buyer.job(id)).state === "Delivered") {
    const sent = await provider.settle(id);
    record(`Order ${id} · Provider paid`, sent.hash);
  }
  order.closed = true;
  await showMoney(0);
  const missed = order.checked.length ? "Your sample missed it." : "You didn’t check it.";
  show(
    element("h2", {}, "The provider got paid"),
    text(cheats ? `This provider had cheated with a plain resize. ${missed}` : "This provider had used the AI you paid for."),
    row(button("Download photo", "main", download), button("Another photo", "", start)),
  );
}

function download() {
  $("after").toBlob((blob) => {
    const link = element("a", { href: URL.createObjectURL(blob), download: `${photo.name.replace(/\.\w+$/, "")}-3x.png` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  });
}

// ---------- Controls ----------

const take = (file) => file && attempt(() => load(file, file.name));
$("choose").onclick = () => $("file").click();
$("file").onchange = () => take($("file").files[0]);
$("sample").onclick = () => attempt(async () => load(new Blob([await bytes(sampleUrl)]), "coffee.png"));
$("split").oninput = () => $("compare").style.setProperty("--split", `${$("split").value}%`);

$("frame").addEventListener("dragover", (event) => {
  event.preventDefault();
  $("drop").classList.toggle("over", !photo);
});
$("frame").addEventListener("dragleave", () => $("drop").classList.remove("over"));
$("frame").addEventListener("drop", (event) => {
  event.preventDefault();
  $("drop").classList.remove("over");
  if (!photo) take(event.dataTransfer.files[0]);
});
// The photo lives only in this tab, so leaving would abandon an open order.
addEventListener("beforeunload", (event) => {
  if (order && !order.closed) event.preventDefault();
});

start();
