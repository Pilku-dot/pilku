# Pilku

Pilku is an ad space that looks at each ad before selling itself. The website's owner sets one rule, no alcohol. A contract on Stellar runs a small AI on the ad's pixels, in the same transaction as the payment.

| The AI's answer | What happens |
|---|---|
| No alcohol | The ad goes up and the owner is paid |
| Alcohol | The ad is refused and the advertiser keeps the money |
| Not sure | The ad is not up. The payment waits in the contract until the owner says yes or no |

The price falls with time until someone takes the space, then starts high again. The owner can turn the AI off and decide on every ad, and can take an ad down at any time.

The name comes from the Finnish *pilkku*, a dot, with one k left out.

## Run it

You need Node.js 22 or newer and an internet connection. No wallet or key is needed.

```bash
cd web && npm ci && npm run dev
```

Open the address Vite prints. The page makes two temporary accounts with test money, one for the advertiser and one for the owner, so you can play both. Offer the lemonade ad, the beer ad and the iced coffee ad, or upload a picture of your own. Offered pictures become public on the test network.

## On Stellar testnet

Contract [`CDWWRIX6JRWSB4ADCC4N7G4ON4P3M44RODZMQTB4XCLWL5WUVDIDOCPT`](https://stellar.expert/explorer/testnet/contract/CDWWRIX6JRWSB4ADCC4N7G4ON4P3M44RODZMQTB4XCLWL5WUVDIDOCPT)

| What happened | Fee in test XLM |
|---|---:|
| [Beer ad refused](https://stellar.expert/explorer/testnet/tx/62537bc376fd2d157b43d73bd97ebd6c9811d1bd1d521b529a696d23443df338) | 0.031 |
| [Lemonade ad up, owner paid](https://stellar.expert/explorer/testnet/tx/02136822db78b142d94e090357c9f19f4eef434092e351a8f9cb56685842ad92) | 2.377 |
| [Iced coffee ad waits](https://stellar.expert/explorer/testnet/tx/f41e7ee19c637b58cdc89992b9d24a3efd8187b9a6e0bbe7617c90344e2a9753) | 2.368 |
| [Owner says no, payment returned](https://stellar.expert/explorer/testnet/tx/c50098f6925cbb29b71fbed44c1c471e6807edd0d6a9b34c1bf9c7056d324e47) | 0.001 |
| [New ad replaces the lemonade ad](https://stellar.expert/explorer/testnet/tx/566f69d7dbdbe9168a0e26c27fa28d80b8250f60585ae22ad16c3a983776d265) | 0.034 |

The first ad in a space costs more because its fee pays for a week of storage. Fees can vary.

The deployed code has the SHA-256 hash `c8749449485e175ea34df70c129d4e13f59b7e1c1d7a86dde2fc90c13a35618c`. To compare it with this repository, use [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 30.1.0 and rustup:

```bash
cd contract && stellar contract build && sha256sum target/wasm32v1-none/release/pilku.wasm
```

```bash
stellar contract fetch --id CDWWRIX6JRWSB4ADCC4N7G4ON4P3M44RODZMQTB4XCLWL5WUVDIDOCPT --network testnet --out-file live.wasm && sha256sum live.wasm
```

## How it works

The page reduces the ad to 128 × 128 pixels and sends all 49,152 bytes to the [contract](contract/src/lib.rs). The contract stores the ad that goes up, so the page shows exactly what the AI saw.

The [AI](contract/src/model.rs) uses whole numbers only, so every computer on the network gets the same score. It takes 149,604 bytes, stored in three parts. The contract accepts only parts that match hashes written in its code. Offers needed about 308 million instructions in our tests. Stellar allows 400 million in a transaction.

- `offer` sends an ad and a payment that covers the price. The change comes back in the same transaction.
- `answer` is the owner's yes or no to an ad that waits. Yes works only while the payment covers the current price, so a waiting ad can't push out someone who paid more.
- `withdraw` lets an advertiser stop waiting and take the payment back, even after the picture is gone.
- `look` returns the AI's answer without selling anything.

An ad's picture stays in the contract for about a week, then the ledger deletes it. The advertiser pays the network fee even when the ad is refused.

## How often the AI is right

We tested it on 3,145 photos kept out of training, each placed in a made-up ad with random colors and words. They were not real ads.

| What the photo shows | Goes up | Waits for the owner | Refused |
|---|---:|---:|---:|
| Alcohol (945) | 3.6% | 30.1% | 66.3% |
| Coffee, juice, tea and other drinks (700) | 57.1% | 33.9% | 9.0% |
| Other things (1,500) | 66.7% | 30.8% | 2.5% |

## Limits

- It can't read. A plain page that only says BEER went up in our tests.
- It confuses some drinks. Dark iced coffee in a glass is often refused.
- An ad stays up for about a week at most, and has no guaranteed time. Someone else can take the space right after a sale by paying the full starting price.
- Taking an ad down does not return the payment.
- One offer takes a large part of a ledger. In our test three offers fit in one ledger, so busy moments mean a wait.
- The rule is fixed in the contract. Another rule needs another AI.

## Check it

```bash
cd contract && cargo test
```

This walks through the whole page in Chrome or Chromium, with real test transactions. It takes about two minutes:

```bash
cd web && npm run build && (npm run preview &) && sleep 3 && CHROME=/path/to/chrome node ../tools/browser.mjs
```

To deploy your own copy, run `./tools/deploy.sh testnet`. For a private network instead, start one with Docker, wait about 40 seconds and run `./tools/deploy.sh local`:

```bash
docker run -d --rm --name pilku-local -p 8000:8000 stellar/quickstart:latest --local --enable rpc,horizon --limits testnet
```

The scripts that chose the photos, made the ads and trained the AI are in [tools/training](tools/training).

## Credits and license

[Apache-2.0](LICENSE). The font Archivo is under the [SIL Open Font License](web/public/Archivo-LICENSE.txt).

The AI learned from [Open Images](https://storage.googleapis.com/openimages/web/index.html) (photos CC BY 2.0, labels CC BY 4.0) and from the answers of a larger open model, [CLIP ViT-B/32 by LAION](https://huggingface.co/laion/CLIP-ViT-B-32-laion2B-s34B-b79K) (MIT).

The photos in the sample ads are CC0: [lemonade](https://stocksnap.io/photo/lemon-juice-HKVEPULXQZ) by WDnet Studio, [beer](https://www.rawpixel.com/image/5970747/cold-beer-glass) and [iced coffee](https://www.rawpixel.com/image/5928100/photo-image-background-public-domain-glass) from rawpixel.
