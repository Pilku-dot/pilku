// Three parties in real browsers: an owner opens a space, their website shows it with the
// pasted code, and an advertiser takes it.
//   CHROME=<path to chrome> node tools/site.browser.mjs [address] [folder for pictures]
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/", folder] = process.argv.slice(2);
const slow = { timeout: 60000 };
const failures = [];
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const person = async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 }, permissions: ["clipboard-read", "clipboard-write"] });
  // Pictures arrive slowly, as they do on the real web.
  await context.route("**/samples/*", async (route) => {
    await new Promise((done) => setTimeout(done, 1000));
    await route.continue();
  });
  context.on("weberror", (e) => failures.push(e.error().message));
  return context.newPage();
};
const picture = (page, name) => folder && page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
const press = (page, name) => page.getByRole("button", { name, exact: true }).click();
const says = (page, text) => page.getByText(text).first().waitFor(slow);

// The owner's website is another server that knows nothing about Pilku except the pasted code.
let pasted = "";
const website = createServer((_, reply) => reply.setHeader("content-type", "text/html").end(`<!doctype html><title>My site</title><h1>Paper boats</h1>${pasted}`));
await new Promise((done) => website.listen(0, done));
const address = `http://localhost:${website.address().port}/`;

try {
  const [owner, advertiser, visitor] = await Promise.all([person(), person(), person()]);

  // The home page leads to the owner's page.
  await owner.goto(url);
  await picture(owner, "home");
  await owner.getByRole("link", { name: "Open your ad space" }).click();
  await press(owner, "Use a test account");
  await owner.locator("#name").fill("Paper Boats");
  await picture(owner, "owner-new");
  await press(owner, "Open my ad space");
  await says(owner, "Your ad space is open.");
  await press(owner, "Copy the code");
  pasted = await owner.evaluate(() => navigator.clipboard.readText());
  assert.match(pasted, /^<iframe src=".*embed.html\?owner=G[A-Z2-7]{55}"/);

  // The website shows a free space. "Advertise here" leads to the advertiser page.
  await visitor.goto(address);
  const frame = visitor.frameLocator("iframe");
  await frame.getByText("This ad space is free").waitFor(slow);
  await advertiser.goto(await frame.getByText("Advertise here").getAttribute("href").then((href) => new URL(href, url).href));
  await says(advertiser, "Advertise on Paper Boats");
  await press(advertiser, "Use a test account");
  const offer = async (ad, link, answer) => {
    await advertiser.getByRole("radio", { name: ad }).click();
    await advertiser.locator("#link").fill(link);
    await press(advertiser, "Offer this ad");
    await advertiser.locator(".verdict h3", { hasText: answer }).waitFor(slow);
    await advertiser.waitForFunction(() => !document.querySelector("#link").disabled, null, slow);
  };
  await offer("Beer", "https://example.com/beer", "Refused");
  await offer("Iced coffee", "https://example.com/coffee", "Not sure");
  await picture(advertiser, "advertiser-waits");
  await press(advertiser, "Take my money back");
  await says(advertiser, "came back to you");
  await offer("Iced coffee", "https://example.com/coffee", "Not sure");
  await offer("Lemonade", "https://example.com/lemonade", "Accepted");
  await picture(advertiser, "advertiser-accepted");
  assert.ok(await advertiser.locator("#offer").isDisabled(), "the ad has guaranteed time");

  // Their ad is on the website, with its link.
  await visitor.reload();
  await frame.locator("#ad canvas").waitFor(slow);
  assert.equal(await frame.locator("#ad").getAttribute("href"), "https://example.com/lemonade");
  await picture(visitor, "website");

  // The owner frees the space and says yes to the coffee.
  await owner.reload();
  await says(owner, "Someone offers");
  assert.equal(await owner.locator("#name").inputValue(), "Paper Boats");
  assert.ok(await owner.getByRole("button", { name: "Yes, put it up" }).isDisabled());
  await picture(owner, "owner-waiting");
  await press(owner, "Take down the current ad");
  await says(owner, "The ad is down.");
  await press(owner, "Yes, put it up");
  await says(owner, "The ad is up, and you were paid.");
  await visitor.reload();
  await visitor.waitForFunction(() => true);
  await frame.locator('#ad[href="https://example.com/coffee"]').waitFor(slow);

  // New terms: the owner decides on everything, with no guaranteed time.
  await owner.locator("#hold").fill("0");
  await owner.getByRole("radio", { name: "I decide on every ad." }).check();
  await press(owner, "Save the terms");
  await says(owner, "Saved.");

  // A link without a space, and a small screen.
  await visitor.goto(new URL("space.html", url).href);
  await says(visitor, "This link has no ad space in it.");
  for (const [page, name] of [[owner, "owner"], [advertiser, "advertiser"]]) {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
    await picture(page, `phone-${name}`);
  }
  await owner.goto(url);
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "home");
  await picture(owner, "phone-home");
  assert.deepEqual(failures, []);
  console.log("Owner, website and advertiser work together.");
} catch (error) {
  for (const [i, context] of browser.contexts().entries()) await context.pages()[0].screenshot({ path: `${folder ?? "."}/failed-${i}.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
  website.close();
}
