# Pixel Court

Pixel Court lets a shop check photo enlargements before paying a provider. The shop can compare a few pixels with the output of the AI model specified in the order.

If the shop disputes a pixel, a Stellar contract calculates its brightness from the original photo. A confirmed difference refunds the whole order and transfers the provider’s deposit to the shop. After the review period, the provider can collect both amounts if no dispute succeeded and no request for a missing row is pending.

## How to run

Use Node.js 22.13.1 and npm 10 or a compatible release. Start each command in the project root. No wallet, API key or environment variables are required. The demo uses disposable accounts and test XLM only. Internet access is required for payments.

```bash
cd web && npm ci && npm run dev
```

Open the local URL printed by Vite. Your browser plays both roles and computes the enlargements on your device.

- **Review a delivery.** Select **Use a basic resize**, then **Check 5 random pixels**. For a batch, the browser checks one pixel in each of five photos. If it finds a difference, select **Dispute this pixel** to send it to the contract.
- **Reproduce the coffee example.** Select **Use one photo** before starting the basic resize. After a sample finds a difference, choose **Find the largest difference**. At (353, 243), the basic resize produced a brightness of 166 and the model produced 255.
- **Pay the provider.** Select **Use the AI model**, check the delivery and choose **Pay the provider** when the review period ends.
- **Compare a personal photo.** Select **Preview your own photo**. This runs locally without a payment. Disputes publish image rows, so only the [sample photos](fixtures/SOURCES.md) are used on the test network.

A small sample can miss isolated changes. **Show differences on the photo** and **Find the largest difference** compare every pixel in the photo under review.

The demo allows 45 seconds for review when you choose the AI model and 15 minutes when you choose a basic resize. Reloading the same tab can restore the order. Closing the tab can erase the temporary account keys.

## Verified on Stellar testnet

Contract [`CCTRCDUCEZXCQ7H7XMSMYE6WOWOZ7H44ZWJQ7GUIAYQ3UYYEDGSGJKXL`](https://stellar.expert/explorer/testnet/contract/CCTRCDUCEZXCQ7H7XMSMYE6WOWOZ7H44ZWJQ7GUIAYQ3UYYEDGSGJKXL)

These are separate testnet jobs. The first three transactions cover one batch with exactly one altered pixel. The batch dispute was 7,100 bytes and declared 166,605,393 instructions. Fees are amounts charged in these runs and can vary.

| Job | Transaction | Fee in test XLM |
|---|---|---:|
| 0 | [Shop locked 10 XLM for 20 photos](https://stellar.expert/explorer/testnet/tx/ab1fa793db4980cc96ad57af1d7f5695f3bc39679f92814ff20989e8cfd792b4) | 0.4317873 |
| 0 | [Provider committed the results and locked 20 XLM](https://stellar.expert/explorer/testnet/tx/53219c42ce07b0af2dc627556a7ab2499088cfb3c35f339a1ad3de6027eea22e) | 0.1945028 |
| 0 | [Photo 20, pixel (353, 243) returned 30 XLM to the shop](https://stellar.expert/explorer/testnet/tx/d1ae80702d703745a4952c5f66c8d622e49c3c133c48f1101cea6a8e87f57422) | 0.0073056 |
| 1 | [Shop requested a missing row](https://stellar.expert/explorer/testnet/tx/fc6fbe91cd5f61c87435b4dd1bc81f64647b6df289e42799964f486c171c5f44) | 0.0004012 |
| 1 | [Provider published the row](https://stellar.expert/explorer/testnet/tx/1a754e9ea059b238cdcd4d37d32b945706f71bf5245ce2c0f90b8affb87989bf) | 0.0010763 |
| 1 | [Published row proved the mismatch](https://stellar.expert/explorer/testnet/tx/551842da7d70c8a0cf9142437bf895145ff010fda85d8791a54e959f4090175b) | 0.0072524 |
| 2 | [No answer in time, shop refunded](https://stellar.expert/explorer/testnet/tx/fc579200d4829ae6bc04b6de68630891baa8574a9a389b0f3816ca75d7981d26) | 0.0008071 |
| 3 | [Honest provider paid after review](https://stellar.expert/explorer/testnet/tx/a9393888c7bbbcd6aee8b6a7280cfedc046f571decaa0dbe1094717a01c0cc14) | 0.0008071 |

## What the contract checks

The [contract](contract/src/lib.rs) accepts 1 to 100 photos. Each party records one ordered list of 32-byte fingerprints, one per photo. At 20 photos both lists together take 1,280 bytes. Each fingerprint is the root of a tree of row hashes. The photo’s position identifies the input and output to check.

A dispute provides up to 11 original rows, one delivered row and their proofs. The [contract model](contract/src/model.rs) uses integer arithmetic to compute one brightness value from an 11 × 11 neighborhood. Anyone may submit evidence. A successful dispute always pays the original buyer.

### Missing photos

If the provider misses the delivery deadline without recording any results, the buyer can cancel. If the provider recorded the results but a photo is missing, the buyer can request up to three rows per order through the [client](web/src/chain.js).

Each request pauses payment. The provider has 60 seconds to publish the row and its proof. The buyer then has at least 60 seconds to review it. If the provider misses the deadline, anyone can trigger a refund of both amounts to the buyer. In the end-to-end test, the buyer pays the request fee and the provider pays the response fee.

This check covers only the requested rows. It cannot guarantee delivery of every file.

### Model limits

The prototype supports a single model that triples the width and height of a grayscale photo. The largest input is 224 × 224 pixels. The contract can confirm a difference in brightness. It cannot tell which software produced the result or why it differs. The demo handles both sides of the order in one browser and does not transfer files between devices.

## Reproduce the checks

After the web install, run the browser logic tests, including all 451,584 reference pixels, and build the static site in `web/dist`.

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

[Apache-2.0](LICENSE). The [ONNX Model Zoo super-resolution model](https://huggingface.co/onnxmodelzoo/super-resolution-10) is Apache-2.0. We converted the weights to integers with [the reference script](tools/make_fixtures.py). The [sample photos](fixtures/SOURCES.md) are CC0. Archivo is distributed under the [SIL Open Font License](web/public/Archivo-LICENSE.txt). [opML](https://arxiv.org/abs/2401.17555) and [Verde](https://arxiv.org/abs/2502.19405) inspired the idea of recalculating only the disputed part of the work.
