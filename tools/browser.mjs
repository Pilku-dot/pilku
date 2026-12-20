// Plays both stories in a real browser against the test network and saves screenshots.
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

  await page.goto(url);
  await heading(/Choose a delivery/);
  assert.equal(await page.locator("h1").innerText(), "One wrong pixel gets your money back.");
  await shot("1-start");
  await press(/Provider cheats with a basic resize/);
  await heading(/Review the delivery/);
  const job = await page.locator("#edge-right").innerText();
  await page.reload();
  await heading(/Review the delivery/);
  assert.equal(await page.locator("#edge-right").innerText(), job);
  assert.equal(await page.locator("#wall button").count(), 20);
  await shot("2-delivered");
  await press(/random pixels/);
  await heading(/pixels? differed from the model/);
  await shot("3-wrong");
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
  assert.match(await page.locator("#step").innerText(), /recalculated just one pixel/);
  await shot("5-refunded");
  assert.match(await page.locator("#money-buyer").innerText(), /\+(19\.[0-9]|20\.0)/);

  await press(/another order/);
  await press(/Provider uses the agreed AI/);
  await press(/random pixels/);
  await heading(/pixels matched the model/);
  await shot("6-honest");
  await press(/Pay the provider/);
  await heading(/Payment sent to the provider/);
  await shot("7-paid");

  await page.setViewportSize({ width: 390, height: 844 });
  await press(/another order/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide on a phone`);
  await shot("8-phone");
  assert.deepEqual(problems, []);
  console.log("Both stories passed in the browser.");
} finally {
  await browser.close();
}
