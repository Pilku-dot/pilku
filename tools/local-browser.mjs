// Exercise the production page with every external request intercepted.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { honest, input, model } from "./fixtures.mjs";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const url = process.argv[2] || "http://localhost:4173/";
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.message));
  let requests = 0,
    offline = false;
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    requests++;
    return offline
      ? route.abort("internetdisconnected")
      : route.fulfill({ status: 429, headers: { "Access-Control-Allow-Origin": "*" } });
  });
  await page.goto(url);
  const click = (name) => page.getByRole("button", { name }).click({ timeout: 8000 });
  const step = page.locator("#step");
  await step.getByText(/What did the provider deliver/).waitFor();
  assert.match(await step.innerText(), /Choose a scenario to try/);
  assert.deepEqual(await step.locator(".choices button").allTextContents(), [
    "A basic resize instead of the agreed AI",
    "The agreed AI enlargement",
    "No photos",
  ]);
  const wall = page.locator("#wall");
  assert.ok(await wall.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0));
  assert.equal(await wall.evaluate((el) => el.firstChild.offsetTop === el.lastChild.offsetTop), true);
  await click(/^Photo 1$/);
  assert.equal(await wall.evaluate((el) => el.scrollLeft), 0);
  await click(/^Photo 20$/);
  assert.match(await page.locator("#caption").innerText(), /Photo 20 of 20/);
  await click(/Use one photo/);
  assert.equal(await page.locator("#wall").isVisible(), false);
  const sample = await page.locator("#photo").screenshot();
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "sample.png", mimeType: "image/png", buffer: sample });
  await step.getByText("Private preview").waitFor({ timeout: 10000 });
  await click("Compare basic resize");
  await click("See AI enlargement");
  assert.equal(requests, 0);
  await click("Back to sample photos");
  // Execute the shipped WebAssembly in Chromium. Compare every byte.
  const encoded = await page.evaluate(
    async ({ wasm, model, input }) => {
      const bytes = (s) => Uint8Array.from(atob(s), (x) => x.charCodeAt(0));
      const { instance } = await WebAssembly.instantiate(bytes(wasm));
      const e = instance.exports;
      const mem = new Uint8Array(e.memory.buffer);
      mem.set(bytes(model), e.MODEL.value);
      mem.set(bytes(input), e.INPUT.value);
      e.run();
      const hash = await crypto.subtle.digest(
        "SHA-256",
        mem.slice(e.OUTPUT.value, e.OUTPUT.value + 672 * 672),
      );
      return Array.from(new Uint8Array(hash));
    },
    {
      wasm: readFileSync(new URL("../web/src/provider.wasm", import.meta.url)).toString("base64"),
      model: Buffer.from(model).toString("base64"),
      input: Buffer.from(input.pixels).toString("base64"),
    },
  );
  const digest = await crypto.subtle.digest("SHA-256", honest.pixels);
  assert.deepEqual(encoded, Array.from(new Uint8Array(digest)));
  await click(/A basic resize instead of the agreed AI/);
  await step.getByText(/faucet is busy/).waitFor({ timeout: 5000 });
  offline = true;
  await click("Try again");
  await step.getByText(/reach the test network/).waitFor({ timeout: 5000 });
  await click("Back to sample photos");
  assert.equal(await page.locator("#wall button").count(), 20);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(failures, []);
  console.log(
    "Private preview, 451584 reference pixels, busy faucet, offline retry and mobile layout passed.",
  );
} finally {
  await browser.close();
}
