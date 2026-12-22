// An owner teaches the contract in a real browser, uses it in an ad space, and an advertiser
// meets what the owner taught.
//   CHROME=<path to chrome> node tools/teach.browser.mjs [address] [folder for pictures]
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { chromium } = createRequire(new URL("../web/package.json", import.meta.url))("playwright-core");
const [url = "http://localhost:4173/", folder] = process.argv.slice(2);
const slow = { timeout: 60000 };
const failures = [];
const browser = await chromium.launch({ executablePath: process.env.CHROME });
const person = async () => {
  const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
  context.on("weberror", (e) => failures.push(e.error().message));
  return context.newPage();
};
const picture = (page, name) => folder && page.screenshot({ path: `${folder}/${name}.png`, fullPage: true });
const press = (page, name) => page.getByRole("button", { name, exact: true }).click(slow);
const says = (page, text) => page.getByText(text).first().waitFor(slow);
const flower = (name) => new URL(`../web/public/samples/flowers/${name}.webp`, import.meta.url).pathname;

try {
  const [owner, advertiser] = await Promise.all([person(), person()]);

  // Teaching needs an account and enough examples.
  await owner.goto(new URL("teach.html", url).href);
  await press(owner, "Use sample pictures for a website about flowers");
  await says(owner, "These are 20 sample pictures.");
  const teach = owner.getByRole("button", { name: "Teach the contract" });
  assert.ok(await teach.isDisabled(), "there is no account yet");
  await press(owner, "Try as a guest");
  await owner.locator("#connect").waitFor({ ...slow, state: "hidden" });
  await owner.getByRole("button", { name: "Remove example 10, these don’t" }).click(slow);
  assert.equal(await owner.locator("#other canvas").count(), 9);
  await owner.locator("#teach:enabled").waitFor(slow);
  await picture(owner, "teach-examples");
  await teach.click();
  await says(owner, "The contract learned from 19 pictures.");
  await says(owner, "The contract has learned from 10 that fit and 9 that don’t.");

  // Pictures it has never seen.
  const answers = {};
  for (const name of ["Gerberas", "Orange dahlia", "Red dahlia", "Hamburger", "Chair", "Watch"]) {
    await owner.getByRole("radio", { name }).click(slow);
    await press(owner, "Ask the contract");
    answers[name] = await owner.locator(".verdict h3").textContent(slow);
    await owner.locator("#ask:enabled").waitFor(slow);
    if (name === "Orange dahlia") await picture(owner, "teach-asked");
  }
  console.log(answers);
  assert.equal(answers["Red dahlia"], "Accepted");
  assert.equal(answers.Chair, "Refused");
  assert.equal(answers["Orange dahlia"], "Not sure");

  // The ad space uses it.
  await owner.getByRole("link", { name: "Use it in my ad space" }).click();
  await owner.locator("#taught:checked").waitFor(slow);
  await owner.locator("#name").fill("Garden Notes");
  await owner.locator("#hold").fill("0");
  await press(owner, "Open my ad space");
  await says(owner, "Your ad space is open.");
  await advertiser.goto(new URL(await owner.locator("#page").getAttribute("href"), url).href);
  await says(advertiser, "The owner taught a contract which ads fit this website.");
  await press(advertiser, "Try as a guest");
  await advertiser.locator("#offer:enabled").waitFor(slow);
  const offer = async (file) => {
    await advertiser.locator("#file").setInputFiles(file);
    await advertiser.getByRole("radio", { name: "Your ad" }).waitFor(slow);
    await advertiser.locator("#link").fill("https://example.com/");
    await press(advertiser, "Offer this ad");
    const answer = await advertiser.locator(".verdict h3").textContent(slow);
    await advertiser.locator("#link:enabled").waitFor(slow);
    return answer;
  };
  assert.equal(await offer(flower("try-5")), "Refused");
  assert.equal(await offer(flower("try-3")), "Accepted");
  await picture(advertiser, "teach-advertiser");

  // An answer from the owner is one more lesson.
  assert.equal(await offer(flower("try-2")), "Not sure");
  await owner.reload();
  await says(owner, "Someone offers");
  await picture(owner, "teach-owner");
  await press(owner, "Yes, put it up");
  await says(owner, "The contract learned from your answer.");
  await says(owner, "learned from 11 that fit and 9");

  // Start again, and a small screen.
  await owner.goto(new URL("teach.html", url).href);
  await press(owner, "Forget everything");
  await says(owner, "The contract forgot what you taught it.");
  await owner.locator("#learned").waitFor({ state: "hidden" });
  await press(owner, "Use sample pictures for a website about flowers");
  await says(owner, "These are 20 sample pictures.");
  await owner.setViewportSize({ width: 390, height: 844 });
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "phone");
  await picture(owner, "phone-teach");
  assert.deepEqual(failures, []);
  console.log("An owner taught the contract and used it.");
} catch (error) {
  for (const [i, context] of browser.contexts().entries()) await context.pages()[0].screenshot({ path: `${folder ?? "."}/failed-${i}.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
