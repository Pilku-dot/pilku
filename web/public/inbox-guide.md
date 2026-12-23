# Build an inbox that uses Pilku's AI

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

- Network: `Test SDF Network ; September 2015`, RPC `https://soroban-testnet.stellar.org`
- Pilku's contract: `CDW6R2PY2NJH4VJ7B2ZV4NP6B6SJWMMPBIAWPXMAN2GJGMQU6IG4VJVL`
- The question: `ask(owner: Address, taste: u32, picture: Bytes) -> (Answer, i32)`. It is free
  to read, needs no signature, and changes nothing. `taste` is the number of the fine-tuning.
- The answer: 0 is yes, 1 is no, 2 is not sure. It is not sure until the owner has shown at
  least 5 pictures that fit and 5 that don't.
- The picture: exactly 49,152 bytes. That is 128 x 128 pixels, red, green and blue, one byte
  each, from the top left, with no header. Not a PNG or JPG file.
- One question uses about 310 of the 400 million instructions that a transaction may use. Ask
  once per transaction.

## Part A: a new inbox

Make these four files in an empty folder.

`Cargo.toml`

```toml
[package]
name = "inbox"
version = "0.1.0"
edition = "2021"
license = "Apache-2.0"
publish = false

[lib]
crate-type = ["cdylib"]

[dependencies]
soroban-sdk = "=30.1.0"

[dev-dependencies]
soroban-sdk = { version = "=30.1.0", features = ["testutils"] }

[profile.release]
opt-level = "z"
overflow-checks = true
lto = true
panic = "abort"
codegen-units = 1
strip = "symbols"

[profile.dev]
debug = 0
opt-level = 1
```

`rust-toolchain.toml`

```toml
[toolchain]
channel = "1.95.0"
targets = ["wasm32v1-none"]
```

`src/lib.rs`

