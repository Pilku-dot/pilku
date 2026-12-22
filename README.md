# Pilku

Pilku gives any website an ad space that looks at each ad before selling itself. The owner pastes one line of HTML. Advertisers pay the owner directly in XLM. A contract on Stellar runs a small AI on the ad's pixels, in the same transaction as the payment.

| The AI sees | The ad | The payment |
|---|---|---|
| No alcohol | Goes up | Goes to the owner at once |
| Alcohol | Is refused | Stays with the advertiser |
| Not sure | Waits for the owner's yes or no | Waits in the contract, and goes back after a no |

The price falls with time until someone takes the space. The owner sets how long each ad is guaranteed, can decide on every ad without the AI, and can take an ad down at any time.

The name comes from the Finnish *pilkku*, a dot, with one k left out.

## Connect a website

1. On **Your ad space**, choose a test account or connect the Varial wallet (called Freighter until 2026), then set the prices.
2. Paste the code it gives you into your page. The frame is about 2 KB of JavaScript and reads the ad straight from the ledger.

   ```html
   <iframe src="https://pilku.vercel.app/embed.html?owner=G..."
     width="256" height="284" style="border:0" title="Advertisement"></iframe>
   ```

3. Advertisers use the link under the ad. It opens your advertiser page, where they send a picture, a link and the payment.

## Use your own rule

You don't need a contract of your own. You add your AI to this one, and it gets a number.

