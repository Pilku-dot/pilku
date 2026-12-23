// Follows inbox-guide.md in an empty folder, on the local network: takes its files out, builds,
// creates the contract, and uses inbox.js with two accounts.
//   node tools/inbox-check.mjs <a new folder>
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
const { Keypair, contract } = createRequire(`${root}web/package.json`)("@stellar/stellar-sdk");
const d = JSON.parse(readFileSync(`${root}web/src/deployment.json`));
const guide = readFileSync(`${root}web/public/inbox-guide.md`, "utf8");
const dir = process.argv[2];
rmSync(dir, { recursive: true, force: true });
mkdirSync(`${dir}/src`, { recursive: true });
for (const name of ["Cargo.toml", "rust-toolchain.toml", "src/lib.rs", "inbox.js"]) {
  const [, text] = guide.slice(guide.indexOf(`\n\`${name}\``)).match(/```\w+\n([\s\S]*?)\n```/);
  writeFileSync(`${dir}/${name}`, text);
}
writeFileSync(`${dir}/package.json`, '{"type":"module"}');
symlinkSync(`${root}web/node_modules`, `${dir}/node_modules`);
const run = (args, options) => execFileSync("stellar", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
run(["contract", "build"], { cwd: dir, env: { ...process.env, CARGO_TARGET_DIR: `${dir}/target` } });
console.log("built from the guide");
const net = ["--rpc-url", d.rpc, "--network-passphrase", d.passphrase, "--config-dir", `${root}.secrets`];
const money = run(["contract", "id", "asset", "--asset", "native", ...net]);
const id = run(["contract", "deploy", "--wasm", `${dir}/target/wasm32v1-none/release/inbox.wasm`, "--source", "deployer", ...net, "--", "--pilku", d.contract, "--money", money]);
const { inboxes } = await import(`${dir}/inbox.js`);
const network = { rpcUrl: d.rpc, networkPassphrase: d.passphrase, faucet: d.faucet };
const party = async () => {
  const pair = Keypair.random();
  await fetch(`${d.faucet}?addr=${pair.publicKey()}`);
  const signer = { address: pair.publicKey(), ...contract.basicNodeSigner(pair, d.passphrase) };
  const of = (contractId) => contract.Client.from({ contractId, publicKey: signer.address, allowHttp: true, ...network, ...signer });
  return { address: signer.address, inbox: await inboxes(id, signer, network), pilku: await of(d.contract), money: await of(money) };
};
const plain = (r) => (r?.unwrap ? r.unwrap() : r);
const [owner, sender] = await Promise.all([party(), party()]);
const [lemonade, beer] = ["lemonade", "beer"].map((n) => new Uint8Array(readFileSync(`${root}model/${n}.rgb`)));
const seen = await Promise.all([lemonade, beer].map(async (p) => plain((await owner.pilku.see({ rule: 2, picture: Buffer.from(p) })).result)));
const lessons = Array.from({ length: 20 }, (_, i) => ({ seen: seen[i % 2], fits: i % 2 === 0 }));
const taste = plain((await (await owner.pilku.add_taste({ owner: owner.address, name: "Drinks", rule: 2, lessons })).signAndSend()).result);
const reward = 1000000000n;
const n = await owner.inbox.open(taste, reward, 3);
const link = "https://example.com/full.jpg";
assert.equal(await sender.inbox.send(n, beer, link), "no");
assert.equal((await owner.inbox.inbox(n)).count, 0);
assert.equal(await sender.inbox.send(n, lemonade, link), "yes");
assert.equal((await owner.inbox.inbox(n)).count, 1);
const arrived = await owner.inbox.sent(n, 1);
assert.equal(arrived.sender, sender.address);
assert.deepEqual(new Uint8Array(arrived.picture), lemonade);
console.log("the owner can see the picture that arrived");
const balance = async () => plain((await owner.money.balance({ id: sender.address })).result);
const before = await balance();
await owner.inbox.pick(n, 1);
assert.equal((await balance()) - before, reward);
await assert.rejects(owner.inbox.inbox(n));
const next = await owner.inbox.open(taste, reward, 1);
await assert.rejects(owner.inbox.close(next), /TooEarly|#3|promised/);
console.log("all four checks of the guide pass");