```rust
//! An example of another contract that uses what an owner taught Pilku: an inbox with a reward.
//!
//! 1. The owner opens an inbox and locks a reward here.
//! 2. People send pictures. This contract asks Pilku whether the owner would accept each one,
//!    and refuses those that don't fit.
//! 3. The owner picks one, and its sender gets the reward in the same transaction.
//! 4. If the owner picks none, the reward can go back, but only after the date they promised.
//!
//! It is an example. Nobody has audited it.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Bytes, BytesN, Env, String,
};

const DAY: u32 = 17_280; // In ledgers.
/// The longest an inbox can promise to wait, in seconds. Pictures are read from their
/// transactions, and public servers keep those for about a week.
const LONGEST: u64 = 5 * 24 * 60 * 60;

/// The part of Pilku that this contract uses.
#[contractclient(name = "PilkuClient")]
pub trait Pilku {
    fn ask(env: Env, owner: Address, taste: u32, picture: Bytes) -> (Answer, i32);
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Answer {
    Yes = 0,
    No = 1,
    NotSure = 2,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    BadTerms = 1,
    /// This inbox doesn't exist, or it already ended.
    Closed = 2,
    /// The owner promised to wait longer.
    TooEarly = 3,
    NotFound = 4,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inbox {
    pub owner: Address,
    /// The number of the owner's fine-tuning in Pilku.
    pub taste: u32,
    pub reward: i128,
    /// Before this time the owner can't take the reward back.
    pub until: u64,
    pub count: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sent {
    pub sender: Address,
    /// SHA-256 of the picture. The picture itself is in the transaction of `ledger`.
    pub picture: BytesN<32>,
    pub ledger: u32,
    /// Where the owner finds the full file, or the sender.
    pub link: String,
}

/// Helps a page find the transaction that has the picture.
#[contractevent]
pub struct Arrived {
    #[topic]
    pub inbox: u32,
    pub number: u32,
}

#[contracttype]
enum Key {
    Pilku,
    Money,
    Count,
    Inbox(u32),
    Sent(u32, u32),
}

#[contract]
pub struct Inboxes;

#[contractimpl]
impl Inboxes {
    pub fn __constructor(env: Env, pilku: Address, money: Address) {
        env.storage().instance().set(&Key::Pilku, &pilku);
        env.storage().instance().set(&Key::Money, &money);
    }

    /// Opens an inbox, locks its reward and returns its number.
    pub fn open(
        env: Env,
        owner: Address,
        taste: u32,
        reward: i128,
        until: u64,
    ) -> Result<u32, Error> {
        owner.require_auth();
        let now = env.ledger().timestamp();
        if reward < 1 || until <= now || until - now > LONGEST {
            return Err(Error::BadTerms);
        }
        let number = env.storage().instance().get(&Key::Count).unwrap_or(0u32) + 1;
        env.storage().instance().set(&Key::Count, &number);
        money(&env).transfer(&owner, env.current_contract_address(), &reward);
        save(
            &env,
            number,
            &Inbox {
                owner,
                taste,
                reward,
                until,
                count: 0,
            },
        );
        Ok(number)
    }

    /// Sends a picture. The ones that don't fit are refused and not stored.
    pub fn send(
        env: Env,
        inbox: u32,
        sender: Address,
        picture: Bytes,
        link: String,
    ) -> Result<Answer, Error> {
        sender.require_auth();
        let mut open = Self::inbox(env.clone(), inbox)?;
        let pilku: Address = env.storage().instance().get(&Key::Pilku).unwrap();
        let (answer, _) = PilkuClient::new(&env, &pilku).ask(&open.owner, &open.taste, &picture);
        if answer != Answer::No {
            open.count += 1;
            let key = Key::Sent(inbox, open.count);
            let sent = Sent {
                sender,
                picture: env.crypto().sha256(&picture).to_bytes(),
                ledger: env.ledger().sequence(),
                link,
            };
            env.storage().temporary().set(&key, &sent);
            env.storage().temporary().extend_ttl(&key, 6 * DAY, 7 * DAY);
            save(&env, inbox, &open);
            Arrived {
                inbox,
                number: open.count,
            }
            .publish(&env);
        }
        Ok(answer)
    }

    /// The owner picks a picture. Its sender gets the reward and the inbox ends.
    pub fn pick(env: Env, inbox: u32, number: u32) -> Result<(), Error> {
        let open = Self::inbox(env.clone(), inbox)?;
        open.owner.require_auth();
        let sent = Self::sent(env.clone(), inbox, number)?;
        finish(&env, inbox, &open, &sent.sender);
        Ok(())
    }

    /// The owner takes the reward back, after the promised time.
    pub fn close(env: Env, inbox: u32) -> Result<(), Error> {
        let open = Self::inbox(env.clone(), inbox)?;
        open.owner.require_auth();
        if env.ledger().timestamp() < open.until {
            return Err(Error::TooEarly);
        }
        finish(&env, inbox, &open, &open.owner);
        Ok(())
    }

    pub fn inbox(env: Env, inbox: u32) -> Result<Inbox, Error> {
        let found = env.storage().persistent().get(&Key::Inbox(inbox));
        found.ok_or(Error::Closed)
    }

    pub fn sent(env: Env, inbox: u32, number: u32) -> Result<Sent, Error> {
        let found = env.storage().temporary().get(&Key::Sent(inbox, number));
        found.ok_or(Error::NotFound)
    }
}

fn save(env: &Env, number: u32, inbox: &Inbox) {
    let key = Key::Inbox(number);
    env.storage().persistent().set(&key, inbox);
    env.storage()
        .persistent()
        .extend_ttl(&key, 29 * DAY, 30 * DAY);
}

fn finish(env: &Env, number: u32, inbox: &Inbox, to: &Address) {
    env.storage().persistent().remove(&Key::Inbox(number));
    money(env).transfer(&env.current_contract_address(), to, &inbox.reward);
}

fn money(env: &Env) -> token::TokenClient<'_> {
    let money: Address = env.storage().instance().get(&Key::Money).unwrap();
    token::TokenClient::new(env, &money)
}
```

