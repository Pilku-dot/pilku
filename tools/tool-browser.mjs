// Orders real enlargements on the test network from honest and cheating providers, and tries common problems.
// Usage: CHROME=/path/to/chrome node tools/tool-browser.mjs [url] [screenshot folder]
import assert from "node:assert/strict";
import { mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/", folder = "screenshots"] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME });

async function visit(name, viewport, cheats) {
  const page = await (await browser.newContext({ viewport })).newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => ["error", "warning"].includes(m.type()) && problems.push(m.text()));
  // The provider decides with one random byte. Fix it, so each visit tests a known case.
  await page.addInitScript((byte) => {
    const real = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = (array) => (array.length === 1 && array.BYTES_PER_ELEMENT === 1 ? array.fill(byte) : real(array));
  }, cheats ? 0 : 255);
  await page.goto(url);
  return {
    page,
    problems,
    shot: (step) => page.screenshot({ path: `${folder}/${name}-${step}.png`, fullPage: true }),
    press: (label) => page.getByRole("button", { name: label }).click({ timeout: 90_000 }),
    // Stop at once if the page reports a problem the test didn't expect.
    async heading(label) {
      const wanted = page.getByRole("heading", { name: label });
      const failed = page.getByRole("heading", { name: /That didn’t work/ });
      await wanted.or(failed).first().waitFor({ timeout: 160_000 });
      if (!(await wanted.isVisible())) throw new Error(`${name}: ${await page.locator("#step").innerText()} ${problems}`);
    },
  };
}

async function finish({ page, problems }) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `page is ${overflow}px too wide`);
  assert.deepEqual(problems, []);
}

async function cheated() {
  const visitor = await visit("cheat", { width: 390, height: 844 }, true);
  const { page, shot, press, heading } = visitor;
  await shot("1-start");
  await press(/sample photo/);
  await heading(/Enlarge to 720 × 480/);
  await shot("2-order");
  const clicked = Date.now();
  await press(/Order for 10 XLM/);
  await heading(/Your photo is ready/);
  console.log(`sample photo delivered in ${((Date.now() - clicked) / 1000).toFixed(1)} s`);
  await shot("3-ready");
  await press(/Check 25/);
  await heading(/of 25 pixels are wrong/);
  await shot("4-wrong");
  await press(/Get my money back/);
  await heading(/You got 30 XLM/);
  await shot("5-refund");
  assert.match(await page.locator("#money-buyer").innerText(), /\+(19\.[5-9]|20\.0)/);
  assert.match(await page.locator("#loupe").innerText(), /The contract also got \d+/);
  await press(/Order again/);
  await heading(/Enlarge to 720 × 480/);
  await finish(visitor);
}

async function honest() {
  const visitor = await visit("honest", { width: 1366, height: 768 }, false);
  const { page, shot, press, heading } = visitor;
  // A color photo that needs six tiles.
  const photo = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 520, height: 390 });
    const context = canvas.getContext("2d");
    const sky = context.createLinearGradient(0, 0, 520, 390);
    sky.addColorStop(0, "#2b6cb0");
    sky.addColorStop(1, "#f6ad55");
    context.fillStyle = sky;
    context.fillRect(0, 0, 520, 390);
    for (let i = 0; i < 60; i++) {
      context.fillStyle = `hsl(${i * 37} 70% 45%)`;
      context.beginPath();
      context.arc((i * 131) % 520, (i * 89) % 390, 6 + (i % 23), 0, 7);
      context.fill();
    }
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#file").setInputFiles({ name: "beads.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64") });
  await heading(/Enlarge to 1,560 × 1,170/);
  await press(/Order for 10 XLM/);
  await heading(/Your photo is ready/);
  await shot("1-ready");
  await press(/Check 25/);
  await heading(/25 of 25 pixels match/);
  await shot("2-match");
  const [file] = await Promise.all([page.waitForEvent("download"), press(/Download photo/)]);
  assert.equal(file.suggestedFilename(), "beads-3x.png");
  await file.saveAs(`${folder}/beads-3x.png`);
  assert.ok(statSync(`${folder}/beads-3x.png`).size > 100_000);
  // The contract only pays after the review time, and the page does it without a click.
  await heading(/The provider got paid/);
  assert.match(await page.locator("#step").innerText(), /had used the AI you paid for/);
  assert.match(await page.locator("#money-provider").innerText(), /\+(9\.[5-9]|10\.0)/);
  await shot("3-paid");
  await finish(visitor);
}

// A file that isn't a photo, a busy faucet, and then the largest size the page accepts.
async function trouble() {
  const visitor = await visit("trouble", { width: 1366, height: 768 }, false);
  const { page, problems, shot, press, heading } = visitor;
  await page.locator("#file").setInputFiles({ name: "notes.png", mimeType: "image/png", buffer: Buffer.from("not a photo") });
  await heading(/That didn’t work/);
  assert.match(await page.locator("#step").innerText(), /isn’t a photo/);
  await press(/Another photo/);
  const faucet = "https://friendbot.stellar.org/**";
  await page.route(faucet, (route) => route.fulfill({ status: 429, headers: { "Access-Control-Allow-Origin": "*" } }));
  const photo = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1600, height: 1600 });
    const context = canvas.getContext("2d");
    for (let i = 0; i < 900; i++) {
      context.fillStyle = `hsl(${i * 47} 60% ${20 + (i % 60)}%)`;
      context.fillRect((i * 373) % 1600, (i * 619) % 1600, 90, 60);
    }
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#file").setInputFiles({ name: "large.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64") });
  await heading(/Enlarge to 3,150 × 3,150/);
  await press(/Order for 10 XLM/);
  await heading(/That didn’t work/);
  assert.match(await page.locator("#step").innerText(), /faucet is busy/);
  await page.unroute(faucet);
  problems.length = 0; // The refused requests above are expected.
  const clicked = Date.now();
  await press(/Try again/);
  await heading(/Your photo is ready/);
  console.log(`largest photo delivered in ${((Date.now() - clicked) / 1000).toFixed(1)} s`);
  await press(/Check 25/);
  await heading(/25 of 25 pixels match/);
  await shot("1-largest");
  await finish(visitor);
}

try {
  await Promise.all([cheated(), honest(), trouble()]);
  console.log("All orders passed in the browser.");
} finally {
  await browser.close();
}
