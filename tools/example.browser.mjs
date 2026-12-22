// Walks through the example page in a real browser.
//   CHROME=<path to chrome> node tools/example.browser.mjs [address] [folder for pictures]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/example.html", folder] = process.argv.slice(2);
const sample = (name) => fileURLToPath(new URL(`../web/public/samples/${name}.png`, import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const slow = { timeout: 60000 };
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 860 } });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("console", (m) => m.type() === "error" && failures.push(m.text()));
  const picture = (name) => folder && page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const money = async () => Promise.all(["buyer", "held", "owner"].map(async (id) => Number((await page.locator(`#money-${id}`).innerText()).replace(",", ""))));
  const settled = () => page.waitForFunction(() => !document.querySelector("#offer").disabled, null, slow);
  const offer = async (ad, title) => {
    if (ad) await page.getByRole("radio", { name: ad }).click();
    await button("Offer this ad").click();
    await page.locator(".verdict h3", { hasText: title }).waitFor(slow);
    await settled();
  };
  const shown = () => page.evaluate(() => document.querySelector("#ad canvas")?.toDataURL() ?? null);
  const same = (name) => page.evaluate((i) => document.querySelector("#ad canvas").toDataURL() === document.querySelectorAll("#ads canvas")[i].toDataURL(), name);

  await page.goto(url);
  await page.locator("#money-owner", { hasText: /\d/ }).waitFor(slow);
  await picture("1-start");
  const before = await money();

  await offer("Beer", "Refused");
  await picture("2-beer");
  assert.equal(await shown(), null);
  assert.equal((await money())[2], before[2]);

  await offer("Lemonade", "Accepted");
  await picture("3-lemonade");
  assert.ok(await same(0));
  const paid = await money();
  assert.ok(paid[2] > before[2] + 5 && paid[1] === 0);

  await offer("Iced coffee", "Not sure");
  await picture("4-coffee");
  assert.ok(await same(0));
  const held = await money();
  assert.ok(held[1] > 40 && held[2] === paid[2]);
  await button("No, send the money back").click();
  await page.getByText("No ads are waiting").waitFor(slow);
  assert.equal((await money())[1], 0);
  await settled();

  await offer("Iced coffee", "Not sure");
  await button("Yes, put it up").click();
  await page.getByText("No ads are waiting").waitFor(slow);
  assert.ok(await same(2));
  await settled();

  await page.getByRole("checkbox").uncheck();
  await page.getByText("The owner turned the AI off").waitFor(slow);
  await settled();
  await offer("Beer", "Waiting for the owner");
  await page.getByRole("checkbox").check();
  await page.getByText("The owner turned the AI on").waitFor(slow);
  await settled();

  await page.locator("#file").setInputFiles(sample("beer"));
  await page.getByRole("radio", { name: "Your ad" }).waitFor();
  await offer(null, "Refused");
  await page.locator("#file").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("not a picture") });
  await page.getByText("Couldn’t open that picture").waitFor();

  const last = await shown();
  await page.reload();
  await page.locator("#ad canvas").waitFor(slow);
  assert.equal(await shown(), last);
  await settled();
  await button("Take down the current ad").click();
  await page.getByText("This ad space is free").waitFor(slow);
  await settled();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await picture("5-phone");
  assert.deepEqual(failures, []);
  console.log("Everything on the page works.");
} finally {
  await browser.close();
}
