// Plays all three paths in a real browser against the test network and saves screenshots.
// Usage: CHROME=/path/to/chrome node tools/browser.mjs [url] [screenshot folder]
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/", folder = "screenshots"] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const problems = [];
  page.on("console", (m) => {
    if (m.type() === "warning") console.warn(m.text().slice(0, 200));
  });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  const shot = (name) => (
    console.log(name),
    page.screenshot({ path: `${folder}/${name}.png`, fullPage: true })
  );
  const press = (name) => page.getByRole("button", { name }).click({ timeout: 90_000 });
  const heading = (name) => page.getByRole("heading", { name }).waitFor({ timeout: 90_000 });
  const timing = page.locator("#step .timing");
  const duration = String.raw`(?:under 1 ms|about \d+(?:\.\d+)? (?:ms|s))`;
  const checkTime = `Checking 10 random pixels took ${duration}\\.`;
  const comparison = new RegExp(`^On this device, enlarging 20 photos took ${duration}\\. ${checkTime}$`);
  const phone = async (name) => {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await shot(name);
    await page.setViewportSize({ width: 1366, height: 768 });
  };

  await page.goto(url);
  await heading(/What did the provider deliver/);
  assert.equal(await page.locator("h1").innerText(), "Check AI photo work without redoing it");
  await shot("1-start");
  await page.evaluate(() => {
    const step = document.getElementById("step");
    window.stages = new Set();
    new MutationObserver(() => {
      const label = step.querySelector("strong")?.textContent;
      if (label?.startsWith("Step ")) window.stages.add(label);
    }).observe(step, { childList: true });
  });
  await press(/A basic resize instead of the agreed AI/);
  await heading(/Review the delivery/);
  assert.deepEqual(await page.evaluate(() => [...window.stages]), [1, 2, 3, 4].map((n) => `Step ${n} of 4`));
  const job = await page.locator("#edge-right").innerText();
  await page.reload();
  await heading(/Review the delivery/);
  assert.equal(await page.locator("#edge-right").innerText(), job);
  assert.equal(await page.locator("#wall button").count(), 20);
  await shot("2-delivered");
  await press(/random pixels/);
  await heading(/pixels? differed from the model/);
  assert.match(await timing.innerText(), new RegExp(`^${checkTime}$`));
  await shot("3-wrong");
  await phone("3-wrong-phone");
  assert.equal(await page.locator("#wall [data-result]").count(), 10);
  assert.equal(await page.locator("#wall [aria-pressed=true]").getAttribute("data-result"), "wrong");
  await press(/Show differences/);
  await page.locator("#marks.on-map").waitFor();
  await shot("4-map");
  await press(/largest difference/);
  await page.locator("#marks:not(.on-map)").waitFor();
  await press(/Dispute this pixel/);
  await heading(/Shop received 30 test XLM/);
  assert.match(
    await page.locator("#loupe").innerText(),
    /The contract calculated \d+ from the original photo/,
  );
  assert.match(await page.locator("#step").innerText(), /recalculated one pixel/);
  assert.match(await page.locator("#step").innerText(), /running the AI on all 20 photos/);
  await shot("5-refunded");
  assert.match(await page.locator("#money-buyer").innerText(), /\+(19\.[0-9]|20\.0)/);

  await press(/another order/);
  await press(/The agreed AI enlargement/);
  await heading(/Review the delivery/);
  await page.reload();
  await heading(/Review the delivery/);
  await press(/random pixels/);
  await heading(/10 pixels matched the model/);
  assert.match(await timing.innerText(), comparison);
  await shot("6-honest");
  await press(/Check 10 more/);
  await heading(/20 pixels matched the model/);
  assert.match(await timing.innerText(), comparison);
  await phone("6-honest-phone");
  await press(/Pay the provider/);
  await heading(/Payment sent to the provider/);
  await shot("7-paid");

  await page.setViewportSize({ width: 390, height: 844 });
  await press(/another order/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide on a phone`);
  await shot("8-phone");
  await press(/No photos/);
  await heading(/No photos received/);
  const missing = await page.locator("#edge-right").innerText();
  await press(/Request a row/);
  await heading(/Payment paused/);
  const links = () => page.locator("#log a").evaluateAll((nodes) => nodes.map((a) => a.href));
  const claim = page.getByRole("button", { name: /Claim 30 test XLM/ });
  assert.ok(await claim.isDisabled());
  const countdown = page.getByText(/\d+ s left to reply/);
  await countdown.waitFor();
  assert.ok(parseInt(await countdown.innerText(), 10) <= 30);
  const receipts = await links();
  assert.equal(receipts.length, 3);
  await shot("9-waiting");
  await page.reload();
  await heading(/Payment paused/);
  assert.equal(await page.locator("#edge-right").innerText(), missing);
  assert.deepEqual(await links(), receipts);
  await press(/Claim 30 test XLM/);
  await heading(/Shop received 30 test XLM/);
  const all = await links();
  assert.equal(new Set(all).size, 4);
  for (const href of all)
    assert.match(href, /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/);
  assert.match(await page.locator("#step").innerText(), /never sent the row/);
  assert.equal(await page.locator("#money-held").innerText(), "0");
  assert.match(await page.locator("#money-buyer").innerText(), /\+(19\.[0-9]|20\.0)/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot("10-timeout");
  assert.deepEqual(problems, []);
  console.log("All three paths passed in the browser.");
} finally {
  await browser.close();
}
