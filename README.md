<img src="web/public/logo.png" width="112" alt="Pilku logo" />

# Pilku

Pilku gives any website an ad space that looks at each ad before selling itself. The owner can teach it which ads to accept, with a few pictures. The owner pastes one line of HTML. Advertisers pay the owner directly in XLM.

In Stellar, we can put a picture, an AI and a payment in a single transaction. We used that to build Pilku: the contract looks at the picture, and if it fits, the owner is paid in that same moment.

| The AI sees | The ad | The payment |
|---|---|---|
| No alcohol | Goes up | Goes to the owner at once |
| Alcohol | Is refused | Stays with the advertiser |
| Not sure | Waits for the owner's yes or no | Waits in the contract, and goes back after a no |

The price falls with time until someone takes the space. The owner sets how long each ad is guaranteed, can decide on every ad without the AI, and can take an ad down at any time.

The name comes from the Finnish *pilkku*, a dot, with one k left out.

## Connect a website

1. On **Ad spaces**, connect the [Varial](https://varialwallet.com) wallet (called Freighter until 2026) or try as a guest. Create an ad space with your website's address, set its prices and choose who decides: you, or an AI. An account can have many spaces.
2. Paste the code it gives you into your page. The frame uses about 3 KB of JavaScript and no server of ours: it reads the ad from Stellar. Your website must use https.

   ```html
   <iframe src="https://pilku.vercel.app/embed.html?owner=G...&space=1"
     width="256" height="284" style="border:0" title="Advertisement"></iframe>
   ```

3. Advertisers find the space in the list of all ad spaces, where they can visit your website first, or use the link under the ad. Both open your advertiser page, where they send a picture, the address of their website if they have one, and the payment.

Three example websites, made by us, show how it looks: [Garden Notes](https://pilku.vercel.app/garden-notes), [Craft Corner](https://pilku.vercel.app/craft-corner) and [My Cat's Page](https://pilku.vercel.app/my-cats-page). They are plain HTML with the code pasted in.

## Fine-tune the AI

On **Fine-tune our AI**, the owner names a fine-tuning and shows the contract pictures that fit their website and pictures that don't. At least 5 of each are needed, and about 20 of each work better.

1. The contract's general AI describes each picture in 192 numbers. This is a free read, so the pictures don't go on the ledger.
2. The owner sends all the descriptions in one transaction. For each fine-tuning, the contract keeps the sum of those that fit and the sum of those that don't.
3. The contract describes each new ad the same way and compares it with both averages. Near the middle it isn't sure, and the ad waits for the owner.
4. The owner's answer becomes one more lesson, in the same transaction.

We tried it with six rules it was never trained for: cars, coffee and tea, flowers, food, horses, and dogs and cats. We used 6,760 photos it had never seen, in made-up ads, and calculated this outside the contract with the same whole numbers:

| Lessons of each kind | Right if it always had to answer | Fitting ads that go up | Other ads that go up |
|---|---:|---:|---:|
| 5 | 75.2% | 47% | 8% |
| 20 | 80.9% | 64% | 9% |
| 20, then the owner's answers | 83.0% | 73% | 10% |

An account can have many fine-tunings and use a different one in each space.

Any contract can ask what an owner would accept, with `ask(owner, taste, picture)`. It returns yes, no or not sure. [examples/inbox](examples/inbox) is a contract that uses it in the other direction: the owner locks a reward, people send pictures, the AI refuses those that don't fit, and the owner pays the one they pick. **Use as an inbox** gives you a text for a coding agent that builds one.

## Train an AI

An AI trained for one rule can be more precise. You don't need a contract of your own. You add your AI to this one.

1. Describe the rule in a text file and train its AI with the scripts in [tools/training](tools/training). This needs an NVIDIA graphics card.
2. Add the two files it makes on [Train an AI](https://pilku.vercel.app/rule.html), and try it there with a few pictures.
3. Choose it by name in your ad space. The code on your website stays the same.

Rule 3, "Only dogs and cats", was made this way. Its files are in [model/only-dogs-and-cats](model/only-dogs-and-cats). Downloading the photos and training took about 25 minutes with an RTX 4080. This is what it did with 3,700 photos it never saw, in made-up ads:

| What the photo shows | Goes up | Waits for the owner | Refused |
|---|---:|---:|---:|
| A dog or a cat (1,500) | 68.1% | 26.2% | 5.7% |
| Other animals (700) | 12.9% | 43.0% | 44.1% |
| Other things (1,500) | 4.1% | 32.6% | 63.3% |

Storing an AI for 30 days cost between 6 and 35 test XLM on December 22, 2026. The price depends on how full the network is. The same page lists every AI with the days it has left, and any account can renew them.

## Run it

You need Node.js 22 or newer and an internet connection. No wallet or key is needed.

```bash
cd web && npm ci && npm run dev
```

Open the address Vite prints. **Example** is the quickest way to see it work: it makes two temporary accounts, so you play both the advertiser and the owner. Offer the lemonade ad, the beer ad and the iced coffee ad, or upload a picture of your own. Offered pictures become public on the test network.

## On Stellar testnet

Contract [`CDW6R2PY2NJH4VJ7B2ZV4NP6B6SJWMMPBIAWPXMAN2GJGMQU6IG4VJVL`](https://stellar.expert/explorer/testnet/contract/CDW6R2PY2NJH4VJ7B2ZV4NP6B6SJWMMPBIAWPXMAN2GJGMQU6IG4VJVL)

| What happened | Fee in test XLM |
|---|---:|
| [Owner fine-tunes the AI with 20 pictures](https://stellar.expert/explorer/testnet/tx/d98d671d66da5785d4d12db5a4251899ac515c330504f5b6e85ef0d8cf64b034) | 0.087 |
| [Owner opens a space](https://stellar.expert/explorer/testnet/tx/170637a1e6d4828d468aec7442a86ca7fac9e0be4e0afa29654855b31e5f113b) | 0.027 |
| [Chair ad refused](https://stellar.expert/explorer/testnet/tx/cfd1e7c139cd724f12c2616c8bfb2e46dd9aff234b0555bdf2033550cc205553) | 0.031 |
| [Orange dahlia ad waits](https://stellar.expert/explorer/testnet/tx/4cf0634aba25a159546b4d3195eccbbb34fd7b79abfb3010b9ca4513156b00d2) | 0.059 |
| [Owner says yes, and the AI learns](https://stellar.expert/explorer/testnet/tx/95651bef0584f6833ac0b6cade75d6f843796930fec08a6a34efd89d634d86d6) | 0.026 |
| [Red dahlia ad up, owner paid](https://stellar.expert/explorer/testnet/tx/be755cec0a43db99ff56f86add242ad498177bac752326375613339e23783789) | 0.032 |
| [Owner says no, payment returned](https://stellar.expert/explorer/testnet/tx/cc1bc6d701afcd34ee7dce99a4a1e822ee0ad3ecb75a11fcbd5b419938c9e46e) | 0.001 |

These are from December 23, 2026, in UTC. Storage costs more when the whole network holds more data, so fees can vary.

The deployed code has the SHA-256 hash `b78807abaedce1909b9ff6aab0f3be25512ea00f3d6dce47c11048edfe06292c`. To compare it with this repository, use [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0 and rustup:

```bash
cd contract && stellar contract build && sha256sum target/wasm32v1-none/release/pilku.wasm
```

```bash
stellar contract fetch --id CDW6R2PY2NJH4VJ7B2ZV4NP6B6SJWMMPBIAWPXMAN2GJGMQU6IG4VJVL --network testnet --out-file live.wasm && sha256sum live.wasm
```

## How it works

The pages talk to the network through Stellar's public test server. If it fails or takes more than a few seconds, they use the one from [Gateway.fm](https://gateway.fm). Both reach the same network, and neither can change a signed transaction.

The page reduces the ad to 128 × 128 pixels and sends all 49,152 bytes to the [contract](contract/src/lib.rs). The AI runs on those bytes in that same transaction.

The contract doesn't store the picture, because storage is what costs most on Stellar. It keeps the picture's SHA-256 and the number of the ledger it came in. To show the ad, the frame asks a public server for that ledger's event, reads the picture from its transaction and compares the SHA-256. So visitors see exactly what the AI saw, and nobody can swap it.

All websites share one contract. A space belongs to the account that opened it, and payments go from the advertiser to that account in the same transaction. Only ads that wait leave money in the contract.

- `open` creates a space for the caller and returns its number. `change` changes its terms, and an ad that is up keeps its guaranteed time. If the owner wants, the contract also adds the space to a list that advertisers can read, with `listings` and `listing`.
- `offer` sends an ad, its link and a payment that covers the price. For an ad without a website, the link is only `https://`. The change comes back in the same transaction.
- `accept` and `decline` are the owner's answers to an ad that waits. A yes brings the picture again, so it can be read for one more week, and the contract checks that it's the same one.
- `withdraw` lets an advertiser stop waiting and take the payment back at any time.
- `look` returns the AI's answer without selling anything.
- `see` returns what an AI notices in a picture, `add_taste` stores a fine-tuning made from the owner's examples, `teach` adds more, `forget` deletes it, and `ask` says what that owner would accept.

An ad stays up for about a week, which is also how long Stellar's public test server keeps transactions. The advertiser pays the network fee even when the ad is refused.

### Rules are data

The [AI](contract/src/model.rs) uses whole numbers only, so every computer on the network gets the same score. Its structure is code. The 149,604 bytes it learned are data, stored in three parts under a rule's number. Rule 1 is "No alcohol", rule 2 is the general AI that owners fine-tune, and rule 3 is "Only dogs and cats".

`add_rule` registers another AI with its author, a name, two limits and the hash of each part. `install` then accepts only parts with those hashes, so nobody can change a rule after a website chose it. Anyone can add a rule, and a space uses it only if its owner chooses it.

A new AI must have the same structure and size. An offer needs about 309 million instructions. In 2026, [SLP-0004](https://github.com/stellar/stellar-protocol/blob/master/limits/slp-0004.md) raised Stellar's limit for one transaction from 100 to 400 million, which made this possible. Larger models still don't fit. We made ours by letting a large open model teach a small one.

## How often the AI is right

We tested it on 3,145 photos kept out of training, each placed in a made-up ad with random colors and words. They were not real ads.

| What the photo shows | Goes up | Waits for the owner | Refused |
|---|---:|---:|---:|
| Alcohol (945) | 3.6% | 30.1% | 66.3% |
| Coffee, juice, tea and other drinks (700) | 57.1% | 33.9% | 9.0% |
| Other things (1,500) | 66.7% | 30.8% | 2.5% |

## Limits

- It looks only at the picture. It can't read, and a plain page that only says BEER went up in our tests. It doesn't open the ad's link.
- It confuses some drinks. Dark iced coffee in a glass is often refused.
- The picture depends on a server that keeps recent transactions. If none has it, the frame stays empty, and the contract still knows which picture it was.
- An ad stays up for about a week at most. The owner can guarantee up to five days of it.
- Taking an ad down does not return the payment.
- One offer takes a large part of a ledger. In our test three offers fit in one ledger, so busy moments mean a wait.
- What an owner teaches is public, as numbers. An owner who taught something wrong can make a new fine-tuning.
- Ad spaces can't be deleted. An owner can take the ad down, remove the code from the website and hide the space from the list.
- Anyone can put a space in the list with any address. Nobody checks that the website is theirs, so advertisers should visit it and see whether the ad space is there.
- A guest account lives in the browser that made it. Clearing the browser's data loses it.

## Check it

```bash
cd contract && cargo test
```

The example inbox contract has its own tests:

```bash
cd examples/inbox && cargo test
```

These use Chrome or Chromium. The first one opens two spaces, pastes the code of one into a website on another address and buys the ad. The second walks through the example. The third adds a trained AI and uses it in a space. The fourth makes two fine-tunings and uses one in a space. The last one connects a guest and a simulated Varial wallet.

```bash
cd web && npm run build && (npm run preview &) && sleep 3
```

```bash
CHROME=/path/to/chrome node tools/site.browser.mjs
```

```bash
CHROME=/path/to/chrome node tools/example.browser.mjs
```

```bash
CHROME=/path/to/chrome node tools/rule.browser.mjs
```

```bash
CHROME=/path/to/chrome node tools/teach.browser.mjs
```

```bash
CHROME=/path/to/chrome node tools/account.browser.mjs
```

To deploy your own copy, run `./tools/deploy.sh testnet`. For a private network instead, start one with Docker, wait about 40 seconds and run `./tools/deploy.sh local`:

```bash
docker run -d --rm --name pilku-local -p 8000:8000 stellar/quickstart:latest --local --enable rpc,horizon --limits testnet
```

The scripts that chose the photos, made the ads and trained the AI are in [tools/training](tools/training), with instructions.

## Credits and license

The flower page's sample photos are CC0 or public domain, from Wikimedia Commons. [Their authors](web/public/samples/flowers/CREDITS.md). So are the pictures on the example websites. [Their authors](web/public/examples/CREDITS.md).

[Apache-2.0](LICENSE). The fonts [Instrument Sans](web/public/Instrument-Sans-LICENSE.txt) and [Martian Mono](web/public/Martian-Mono-LICENSE.txt) are under the SIL Open Font License.

The AI learned from [Open Images](https://storage.googleapis.com/openimages/web/index.html) (photos CC BY 2.0, labels CC BY 4.0) and from the answers of a larger open model, [CLIP ViT-B/32 by LAION](https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K) (MIT).

The photos in the sample ads are CC0: [lemonade](https://stocksnap.io/photo/lemon-juice-HKVEPULXQZ) by WDnet Studio, [beer](https://www.rawpixel.com/image/5970747/cold-beer-glass) and [iced coffee](https://www.rawpixel.com/image/5928100/photo-image-background-public-domain-glass) from rawpixel.
