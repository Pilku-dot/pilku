# Pilku

[Try Pilku on Stellar testnet](https://pilku.vercel.app/). Order an enlargement of your own photo with test XLM. No wallet is required.

Pilku lets you check a photo enlargement before the provider gets paid. You can compare a few pixels with the output of the AI model specified in the order. The [worked example](https://pilku.vercel.app/example.html) shows the same check for a shop that ordered 20 photos.

If the buyer disputes a pixel, a Stellar contract calculates its brightness from the original photo. A confirmed difference refunds the whole order and transfers the provider’s deposit to the buyer. After the review period, the provider can collect both amounts if no dispute succeeded and no request for a missing row is pending.

The name comes from the Finnish *pilkku*, a word for a dot or a comma, with one k left out. Pilku settles a dispute by checking a single dot of a photo.

## Why sample the work

A shop paid a provider to enlarge its catalog photos with a specific AI model. A thumbnail can’t tell the shop whether the provider used that model or a basic resize.

On one computer, the shop could check ten photos in about 80 ms at either order size. These approximate times include fingerprinting ten delivered photos and checking one pixel in each. They exclude downloads, drawing and network activity.

| Photos | Redo the order | Fingerprint 10 photos | Check 10 pixels | Total check | Redo / check |
|---:|---:|---:|---:|---:|---:|
| 20 | 1,700 ms | 53 ms | 29 ms | 83 ms | 21× |
| 100 | 8,500 ms | 48 ms | 30 ms | 78 ms | 110× |

In smooth areas the AI and a basic resize often give the same brightness, so not every pixel can reveal a substitution. Across our 20 sample photos, between 20% and 63% of the pixels differed. From those shares we calculated the chance of finding a mismatch. We haven’t tested these rates.

| The provider used a basic resize on | 10 checks | 25 checks |
|---|---:|---:|
| all 20 photos of an order | 99% | – |
| 20 of 100 photos | 57% | 89% |

This small model is cheap to rerun. Sampling could save more work on large sets of microscope or satellite images. We haven’t tested those uses or larger models. Larger models would need a different way to settle disputes.

[VeriCompute](https://github.com/Isomkevin/VeriCompute#readme) requires a cryptographic proof of computation before each payout. Pilku needs no such proof for an undisputed order. The contract recalculates one pixel only during a dispute. That approach depends on a fixed model and someone checking the delivery before the deadline.

## How to run

Use Node.js 22.13.1 and npm 10 or a compatible release. Start each command in the project root. No wallet, API key or environment variables are required. The demo uses disposable accounts and test XLM only. Internet access is required for payments.

```bash
cd web && npm ci && npm run dev
```

Open the local URL printed by Vite. Your browser plays both roles and computes the enlargements on your device.

### Enlarge your own photo

1. Choose a photo or use the sample. The page reduces photos over 1,050 pixels on the longest side.
2. Order it for 10 test XLM. A test provider locks 20 XLM and delivers. It picks at random between the agreed AI and a basic resize, and the page does not say which.
3. Check 25 random pixels. If one is wrong, dispute it and receive 30 XLM. If all match, download the photo. The provider gets paid when the two-minute review ends.

The page cuts the photo into overlapping 224 × 224 tiles, and the contract treats each tile as one photo of the order. The model enlarges brightness only. The page enlarges color with an ordinary resize and combines the two. Pilku does not check color.

Photos stay in the browser. A dispute publishes up to 15 brightness rows from one tile of the original and one row of the delivery on the public test network. Closing or reloading the tab abandons an open order.

### Worked example

Open `/example.html`. Here you choose what the provider delivers.

- **Review a delivery.** Select **A basic resize instead of the agreed AI**, then **Check 10 random pixels**. For a batch, the browser checks one pixel in each of ten photos. If it finds a difference, select **Dispute this pixel** to send it to the contract.
- **Reproduce the coffee example.** Select **Use one photo** before starting the basic resize. After a sample finds a difference, choose **Find the largest difference**. At (244, 377), the basic resize produced a brightness of 131 and the model produced 248.
- **Pay the provider.** Select **The agreed AI enlargement**, check the delivery and choose **Pay the provider** when the review period ends.
- **Claim a missing delivery.** Select **No photos** and **Request a row**. The provider stays silent. After the 30-second deadline and network confirmation, select **Claim 30 test XLM**. The countdown survives a reload in the same tab.
- **Compare a personal photo.** Select **Preview your own photo**. This runs locally without a payment. The example uses only [sample photos](fixtures/SOURCES.md) for orders.

A small sample can miss isolated changes. **Show differences on the photo** and **Find the largest difference** compare every pixel in the photo under review.

The example allows 45 seconds for review when you choose the AI model and 15 minutes when you choose a basic resize. Reloading the same tab can restore the order. Closing the tab can erase the temporary account keys.

## Verified on Stellar testnet

Contract [`CC467MSMMAHEIGAOU5LGJKTO2D4L2VKRBOLYGTBUIFIAWHYPYSYM6F6T`](https://stellar.expert/explorer/testnet/contract/CC467MSMMAHEIGAOU5LGJKTO2D4L2VKRBOLYGTBUIFIAWHYPYSYM6F6T)

The contract’s source keeps its first name, `pixel_court`. Its compiled file matches the deployed one. Both have the SHA-256 hash `8598b26280f905451698761db4a0985849787ddc68ee8f9b5fab98633ffe8da3`. To compare them, use Stellar CLI 30.1.0.

```bash
cd contract && stellar contract build && sha256sum target/wasm32v1-none/release/pixel_court.wasm
stellar contract fetch --id CC467MSMMAHEIGAOU5LGJKTO2D4L2VKRBOLYGTBUIFIAWHYPYSYM6F6T --network testnet --out-file live.wasm && sha256sum live.wasm
```

These are separate testnet jobs. The first three transactions cover one batch with exactly one altered pixel. The batch dispute was 8,932 bytes and declared 103,000,368 instructions. A transaction can use 400 million. Fees are amounts charged in these runs and can vary.

| Job | Transaction | Fee in test XLM |
|---|---|---:|
| 3 | [Shop locked 10 XLM for 20 photos](https://stellar.expert/explorer/testnet/tx/cd972ec45536a2e2cea9fab069e8461e4bab8c4de0f9c2e33200e2aea3d9bedc) | 0.4751910 |
| 3 | [Provider committed the results and locked 20 XLM](https://stellar.expert/explorer/testnet/tx/dcc0ac3efe52f9d4909c93c354b78c79741c7c5817253853cde2155773ddc05e) | 0.2472506 |
| 3 | [Photo 20, pixel (353, 243) returned 30 XLM to the shop](https://stellar.expert/explorer/testnet/tx/47de8732ebad8ca326fc0066b86bfbba1242ceb78923ded9dfb6b5ccbeb3c268) | 0.0057981 |
| 5 | [Shop requested a missing row](https://stellar.expert/explorer/testnet/tx/f6c8435800d459e81d8fc00057b30156ae0a10dcd20c2d6a1e41a9f82d3182cc) | 0.0004021 |
| 5 | [Provider published the row](https://stellar.expert/explorer/testnet/tx/fa0201d3b7e6fa9983563c886576f5abb9dd4c66cce3d5556054d442623dca91) | 0.0010771 |
| 5 | [Published row proved the mismatch](https://stellar.expert/explorer/testnet/tx/fd5efdeac44b141df66398f46bbc0b331684d10a63714b8826551bb082bc4b69) | 0.0057448 |
| 6 | [No answer in time, shop refunded](https://stellar.expert/explorer/testnet/tx/37d659ee1514eee81d40b4b3dfd0546caff75447a2e5c552d7708ef49f1f93da) | 0.0008077 |
| 7 | [Honest provider paid after review](https://stellar.expert/explorer/testnet/tx/07fab2394de59c85c3dec484f2f7c6f41a1a7ed08b8808ad073f1a026d3642cc) | 0.0008077 |

## What the contract checks

The [contract](contract/src/lib.rs) accepts 1 to 100 photos. Each party records one ordered list of 32-byte fingerprints, one per photo. At 20 photos both lists together take 1,280 bytes. Each fingerprint is the root of a tree of row hashes. The photo’s position identifies the input and output to check.

A dispute provides up to 15 original rows, one delivered row and their proofs. The [contract model](contract/src/model.rs) uses integer arithmetic to compute one brightness value from a 15 × 15 neighborhood. Near the edges it repeats the outermost pixels. Anyone may submit evidence. A successful dispute always pays the original buyer.

### Missing photos

If the provider misses the delivery deadline without recording any results, the buyer can cancel. If the provider recorded the results but a photo is missing, the buyer can request up to three rows per order through the [client](web/src/chain.js).

The buyer sets the response time when opening the order. The provider can check the terms before accepting them by delivering and depositing funds. The contract allows 1 second to 24 hours. For a real order the parties should agree on hours so the provider can respond even if a request arrives overnight. The worked example uses 30 seconds and the photo page uses 60. The test script uses 30 or 60 seconds.

A request pauses payment. The provider must publish the row and its proof before the deadline. After a valid answer, the buyer has at least the agreed response time to review it. If the deadline passes without an answer, anyone can trigger a refund of both amounts to the buyer. In the test script the buyer pays the request fee and the provider pays the response fee.

This check covers only the requested rows. It cannot guarantee delivery of every file.

### The model

We trained this model for the project, because the public one we started with looked no better than an ordinary resize. It has 49,386 weights in 53,094 bytes. The training photos are 400 quality images from Wikimedia Commons marked CC0 or public domain, [listed here](tools/training-photos.txt).

We shrank 29 photos kept out of training to a third of their size, enlarged them and compared them with the originals. Higher numbers are closer to the original.

| How the photo was shrunk | Lanczos resize | First public model | This model |
|---|---:|---:|---:|
| Area average | 22.7 dB | 22.4 dB | 23.5 dB |
| Bicubic | 22.8 dB | 22.8 dB | 23.7 dB |
| Lanczos, saved as JPEG | 22.7 dB | 22.2 dB | 23.3 dB |

[The training script](tools/train_model.py) takes about 30 minutes on a desktop processor. It stops by the clock, so a new run makes a similar model but not the same file. The contract accepts only the deployed one.

```bash
uv run tools/train_model.py photos new-model.bin
```

### Limits

The prototype supports a single model that triples the width and height of a grayscale photo. The contract’s largest input is 224 × 224 pixels, so the page splits larger photos into tiles. The model makes edges cleaner and sharper but does not invent lost detail, so textures such as fur stay smooth. The contract can confirm a difference in brightness. It cannot tell which software produced the result or why it differs. The demo handles both sides of the order in one browser and does not transfer files between devices.

## Reproduce the checks

After installing the web dependencies, run the [local benchmark](tools/measure.mjs). We used Node.js 22.13.0 on Linux x64. After one warm-up, the script enlarges the 20 sample photos five times. The median gives the 20-photo time. The sum gives the 100-photo time, with the same 20 samples repeated five times. For each size, the script reports the median of five combined checks and its breakdown. The page times the model calculations alone.

```bash
node tools/measure.mjs
```

After the web install, run the browser logic tests, including all 451,584 reference pixels and the tile joins, and build the static site in `web/dist`.

```bash
cd web && npm test && npm run build
```

Run the live testnet scenarios with temporary accounts. This takes a few minutes and includes a real wait for the response and review deadlines.

```bash
cd web && npm run e2e
```

With rustup and Rust 1.95.0, run the contract tests. The toolchain file includes the WebAssembly target.

```bash
cd contract && cargo test
```

Rebuild the browser worker’s bundled model runner from [Rust source](tools/provider.rs) with that toolchain.

```bash
./tools/build-provider.sh
```

[Stellar testnet resets](https://developers.stellar.org/docs/networks) can erase deployments. The [deployment script](tools/deploy.sh) uses Stellar CLI 30.1.0 to deploy a fresh testnet contract, install the model and update [the client configuration](web/src/deployment.json). After a reset, rerun the live tests, replace the links above and rebuild the site.

## Credits and license

[Apache-2.0](LICENSE). The [sample photos](fixtures/SOURCES.md) are CC0. Archivo is distributed under the [SIL Open Font License](web/public/Archivo-LICENSE.txt). [opML](https://arxiv.org/abs/2401.17555) and [Verde](https://arxiv.org/abs/2502.19405) inspired the idea of recalculating only the disputed part of the work.