`inbox.js`, for the web page

```js
// Speaks to the inbox contract from a web page. Needs @stellar/stellar-sdk and
// @stellar/varial-sdk. All amounts are in stroops: 1 XLM is 10,000,000.
import { Keypair, contract, nativeToScVal, rpc } from "@stellar/stellar-sdk";

export const TESTNET = { rpcUrl: "https://soroban-testnet.stellar.org", networkPassphrase: "Test SDF Network ; September 2015", faucet: "https://friendbot.stellar.org" };
export const ANSWERS = ["yes", "no", "not sure"];

/** Asks the Varial wallet for the account. The wallet signs, so the page never sees a key. */
export async function connectWallet(network = TESTNET) {
  const varial = await import("@stellar/varial-sdk");
  const { address, error } = await varial.requestAccess();
  if (error) throw new Error(error.message);
  const signer = (method) => async (text, options) => {
    const signed = await varial[method](text, { ...options, networkPassphrase: network.networkPassphrase, address });
    if (signed.error) throw new Error(signed.error.message);
    return signed;
  };
  return { address, signTransaction: signer("signTransaction"), signAuthEntry: signer("signAuthEntry") };
}

/** What Pilku expects: the middle of the picture, 128 x 128, three bytes per pixel. */
export async function toPicture(file) {
  const image = await createImageBitmap(file);
  const canvas = Object.assign(document.createElement("canvas"), { width: 128, height: 128 });
  const context = canvas.getContext("2d");
  const side = Math.min(image.width, image.height);
  context.fillStyle = "#fff";
  context.fillRect(0, 0, 128, 128);
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128);
  const { data } = context.getImageData(0, 0, 128, 128);
  return Uint8Array.from({ length: 128 * 128 * 3 }, (_, i) => data[Math.floor(i / 3) * 4 + (i % 3)]);
}

/** The inbox contract, used by one account. */
export async function inboxes(contractId, { address, signTransaction, signAuthEntry }, network = TESTNET) {
  const allowHttp = network.rpcUrl.startsWith("http://");
  const connect = (signer) => contract.Client.from({ contractId, allowHttp, ...network, ...signer });
  const client = await connect({ publicKey: address, signTransaction });
  const server = new rpc.Server(network.rpcUrl, { allowHttp });
  const send = async (name, values) => {
    const ready = await client[name](values, { fee: "1000000" });
    return (await ready.signAndSend()).result.unwrap();
  };
  /**
   * Varial 5.55 can't return a signed transaction of more than about 63,000 bytes, and one with a
   * picture has about 100,000. So the wallet signs only the permission. A new test account sends
   * the transaction and pays the network fee. This works on test networks, which have a faucet.
   */
  let helper;
  const makeHelper = async () => {
    const keys = Keypair.random();
    const reply = await fetch(`${network.faucet}?addr=${keys.publicKey()}`);
    if (!reply.ok) throw new Error("The test network couldn't create an account. Try again in a minute.");
    return connect({ publicKey: keys.publicKey(), ...contract.basicNodeSigner(keys, network.networkPassphrase) });
  };
  const sendPicture = async (values) => {
    if (!signAuthEntry) return send("send", values);
    helper ??= makeHelper().catch((error) => ((helper = undefined), Promise.reject(error)));
    const ready = await (await helper).send(values, { fee: "1000000" });
    await ready.signAuthEntries({ address, signAuthEntry });
    return (await ready.signAndSend()).result.unwrap();
  };
  const read = async (name, values) => (await client[name](values)).result.unwrap();
  return {
    /** `taste` is the number of the fine-tuning in Pilku. `days` is at most 5. Returns the inbox's number. */
    open: (taste, reward, days) => send("open", { owner: address, taste, reward: BigInt(reward), until: BigInt(Math.floor(Date.now() / 1000 + days * 86_400)) }),
    /** Returns "yes", "no" or "not sure". After a "no" nothing was stored. */
    send: async (inbox, picture, link) => ANSWERS[await sendPicture({ inbox, sender: address, picture: Buffer.from(picture), link })],
    pick: (inbox, number) => send("pick", { inbox, number }),
    close: (inbox) => send("close", { inbox }),
    inbox: (inbox) => read("inbox", { inbox }),
    /** One picture that arrived, with its 49,152 bytes, or null if servers no longer have it. */
    async sent(inbox, number) {
      const item = await read("sent", { inbox, number });
      const topics = [["arrived", "symbol"], [inbox, "u32"]].map(([value, type]) => nativeToScVal(value, { type }).toXDR("base64"));
      const { events } = await server.getEvents({ startLedger: item.ledger, endLedger: item.ledger + 1, filters: [{ type: "contract", contractIds: [contractId], topics: [topics] }] });
      for (const { txHash } of events) {
        const { envelopeXdr } = await server.getTransaction(txHash);
        const picture = pictureIn(envelopeXdr);
        const hash = Buffer.from(await crypto.subtle.digest("SHA-256", picture));
        if (hash.equals(Buffer.from(item.picture))) return { ...item, picture };
      }
      return null;
    },
  };
}

/** A transaction holds the picture as one value: its kind (13, bytes), its size, and the bytes. */
function pictureIn(envelope) {
  const bytes = Buffer.from(envelope.toXDR());
  const start = bytes.indexOf(Buffer.from([0, 0, 0, 13, 0, 0, 0xc0, 0]));
  return start < 0 ? Buffer.alloc(0) : bytes.subarray(start + 8, start + 8 + 49_152);
}
```