1. Describe the rule in a text file and train its AI with the scripts in [tools/training](tools/training). This needs an NVIDIA graphics card.
2. Add the two files it makes on [Your own rule](https://pilku.vercel.app/rule.html), and try it there with a few pictures.
3. In **Your ad space**, choose **Another rule** and write its number. The code on your website stays the same.

Rule 2, "Only dogs and cats", was made this way. Its files are in [model/only-dogs-and-cats](model/only-dogs-and-cats). Downloading the photos and training took about 25 minutes with an RTX 4080. This is what it did with 3,700 photos it never saw, in made-up ads:

| What the photo shows | Goes up | Waits for the owner | Refused |
|---|---:|---:|---:|
| A dog or a cat (1,500) | 68.1% | 26.2% | 5.7% |
| Other animals (700) | 12.9% | 43.0% | 44.1% |
| Other things (1,500) | 4.1% | 32.6% | 63.3% |

Storing an AI costs about 60 test XLM and lasts 30 days. Any account can renew a rule on the same page.

## Run it

You need Node.js 22 or newer and an internet connection. No wallet or key is needed.

```bash
cd web && npm ci && npm run dev
```

Open the address Vite prints. **Example** is the quickest way to see it work: it makes two temporary accounts, so you play both the advertiser and the owner. Offer the lemonade ad, the beer ad and the iced coffee ad, or upload a picture of your own. Offered pictures become public on the test network.

## On Stellar testnet

Contract [`CBAZTJ2IDXYFXAB65UQ2D4ISWTTW2OPFPKL4UVMNXO6FYBBUJVXUB734`](https://stellar.expert/explorer/testnet/contract/CBAZTJ2IDXYFXAB65UQ2D4ISWTTW2OPFPKL4UVMNXO6FYBBUJVXUB734)

| What happened | Fee in test XLM |
|---|---:|
| [Owner opens a space](https://stellar.expert/explorer/testnet/tx/1c3f700574bda0f774a0e22221a9ec481371d8a0aa63267f5dcaee0019a07940) | 0.161 |
| [Beer ad refused](https://stellar.expert/explorer/testnet/tx/8ba453ce07e9aedf4dd1a833c6ba5fa0c8f646de877a594be9d4bb538189323f) | 0.031 |
| [Iced coffee ad waits](https://stellar.expert/explorer/testnet/tx/844a5a02c8f91a766aed3d4e80c396ec9116adc8d1b3f1b5a77d70420384868a) | 2.489 |
| [Owner says no, payment returned](https://stellar.expert/explorer/testnet/tx/7ad956b62be037831598b724f3b229bd0d5b88b37d7e4a53c827223d6ab14f77) | 0.001 |
| [Lemonade ad up, owner paid](https://stellar.expert/explorer/testnet/tx/c217b78679799d225d9fa3d1e4d28e52090c74269bb1b52fc5bdb9be34548ecf) | 2.311 |
| [New ad replaces the lemonade ad](https://stellar.expert/explorer/testnet/tx/c007284e5dcf36847d7e3e09089ad131cd26e0085c11e90b62114bcd6c5a3a70) | 0.035 |

The first ad in a space costs more because its fee pays for a week of storage. Fees can vary.

The deployed code has the SHA-256 hash `62cb784299b01cb86761f490cad69f1697e93ac507143769f1654ccd0cf83051`. To compare it with this repository, use [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0 and rustup:

```bash
cd contract && stellar contract build && sha256sum target/wasm32v1-none/release/pilku.wasm
```

```bash
stellar contract fetch --id CBAZTJ2IDXYFXAB65UQ2D4ISWTTW2OPFPKL4UVMNXO6FYBBUJVXUB734 --network testnet --out-file live.wasm && sha256sum live.wasm
```

## How it works

The page reduces the ad to 128 × 128 pixels and sends all 49,152 bytes to the [contract](contract/src/lib.rs). The contract stores the ad that goes up, so visitors see exactly what the AI saw.

All websites share one contract. A space belongs to the account that opened it, and payments go from the advertiser to that account in the same transaction. Only ads that wait leave money in the contract.

- `open` creates the caller's space or changes its terms. An ad that is up keeps its guaranteed time.
- `offer` sends an ad, its link and a payment that covers the price. The change comes back in the same transaction.
- `answer` is the owner's yes or no to an ad that waits.
- `withdraw` lets an advertiser stop waiting and take the payment back, even after the picture is gone.
- `look` returns the AI's answer without selling anything.

An ad's picture stays in the contract for about a week, then the ledger deletes it. The advertiser pays the network fee even when the ad is refused.

### Rules are data

The [AI](contract/src/model.rs) uses whole numbers only, so every computer on the network gets the same score. Its structure is code. The 149,604 bytes it learned are data, stored in three parts under a rule's number. Rule 1 is "No alcohol" and rule 2 is "Only dogs and cats".

`add_rule` registers another AI with a name, two limits and the hash of each part. `install` then accepts only parts with those hashes, so nobody can change a rule after a website chose it. Anyone can add a rule, and a space uses it only if its owner chooses it.

A new AI must have the same structure and size. An offer already needs about 308 of the 400 million instructions Stellar allows in a transaction, so large models don't fit. We made ours by letting a large open model teach a small one.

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
- An ad stays up for about a week at most. The owner can guarantee up to five days of it.
- Taking an ad down does not return the payment.
- One offer takes a large part of a ledger. In our test three offers fit in one ledger, so busy moments mean a wait.
- Each account can have one ad space.
- A test account lives in the browser that made it. Clearing the browser's data loses it.

## Check it

```bash
cd contract && cargo test
```

These use Chrome or Chromium. The first one opens a space, pastes its code into a website on another address and buys the ad. The second walks through the example. The third adds a second rule and uses it in a space.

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

To deploy your own copy, run `./tools/deploy.sh testnet`. For a private network instead, start one with Docker, wait about 40 seconds and run `./tools/deploy.sh local`:

```bash
docker run -d --rm --name pilku-local -p 8000:8000 stellar/quickstart:latest --local --enable rpc,horizon --limits testnet
```

The scripts that chose the photos, made the ads and trained the AI are in [tools/training](tools/training), with instructions.

## Credits and license

[Apache-2.0](LICENSE). The font Archivo is under the [SIL Open Font License](web/public/Archivo-LICENSE.txt).

The AI learned from [Open Images](https://storage.googleapis.com/openimages/web/index.html) (photos CC BY 2.0, labels CC BY 4.0) and from the answers of a larger open model, [CLIP ViT-B/32 by LAION](https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K) (MIT).

The photos in the sample ads are CC0: [lemonade](https://stocksnap.io/photo/lemon-juice-HKVEPULXQZ) by WDnet Studio, [beer](https://www.rawpixel.com/image/5970747/cold-beer-glass) and [iced coffee](https://www.rawpixel.com/image/5928100/photo-image-background-public-domain-glass) from rawpixel.
