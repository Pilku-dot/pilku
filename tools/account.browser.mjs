// Connects accounts in a real browser: without a wallet, as a guest, and with a simulated Varial
// that answers the page like the extension does and signs with a new test key.
//   CHROME=/path/to/chrome node tools/account.browser.mjs [address] [folder for pictures]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(new URL("../web/package.json", import.meta.url));
const { chromium } = require("playwright-core");
const { Keypair, TransactionBuilder, hash } = require("@stellar/stellar-sdk");

const [url = "http://localhost:4173/", folder] = process.argv.slice(2);
const slow = { timeout: 60000 };
const TESTNET = JSON.parse(readFileSync(new URL("../web/src/deployment.json", import.meta.url))).passphrase; // The network the page uses.
const flower = (name) => new URL(`../web/public/samples/flowers/${name}.webp`, import.meta.url).pathname;
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const failures = [];
const visit = async (path, prepare) => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  context.on("weberror", (e) => failures.push(e.error().message));
  const page = await context.newPage();
  await prepare?.(page);
  await page.goto(new URL(path, url).href);
  return page;
};
const picture = (page, name) => folder && page.screenshot({ path: `${folder}/${name}.png` });
const press = (page, name) => page.getByRole("button", { name, exact: true }).click(slow);
const says = (page, text) => page.getByText(text).first().waitFor(slow);

/** Answers the page's messages. `signed` counts the signatures it was asked for. */
const varial = (keys, state) => async (page) => {
  await page.exposeFunction("answerAsVarial", ({ type, transactionXdr, entryXdr }) => {
    const publicKey = keys.publicKey();
    if (type === "REQUEST_CONNECTION_STATUS") return { isConnected: true };
    if (type === "REQUEST_ACCESS") return { publicKey };
    if (type === "REQUEST_NETWORK_DETAILS") return { networkDetails: { network: "", networkUrl: "", networkPassphrase: state.network } };
    if (!["SUBMIT_TRANSACTION", "SUBMIT_AUTH_ENTRY"].includes(type)) return {};
    state.signed += 1;
    if (state.refuses) return { apiError: { code: -4, message: "The user rejected this request." } };
    if (entryXdr) return { signedAuthEntry: Buffer.from(keys.sign(hash(Buffer.from(entryXdr, "base64")))).toString("base64"), signerAddress: publicKey };
    // The real Varial 5.55 fails here with "Maximum call stack size exceeded".
    if (Buffer.from(transactionXdr, "base64").length > 63000) return { apiError: { code: -4, message: "The user rejected this request." } };
    const transaction = TransactionBuilder.fromXDR(transactionXdr, TESTNET);
    transaction.sign(keys);
    return { signedTransaction: transaction.toXDR(), signerAddress: publicKey };
  });
  await page.addInitScript(() => {
    window.addEventListener("message", async ({ data }) => {
      if (data?.source !== "FREIGHTER_EXTERNAL_MSG_REQUEST") return;
      const answer = await window.answerAsVarial(data);
      window.postMessage({ source: "FREIGHTER_EXTERNAL_MSG_RESPONSE", messagedId: data.messageId, ...answer }, window.location.origin);
    });
  });
};

async function guest() {
  const page = await visit("./");
  await press(page, "Connect");
  await picture(page, "choose");
  await press(page, "Connect Varial wallet");
  await says(page, "Varial isn’t in this browser yet.");
  assert.equal(await page.getByRole("link", { name: "Get it here" }).getAttribute("href"), "https://varialwallet.com");
  await picture(page, "no-wallet");
  await press(page, "Try as a guest");
  const me = page.locator("#me", { hasText: /^Guest G/ });
  await me.waitFor(slow);
  const name = await me.innerText();
  // The other pages know the account, also after a reload.
  await page.goto(new URL("teach.html", url).href);
  await page.locator("#connect").waitFor({ ...slow, state: "hidden" });
  assert.equal(await me.innerText(), name);
  await me.click();
  await says(page, "Your guest account");
  await page.locator("dialog .soft", { hasText: "10,000 test XLM" }).waitFor(slow);
  await picture(page, "guest");
  await press(page, "Disconnect");
  await page.locator("#connect").waitFor(slow);
  assert.equal(await page.locator("#me").innerText(), "Connect");
  // Choosing guest again brings the same account back.
  await page.locator("#test:enabled").click(slow);
  await me.waitFor(slow);
  assert.equal(await me.innerText(), name);
}

async function wallet() {
  const keys = Keypair.random();
  const state = { network: "Public Global Stellar Network ; September 2015", signed: 0 };
  const page = await visit("teach.html", varial(keys, state));
  await page.locator("#wallet:enabled").click(slow);
  await says(page, "Choose Test Net in Varial, then connect again.");
  state.network = TESTNET;
  await page.locator("#wallet:enabled").click(slow);
  const address = keys.publicKey();
  await page.locator("#me", { hasText: `${address.slice(0, 4)}…${address.slice(-4)}` }).waitFor(slow);
  await page.locator("#name").fill("Flowers");
  for (const side of ["fits", "other"]) {
    await page.locator(`#${side} .own`).click();
    await page.locator("#files").setInputFiles([1, 2, 3, 4, 5].map((i) => flower(`${side}-${i}`)));
    await page.locator(`#${side} canvas`).nth(4).waitFor(slow);
  }
  const teach = page.locator("#teach:enabled");
  await teach.waitFor(slow);
  state.refuses = true;
  await teach.click();
  await says(page, "The user rejected this request.");
  assert.equal(state.signed, 1);
  state.refuses = false;
  await teach.click(slow);
  await says(page, "“Flowers” is ready.");
  assert.equal(state.signed, 2, "fine-tuning asks for one signature");
  await page.locator("#me").click();
  await says(page, "Your Varial wallet");
  await picture(page, "wallet");

  // An ad has a picture, so its transaction is too large for Varial. The wallet signs only the permission.
  await page.goto(new URL("owner.html", url).href);
  await page.getByRole("link", { name: "Create an ad space" }).click(slow);
  await page.locator("#save:enabled").waitFor(slow);
  await page.locator("#name").fill("example.com/wallet");
  await page.locator("#hold").fill("0");
  await page.locator("#which").selectOption({ label: "No alcohol" });
  await page.locator("#listed").uncheck();
  await press(page, "Create the ad space");
  await says(page, "Your ad space is ready.");
  const space = new URL(await page.locator("#page").getAttribute("href"), url).href;
  await page.goto(space);
  const offer = async (name) => {
    await page.getByRole("radio", { name }).click(slow);
    await page.locator("#offer:enabled").click(slow);
    const answer = await page.locator(".verdict h3").textContent(slow);
    await page.locator("#link:enabled").waitFor(slow);
    return answer;
  };
  assert.equal(await offer("Lemonade"), "Accepted");
  assert.equal(await offer("Iced coffee"), "Not sure");
  assert.equal(state.signed, 5, "each ad asks for one signature");
  await page.goto(new URL("owner.html#1", url).href);
  await press(page, "Yes, put it up");
  await says(page, "No ads are waiting");
  assert.equal(state.signed, 6, "saying yes asks for one signature");
}

try {
  await Promise.all([guest(), wallet()]);
  assert.deepEqual(failures, []);
  console.log("Guests and wallets can connect, and fine-tuning and each ad ask for one signature.");
} catch (error) {
  for (const [i, page] of browser.contexts().flatMap((c) => c.pages()).entries()) if (folder) await page.screenshot({ path: `${folder}/failed-${i}.png` });
  throw error;
} finally {
  await browser.close();
}
