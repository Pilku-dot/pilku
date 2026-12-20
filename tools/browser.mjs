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
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  const shot = (name) => page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
  const press = (name) => page.getByRole("button", { name }).click({ timeout: 90_000 });
  const heading = (name) => page.getByRole("heading", { name }).waitFor({ timeout: 90_000 });

  await page.goto(url);
  await heading(/What will the provider do/);
  await shot("1-start");
  await press(/Cheat/);
  await heading(/Is it the real thing/);
  await shot("2-delivered");
  await press(/random pixels/);
  await heading(/checked pixels? (is|are) wrong/);
  await shot("3-wrong");
  await press(/every wrong pixel/);
  await shot("4-map");
  await press(/clearest mistake/);
  await press(/Dispute this pixel/);
  await heading(/You got 30 XLM/);
  await shot("5-refunded");
  assert.match(await page.locator("#money-buyer").innerText(), /\+(19\.[5-9]|20\.0)/);

  await press(/another job/);
  await press(/real AI/);
  await press(/random pixels/);
  await heading(/pixels are right/);
  await shot("6-honest");
  await press(/Pay the provider/);
  await heading(/provider got paid/);
  await shot("7-paid");

  await page.setViewportSize({ width: 390, height: 844 });
  await press(/another job/);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide on a phone`);
  await shot("8-phone");
  assert.deepEqual(problems, []);
  console.log("Both stories passed in the browser.");
} finally {
  await browser.close();
}
