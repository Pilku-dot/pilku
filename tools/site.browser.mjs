// Three parties in real browsers: an owner opens two spaces, their website shows it with the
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
  await owner.getByRole("link", { name: "Create an ad space" }).click();
  await press(owner, "Try as a guest");
  for (const bad of ["Paper Boats", "http://boats.example.com", "javascript:alert(1)", "boats.com@example.com", `example.com/${"boats".repeat(12)}`]) {
    await owner.locator("#name").fill(bad);
    await press(owner, "Create the ad space");
    await says(owner, /That website’s address doesn’t work\.|That address is too long\./);
  }
  await says(owner, "That address is too long.");
  await owner.locator("#name").fill("https://pilku.vercel.app/boats");
  await picture(owner, "owner-new");
  await press(owner, "Create the ad space");
  await says(owner, "Your ad space is ready.");
  await press(owner, "Copy the code");
  pasted = await owner.evaluate(() => navigator.clipboard.readText());
  assert.match(pasted, /^<iframe src=".*embed.html\?owner=G[A-Z2-7]{55}&space=1"/);

  // The website shows a free space. "Advertise here" leads to the advertiser page.
  await visitor.goto(address);
  const frame = visitor.frameLocator("iframe");
  await frame.getByText("This ad space is free").waitFor(slow);
  const page = new URL(await frame.getByText("Advertise here").getAttribute("href"), url).href;

  // Someone with another account finds it in the list of all spaces, without that link.
  const listed = (who) => who.locator("#every li").filter({ has: who.locator(`a[href$="${new URL(page).search}"]`) });
  await advertiser.goto(new URL("owner.html", url).href);
  await listed(advertiser).waitFor(slow);
  assert.match(await listed(advertiser).textContent(), /^pilku\.vercel\.app\/boatsFree, for .* test XLM nowAI: No alcohol\. Owner: G/);
  await press(advertiser, "Try as a guest");
  await says(advertiser, "You don’t have any yet.");
  await picture(advertiser, "all-spaces");
  await listed(advertiser).getByRole("link", { name: "Buy it" }).click();
  assert.equal(advertiser.url(), page);
  await says(advertiser, "Advertise on pilku.vercel.app/boats");
  assert.equal(await advertiser.locator("#rule a").getAttribute("href"), "https://pilku.vercel.app/boats");
  const offer = async (ad, link, answer) => {
    await advertiser.getByRole("radio", { name: ad }).click();
    await advertiser.locator("#link").fill(link);
    await press(advertiser, "Offer this ad");
    await advertiser.locator(".verdict h3", { hasText: answer }).waitFor(slow);
    await advertiser.waitForFunction(() => !document.querySelector("#link").disabled, null, slow);
  };
  await press(advertiser, "Offer this ad");
  await says(advertiser, "Choose a picture first.");
  await advertiser.getByRole("radio", { name: "Beer" }).click();
  for (const bad of ["http://example.com", "javascript:alert(1)", "hello"]) {
    await advertiser.locator("#link").fill(bad);
    await press(advertiser, "Offer this ad");
    await says(advertiser, "That website’s address doesn’t work.");
    await advertiser.getByRole("radio", { name: "Beer" }).click(); // Takes the message away.
  }
  await offer("Beer", "", "Refused");
  await offer("Iced coffee", "", "Not sure");
  await picture(advertiser, "advertiser-waits");
  await press(advertiser, "Take my money back");
  await says(advertiser, "came back to you");
  await offer("Iced coffee", "example.com/coffee", "Not sure");
  await offer("Lemonade", "https://example.com/lemonade", "Accepted");
  await picture(advertiser, "advertiser-accepted");
  assert.ok(await advertiser.locator("#offer").isDisabled(), "the ad has guaranteed time");

  // Their ad is on the website, with its link.
  await visitor.reload();
  await frame.locator("#ad canvas").waitFor(slow);
  assert.equal(await frame.locator("#ad").getAttribute("href"), "https://example.com/lemonade");
  await picture(visitor, "website");

  // The list shows both: a second space has its own terms, and no ad.
  await owner.getByRole("link", { name: "Back to ad spaces" }).click();
  await owner.locator("#spaces canvas").waitFor(slow);
  await says(owner, "1 ad waits for you");
  await owner.getByRole("link", { name: "Create an ad space" }).click();
  await owner.locator("#name").fill("example.com/garden");
  await owner.locator("#top").fill("80");
  await owner.locator("#listed").uncheck();
  await owner.locator("#person").check();
  await press(owner, "Create the ad space");
  await says(owner, "Your ad space is ready.");
  assert.match(owner.url(), /#2$/);
  await owner.getByRole("link", { name: "Back to ad spaces" }).click();
  await owner.locator("#spaces li").nth(1).waitFor(slow);
  await owner.locator("#spaces canvas").waitFor(slow);
  assert.match(await owner.locator("#spaces li").nth(1).innerText(), /example\.com\/garden[\s\S]*You decide/);
  await picture(owner, "owner-list");
  await visitor.goto(await owner.locator("#spaces li").nth(1).getByRole("link").getAttribute("href").then(() => owner.evaluate(() => new URL(document.querySelector("#page").href).href.replace("space.html", "embed.html").replace(/space=\d+$/, "space=2"))));
  await visitor.getByText("This ad space is free").waitFor(slow);

  // The owner frees the first space and says yes to the coffee.
  await owner.locator("#spaces li").first().getByRole("link", { name: "Open" }).click();
  await says(owner, "Someone offers");
  assert.equal(await owner.locator("#name").inputValue(), "pilku.vercel.app/boats");
  assert.ok(await owner.getByRole("button", { name: "Yes, put it up" }).isDisabled());
  await picture(owner, "owner-waiting");
  await press(owner, "Take down the current ad");
  await says(owner, "The ad is down.");
  await press(owner, "Yes, put it up");
  await says(owner, "The ad is up, and you were paid.");
  await visitor.goto(address);
  await frame.locator('#ad[href="https://example.com/coffee"]').waitFor(slow);

  // New terms: the owner decides on everything, with no guaranteed time.
  await owner.locator("#hold").fill("0");
  await owner.locator("#listed").uncheck();
  await owner.locator("#person").check();
  await press(owner, "Save the changes");
  await says(owner, "Saved.");
  await owner.reload();
  await owner.locator("#person:checked").waitFor(slow);
  assert.equal(await owner.locator("#hold").inputValue(), "0");

  // It isn't in the list of all spaces any more, and still works for whoever has the link.
  await advertiser.goto(new URL("owner.html#all", url).href);
  await advertiser.locator("#every li").or(advertiser.getByText("There are none yet.")).first().waitFor(slow);
  assert.equal(await listed(advertiser).count(), 0);
  await advertiser.goto(page);
  await says(advertiser, "Advertise on pilku.vercel.app/boats");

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