Build it with the Stellar CLI:

```sh
stellar contract build
```

When the user agrees, put it on the test network. `inbox-deployer` is a new test account that
only pays for this:

```sh
stellar keys generate inbox-deployer --network testnet --fund
stellar contract deploy --wasm target/wasm32v1-none/release/inbox.wasm \
  --source inbox-deployer --network testnet -- \
  --pilku CDW6R2PY2NJH4VJ7B2ZV4NP6B6SJWMMPBIAWPXMAN2GJGMQU6IG4VJVL \
  --money $(stellar contract id asset --asset native --network testnet)
```

The last line it prints is the address of the inbox contract.

Then make a small web page with `inbox.js`. Install `@stellar/stellar-sdk` and
`@stellar/varial-sdk`, and use a bundler such as Vite. In a browser the SDK may need `Buffer`
from the `buffer` package as a global. The page needs:

- For the owner: a form to open an inbox (reward and days, at most 5), the pictures that
  arrived with a button to pick one, and a button to take the reward back after the date.
- For senders: a link such as `?inbox=1`, a place to choose a picture, a link to the full file,
  and the answer.

To show the pictures of an inbox, read its `count`, then call `sent(inbox, n)` from 1 to
`count`. Draw the 49,152 bytes on a 128 x 128 canvas.

## Part B: add the filter to a contract

Add this to the user's Soroban contract:

```rust
#[contracttype]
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
}
```

Import `contractclient` and `contracttype` from `soroban_sdk`. Then, in the function that
receives a picture:

```rust
let (answer, _) = PilkuClient::new(&env, &pilku).ask(&owner, &taste, &picture);
if answer == Answer::No {
    // Refuse it here, before you store anything or move money.
}
```

`pilku` is the address of Pilku's contract. Store it when the contract is created, so nobody can
send the address of another one. Decide with the user what to do with "not sure". Don't pay
only because the AI said yes: it makes mistakes, and people will look for them.

## Check it

1. Send a picture that doesn't fit. The answer is "no" and `count` stays the same.
2. Send one that fits. `count` goes up by one.
3. Pick it. The sender's balance goes up by the reward, and the inbox no longer exists.
4. Open another inbox and try to take the reward back early. It must fail with `TooEarly`.

## Tell the user

- Everything on the ledger is public. The owner can see the small picture without paying. The
  full file is sent outside the contract, so that part needs trust.
- Public servers keep pictures for about a week. That is why an inbox can promise at most 5 days.
