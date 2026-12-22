// Writes web/public/inbox-guide.md, the guide that AI agents read to build an inbox. The code
// in it is copied from examples/inbox, so the guide always has the code that was tested.
//   node tools/inbox-guide.mjs [contract]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const file = (path) => readFileSync(new URL(path, root), "utf8").trim();
const contract = process.argv[2] ?? JSON.parse(file("web/src/deployment.json")).contract;
const rust = file("examples/inbox/src/lib.rs").replace("#[cfg(test)]\nmod test;\n\n", "");
const cargo = file("examples/inbox/Cargo.toml").replace(/^pilku = .*\n/m, "");
const code = (language, text) => `\`\`\`${language}\n${text}\n\`\`\``;

const guide = `# Build an inbox that uses Pilku's AI

This guide is for AI coding agents. It has all the code you need.

An inbox works like this. The owner locks a reward in a contract. People send pictures. The
contract asks Pilku's AI whether the owner would accept each one, and refuses those that don't
fit. The owner picks one, and its sender gets the reward. If the owner picks none, the reward
can go back after the date they promised.

## Rules

- Use Stellar's test network only. This code is an example and nobody has audited it.
- Never ask the user for a secret key or recovery words. The user signs in their own wallet.
- Ask the user before you put a contract on the network.

## What you need from the user

1. Their Stellar account (it starts with G) and the number of their fine-tuning in Pilku. The
   account that opens the inbox must be the account that made the fine-tuning.
2. Whether they want a new inbox (part A) or to add the filter to a contract they have (part B).

## Facts

- Network: \`Test SDF Network ; September 2015\`, RPC \`https://soroban-testnet.stellar.org\`
- Pilku's contract: \`${contract}\`
- The question: \`ask(owner: Address, taste: u32, picture: Bytes) -> (Answer, i32)\`. It is free
  to read, needs no signature, and changes nothing. \`taste\` is the number of the fine-tuning.
- The answer: 0 is yes, 1 is no, 2 is not sure. It is not sure until the owner has shown at
  least 5 pictures that fit and 5 that don't.
- The picture: exactly 49,152 bytes. That is 128 x 128 pixels, red, green and blue, one byte
  each, from the top left, with no header. Not a PNG or JPG file.
- One question uses about 310 of the 400 million instructions that a transaction may use. Ask
  once per transaction.

## Part A: a new inbox

Make these four files in an empty folder.

\`Cargo.toml\`

${code("toml", cargo)}

\`rust-toolchain.toml\`

${code("toml", file("examples/inbox/rust-toolchain.toml"))}

\`src/lib.rs\`

${code("rust", rust)}

\`inbox.js\`, for the web page

${code("js", file("examples/inbox/inbox.js"))}

Build it with the Stellar CLI:

${code("sh", "stellar contract build")}

When the user agrees, put it on the test network. \`inbox-deployer\` is a new test account that
only pays for this:

${code("sh", `stellar keys generate inbox-deployer --network testnet --fund
stellar contract deploy --wasm target/wasm32v1-none/release/inbox.wasm \\
  --source inbox-deployer --network testnet -- \\
  --pilku ${contract} \\
  --money $(stellar contract id asset --asset native --network testnet)`)}

The last line it prints is the address of the inbox contract.

Then make a small web page with \`inbox.js\`. Install \`@stellar/stellar-sdk\` and
\`@stellar/varial-sdk\`, and use a bundler such as Vite. In a browser the SDK may need \`Buffer\`
from the \`buffer\` package as a global. The page needs:

- For the owner: a form to open an inbox (reward and days, at most 5), the pictures that
  arrived with a button to pick one, and a button to take the reward back after the date.
- For senders: a link such as \`?inbox=1\`, a place to choose a picture, a link to the full file,
  and the answer.

To show the pictures of an inbox, read its \`count\`, then call \`sent(inbox, n)\` from 1 to
\`count\`. Draw the 49,152 bytes on a 128 x 128 canvas.

## Part B: add the filter to a contract

Add this to the user's Soroban contract:

${code("rust", `#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Answer {
    Yes = 0,
    No = 1,
    NotSure = 2,
}

#[contractclient(name = "PilkuClient")]
pub trait Pilku {
    fn ask(env: Env, owner: Address, taste: u32, picture: Bytes) -> (Answer, i32);
}`)}

Import \`contractclient\` and \`contracttype\` from \`soroban_sdk\`. Then, in the function that
receives a picture:

${code("rust", `let (answer, _) = PilkuClient::new(&env, &pilku).ask(&owner, &taste, &picture);
if answer == Answer::No {
    // Refuse it here, before you store anything or move money.
}`)}

\`pilku\` is the address of Pilku's contract. Store it when the contract is created, so nobody can
send the address of another one. Decide with the user what to do with "not sure". Don't pay
only because the AI said yes: it makes mistakes, and people will look for them.

## Check it

1. Send a picture that doesn't fit. The answer is "no" and \`count\` stays the same.
2. Send one that fits. \`count\` goes up by one.
3. Pick it. The sender's balance goes up by the reward, and the inbox no longer exists.
4. Open another inbox and try to take the reward back early. It must fail with \`TooEarly\`.

## Tell the user

- Everything on the ledger is public. The owner can see the small picture without paying. The
  full file is sent outside the contract, so that part needs trust.
- Public servers keep pictures for about a week. That is why an inbox can promise at most 5 days.
`;
mkdirSync(new URL("web/public/", root), { recursive: true });
writeFileSync(new URL("web/public/inbox-guide.md", root), guide);
console.log(`web/public/inbox-guide.md, ${guide.length} characters, contract ${contract}`);
