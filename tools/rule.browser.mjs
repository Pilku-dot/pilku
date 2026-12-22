// Someone adds a rule of their own, tries it and uses it in an ad space, in a real browser.
//   CHROME=<path to chrome> node tools/rule.browser.mjs [address] [folder for pictures] [ai.bin ai.json]
// Without files it adds "Only alcohol", the first AI with its last layer turned around.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/", folder, bin, json] = process.argv.slice(2);
const slow = { timeout: 60000 };
let files = [bin, json];
let [name, beer, lemonade] = ["Only alcohol", "Accepted", "Refused"];
if (bin) [name, beer, lemonade] = [JSON.parse(readFileSync(json)).name, null, null];
else {
  const ai = Buffer.from(readFileSync(new URL("../model/model.bin", import.meta.url)));
  const last = ai.length - 192 - 4;
  ai.writeInt32LE(-ai.readInt32LE(last), last);
  for (let i = last + 4; i < ai.length; i++) ai.writeInt8(-ai.readInt8(i), i);
  const about = JSON.stringify({ name, low: -12390, high: 56669 });
  files = [
    { name: "ai.bin", mimeType: "application/octet-stream", buffer: ai },
    { name: "ai.json", mimeType: "application/json", buffer: Buffer.from(about) },
  ];
}

const failures = [];
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
context.on("weberror", (e) => failures.push(e.error().message));
const page = await context.newPage();
const picture = (title) => folder && page.screenshot({ path: `${folder}/${title}.png`, fullPage: true });
const press = (title) => page.getByRole("button", { name: title, exact: true }).click();
const says = (text) => page.getByText(text).first().waitFor(slow);
const ask = async (ad) => {
  await page.getByRole("radio", { name: ad }).click();
  await press("Ask the AI");
  const answer = page.locator(".verdict h3");
  await answer.waitFor(slow);
  return answer.innerText();
};

try {
  await page.goto(url);
  await page.getByRole("link", { name: "Make your own rule" }).click();

  // The rule that is already there needs no account to try.
  assert.equal(await ask("Beer"), "Refused");
  // The AI that owners teach is in the list of rules, but it can't decide alone.
  await page.locator("#rules li", { hasText: "The AI that owners teach" }).waitFor(slow);
  assert.equal(await page.locator("#number option", { hasText: "General" }).count(), 0);

  await press("Try as a guest");
  await page.locator("#files").waitFor(slow);
  // A file of the wrong size never reaches the contract.
  await page.locator("#files").setInputFiles([{ name: "ai.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(9) }, { name: "ai.json", mimeType: "application/json", buffer: Buffer.from("{}") }]);
  await press("Add the rule");
  await says("The contract needs exactly 149,604");
  await page.locator("#files").setInputFiles(files);
  await press("Add the rule");
  await says(`“${name}” is in the contract.`);
  const number = await page.locator("#number").inputValue();
  assert.ok(Number(number) > 1);
  for (const [ad, expected] of [["Beer", beer], ["Lemonade", lemonade]]) {
    const answer = await ask(ad);
    if (expected) assert.equal(answer, expected);
    console.log(`${name}: ${ad} ${answer}`);
  }
  await picture("rule-added");

  // The ad space uses it, and advertisers see its name.
  await page.getByRole("link", { name: "Use it in my ad space" }).click();
  await page.locator("#other:checked").waitFor(slow);
  assert.equal(await page.locator("#number").inputValue(), number);
  await page.locator("#name").fill("Cellar Notes");
  await press("Open my ad space");
  await says("Your ad space is open.");
  await picture("rule-owner");
  await page.reload();
  await page.locator("#other:checked").waitFor(slow);
  assert.equal(await page.locator("#number").inputValue(), number);
  await page.goto(new URL(await page.locator("#page").getAttribute("href"), page.url()).href);
  await says(`The rule here is “${name}”.`);
  for (const [ad, expected] of [["Lemonade", lemonade], ["Beer", beer]]) {
    if (!expected) continue;
    await page.getByRole("radio", { name: ad }).click();
    await page.locator("#link").fill("https://example.com/ad");
    await press("Offer this ad");
    await page.locator(".verdict h3", { hasText: expected }).waitFor(slow);
    await page.waitForFunction(() => !document.querySelector("#link").disabled, null, slow);
  }
  await picture("rule-advertiser");

  // Anyone can renew it, and a small screen.
  await page.goto(new URL("rule.html", url).href);
  await page.getByRole("button", { name: `Renew ${name}`, exact: true }).last().click(slow);
  await says(`“${name}” is stored for 30 days from today.`);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "small screen");
  await picture("phone-rule");
  assert.deepEqual(failures, []);
  console.log("A rule of your own works.");
} catch (error) {
  await page.screenshot({ path: `${folder ?? "."}/failed-rule.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
