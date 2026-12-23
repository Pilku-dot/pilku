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
  // The instructions show an example that nobody can fine-tune by mistake.
  await press(owner, "How to use");
  await owner.locator("#example-other img").nth(9).waitFor(slow);
  await picture(owner, "teach-how");
  assert.ok(!(await owner.locator("#teach").isVisible()));
  await press(owner, "Make my own");
  assert.equal(await owner.locator("#form canvas").count(), 0, "the form starts empty");
  const teach = owner.getByRole("button", { name: "Fine-tune", exact: true });
  // Someone without pictures can use the example's. Asking twice doesn't repeat them.
  for (let i = 0; i < 2; i++) {
    await press(owner, "How to use");
    await press(owner, "Just testing? Use these pictures");
    await owner.locator("#other canvas").nth(9).waitFor(slow);
  }
  assert.equal(await owner.locator("#form canvas").count(), 20);
  assert.equal(await owner.locator("#name").inputValue(), "");
  await owner.locator("#name").fill("Flowers");
  assert.ok(await teach.isDisabled(), "there is no account yet");
  await press(owner, "Try as a guest");
  await owner.locator("#connect").waitFor({ ...slow, state: "hidden" });
  await owner.getByRole("button", { name: "Remove picture 10, these don’t" }).click(slow);
  assert.equal(await owner.locator("#other canvas").count(), 9);
  await owner.locator("#teach:enabled").waitFor(slow);
  await picture(owner, "teach-examples");
  await teach.click();
  await says(owner, "“Flowers” is ready.");
  await says(owner, "10 fit, 9 don’t. 30 days left");

  // The pictures are side by side, and the list has the height of one line.
  const [first, second] = await Promise.all([0, 1].map((i) => owner.locator("#try .ads button").nth(i).boundingBox()));
  assert.equal(first.y, second.y);
  assert.ok((await owner.locator("#which").boundingBox()).height < 60);

  // Pictures it has never seen.
  const answers = {};
  for (const name of ["Gerberas", "Orange dahlia", "Red dahlia", "Hamburger", "Chair", "Watch"]) {
    await owner.getByRole("radio", { name }).click(slow);
    await press(owner, "Ask the AI");
    answers[name] = await owner.locator(".verdict h3").textContent(slow);
    await owner.locator("#ask:enabled").waitFor(slow);
    if (name === "Orange dahlia") await picture(owner, "teach-asked");
  }
  console.log(answers);
  assert.equal(answers["Red dahlia"], "Accepted");
  assert.equal(answers.Chair, "Refused");
  assert.equal(answers["Orange dahlia"], "Not sure");

  // The ad space uses it.
  await owner.getByRole("link", { name: "Use it", exact: true }).click();
  await owner.locator("#save:enabled").waitFor(slow);
  assert.equal(await owner.locator("#which").evaluate((list) => list.selectedOptions[0].text), "Flowers");
  await owner.locator("#name").fill("example.com/garden");
  await owner.locator("#hold").fill("0");
  await owner.locator("#listed").uncheck();
  await press(owner, "Create the ad space");
  await says(owner, "Your ad space is ready.");
  await advertiser.goto(new URL(await owner.locator("#page").getAttribute("href"), url).href);
  await says(advertiser, "The owner taught an AI which ads fit this website.");
  await press(advertiser, "Try as a guest");
  await advertiser.locator("#offer:enabled").waitFor(slow);
  const offer = async (file, site = "") => {
    await advertiser.locator("#file").setInputFiles(file);
    await advertiser.getByRole("radio", { name: "Your ad" }).waitFor(slow);
    await advertiser.locator("#link").fill(site);
    await press(advertiser, "Offer this ad");
    const answer = await advertiser.locator(".verdict h3").textContent(slow);
    await advertiser.locator("#link:enabled").waitFor(slow);
    return answer;
  };
  assert.equal(await offer(flower("try-5"), "https://example.com/"), "Refused");
  assert.equal(await offer(flower("try-3")), "Accepted");
  await picture(advertiser, "teach-advertiser");

  // The ad has no website, so on the owner's page a click does nothing.
  const frame = await advertiser.context().newPage();
  await frame.goto(advertiser.url().replace("space.html", "embed.html"));
  await frame.locator("#ad canvas").waitFor(slow);
  assert.equal(await frame.locator("#ad").getAttribute("href"), null);
  await frame.close();

  // An answer from the owner is one more lesson.
  assert.equal(await offer(flower("try-2")), "Not sure");
  await owner.reload();
  await says(owner, "Someone offers");
  await says(owner, "It has no website, so a click does nothing.");
  await picture(owner, "teach-owner");
  await press(owner, "Yes, put it up");
  await says(owner, "The AI learned from your answer.");
  await says(owner, "learned from 11 that fit and 9");

  // A second fine-tuning, the other way around, doesn't touch the first one. Then renew the first.
  await owner.goto(new URL("teach.html", url).href);
  await says(owner, "11 fit, 9 don’t.");
  await owner.locator("#name").fill("Not flowers");
  for (const [side, from] of [["fits", "other"], ["other", "fits"]]) {
    await owner.locator(`#${side} .own`).click();
    await owner.locator("#files").setInputFiles(Array.from({ length: 5 }, (_, i) => flower(`${from}-${i + 1}`)));
    await owner.locator(`#${side} canvas`).nth(4).waitFor(slow);
  }
  await teach.click(slow);
  await says(owner, "“Not flowers” is ready.");
  const about = async (name, picture) => {
    await owner.locator("#which").selectOption({ label: name });
    await owner.getByRole("radio", { name: picture }).click(slow);
    await press(owner, "Ask the AI");
    const answer = await owner.locator(".verdict h3").textContent(slow);
    await owner.locator("#ask:enabled").waitFor(slow);
    return answer;
  };
  assert.equal(await about("Not flowers", "Red dahlia"), "Refused");
  assert.equal(await about("Flowers", "Red dahlia"), "Accepted");
  await press(owner, "Renew Flowers");
  await owner.getByText("Renewing").waitFor(slow);
  await owner.getByText("Renewing").waitFor({ ...slow, state: "detached" });
  assert.equal(await owner.locator("#tuned .error").count(), 0);
  await picture(owner, "teach-two");
  await owner.setViewportSize({ width: 390, height: 844 });
  assert.ok(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "phone");
  await picture(owner, "phone-teach");

  // The text for a coding agent has the account and the number of the fine-tuning.
  await owner.goto(new URL("inbox.html", url).href);
  await owner.locator("#copy:enabled").waitFor(slow);
  await owner.locator("#which").selectOption({ label: "Flowers" });
  assert.match(await owner.locator("#prompt").innerText(), /My account: G[A-Z2-7]{55}\nMy fine-tuning in Pilku: number 1, "Flowers"/);
  assert.deepEqual(failures, []);
  console.log("An owner fine-tuned the AI and used it.");
} catch (error) {
  for (const [i, context] of browser.contexts().entries()) await context.pages()[0].screenshot({ path: `${folder ?? "."}/failed-${i}.png`, fullPage: true });
  throw error;
} finally {
  await browser.close();
}
