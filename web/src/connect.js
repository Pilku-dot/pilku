// The account a visitor uses: their Varial wallet, or a guest account saved in this browser. The
// button at the top of each page shows it. The Stellar library loads only when it's needed.
import deployment from "./deployment.json" with { type: "json" };
import { $, element, failure, soft } from "./dom.js";

const CHOICE = "pilku-account"; // "wallet", or "test" for a guest.
const ADDRESS = `pilku-${deployment.contract}-address`;
export const short = (address) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const balance = async (party) => `${Math.floor(await party.balance()).toLocaleString("en")} test XLM`;
export const describe = async (party) => `${short(party.address)}, with ${await balance(party)}.`;

const message = element("div", { ariaLive: "polite" });
const dialog = element("dialog", { id: "accounts" });
dialog.setAttribute("closedby", "any"); // A click outside closes it.
document.body.append(dialog);
const button = (text, onclick, props) => element("button", { type: "button", onclick, ...props }, text);
const link = (text, href) => element("a", { href, target: "_blank", rel: "noreferrer" }, text);

let party; // Set once the account is loaded on this page.
let page = { use() {}, fail() {}, wait() {} };

function saved() {
  const kind = localStorage.getItem(CHOICE);
  const address = localStorage.getItem(ADDRESS);
  return (kind === "wallet" || kind === "test") && { kind, address };
}

function drawButton() {
  const { kind, address } = saved() || {};
  $("me").replaceChildren(address ? `${kind === "test" ? "Guest " : ""}${short(address)}` : "Connect");
  $("me").classList.toggle("on", !!address);
}

function open(...content) {
  dialog.replaceChildren(...content, button("Close", () => dialog.close()));
  if (!dialog.open) dialog.showModal();
}

function choose() {
  message.replaceChildren();
  open(
    element("h2", {}, "Connect an account"),
    button("Connect Varial wallet", () => enter("wallet"), { className: "main choice" }),
    element("p", { className: "soft" }, "Varial is a free browser extension for Stellar. It keeps your key and asks you before it signs. ", link("Get Varial", "https://varialwallet.com")),
    button("Try as a guest", () => enter("test"), { className: "choice" }),
    soft("No wallet needed. We make an account with test money and save it in this browser."),
    message,
  );
}

function show({ kind, address }) {
  const money = soft("");
  if (party) balance(party).then((text) => money.replaceChildren(text), () => {});
  const copy = button("Copy address", async () => {
    await navigator.clipboard.writeText(address);
    copy.textContent = "Copied";
  });
  open(
    element("h2", {}, kind === "wallet" ? "Your Varial wallet" : "Your guest account"),
    element("code", {}, address),
    money,
    element("div", { className: "row" }, copy, button("Disconnect", leave)),
    ...(deployment.explorer ? [link("See it in the explorer", `${deployment.explorer}/account/${address}`)] : []),
    ...(kind === "test" ? [soft("This browser keeps it after you disconnect. To come back to it, choose guest again.")] : []),
  );
}

function leave() {
  localStorage.removeItem(CHOICE);
  localStorage.removeItem(ADDRESS);
  location.reload();
}

const lock = (on) => document.querySelectorAll("#test, #wallet, #accounts .choice").forEach((node) => (node.disabled = on));

async function enter(kind, returning) {
  lock(true);
  message.replaceChildren(element("p", { className: "busy" }, "Getting your account"));
  try {
    const { account, hasWallet, wallet } = await import("./chain.js");
    if (kind === "wallet" && !(await hasWallet())) {
      localStorage.removeItem(CHOICE);
      drawButton();
      if (returning) return;
      choose();
      message.replaceChildren(element("p", {}, "Varial isn’t in this browser yet. ", link("Get it here", "https://varialwallet.com"), ", create an account and choose Test Net in it. Then reload this page."));
      return;
    }
    page.wait();
    party = await (kind === "wallet" ? wallet() : account("me", localStorage));
    localStorage.setItem(CHOICE, kind);
    localStorage.setItem(ADDRESS, party.address);
    drawButton();
    dialog.close();
    if ($("connect")) $("connect").hidden = true;
    await page.use(party);
  } catch (error) {
    if ($("connect")) $("connect").hidden = false;
    message.replaceChildren(failure(error));
    page.fail(error);
  } finally {
    lock(false);
  }
}

$("me").onclick = () => {
  const now = saved();
  if (now && now.address) show(now);
  else choose();
};
drawButton();

/** Calls `use` with the account, now if the visitor chose one before, or after a click. */
export function connect(use, fail, wait) {
  page = { use, fail, wait };
  $("test").onclick = () => enter("test");
  $("wallet").onclick = () => enter("wallet");
  lock(false);
  const before = saved();
  if (before) enter(before.kind, true);
}
