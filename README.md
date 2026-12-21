# Pilku

[Try Pilku on Stellar testnet](https://pilku.vercel.app/). The demo uses sample photos and test XLM. No wallet is required.

Pilku lets a shop check photo enlargements before paying a provider. The shop can compare a few pixels with the output of the AI model specified in the order.

If the shop disputes a pixel, a Stellar contract calculates its brightness from the original photo. A confirmed difference refunds the whole order and transfers the provider’s deposit to the shop. After the review period, the provider can collect both amounts if no dispute succeeded and no request for a missing row is pending.

The name comes from the Finnish *pilkku*, a word for a dot or a comma, with one k left out. Pilku settles a dispute by checking a single dot of a photo.

## Why sample the work

A shop paid a provider to enlarge its catalog photos with a specific AI model. A thumbnail can’t tell the shop whether the provider used that model or a basic resize.

On one computer, the shop could check five photos in about 30 ms at either order size. These approximate times include fingerprinting five delivered photos and checking one pixel in each. They exclude downloads, drawing and network activity.

| Photos | Redo the order | Fingerprint 5 photos | Check 5 pixels | Total check | Redo / check |
|---:|---:|---:|---:|---:|---:|
| 20 | 4,000 ms | 24 ms | 8 ms | 32 ms | 130× |
| 100 | 20,100 ms | 21 ms | 8 ms | 29 ms | 700× |

Five checks are likely to catch a basic resize across most of an order. If the provider used a basic resize on only 20 of 100 photos, the chance of finding a mismatch is **about 59% with five checks** and **about 99% with 25**. We calculated these odds for one random pixel per distinct photo. We assumed about 80.8% of pixels would differ on each substituted photo, the average we measured across six sample images with the edges cropped out. We haven’t tested the detection rates.

This small model is cheap to rerun. Sampling could save more work on large sets of microscope or satellite images. We haven’t tested those uses or larger models. Larger models would need a different way to settle disputes.

[VeriCompute](https://github.com/Isomkevin/VeriCompute#readme) requires a cryptographic proof of computation before each payout. Pilku needs no such proof for an undisputed order. The contract recalculates one pixel only during a dispute. That approach depends on a fixed model and someone checking the delivery before the deadline.

## How to run

Use Node.js 22.13.1 and npm 10 or a compatible release. Start each command in the project root. No wallet, API key or environment variables are required. The demo uses disposable accounts and test XLM only. Internet access is required for payments.

```bash
cd web && npm ci && npm run dev
```

Open the local URL printed by Vite. Your browser plays both roles and computes the enlargements on your device.

- **Review a delivery.** Select **A basic resize instead of the agreed AI**, then **Check 5 random pixels**. For a batch, the browser checks one pixel in each of five photos. If it finds a difference, select **Dispute this pixel** to send it to the contract.
- **Reproduce the coffee example.** Select **Use one photo** before starting the basic resize. After a sample finds a difference, choose **Find the largest difference**. At (353, 243), the basic resize produced a brightness of 166 and the model produced 255.
- **Pay the provider.** Select **The agreed AI enlargement**, check the delivery and choose **Pay the provider** when the review period ends.
- **Claim a missing delivery.** Select **No photos** and **Request a row**. The provider stays silent. After the 30-second deadline and network confirmation, select **Claim 30 test XLM**. The countdown survives a reload in the same tab.
- **Compare a personal photo.** Select **Preview your own photo**. This runs locally without a payment. Disputes publish image rows, so only the [sample photos](fixtures/SOURCES.md) are used on the test network.

A small sample can miss isolated changes. **Show differences on the photo** and **Find the largest difference** compare every pixel in the photo under review.

The demo allows 45 seconds for review when you choose the AI model and 15 minutes when you choose a basic resize. Reloading the same tab can restore the order. Closing the tab can erase the temporary account keys.

## Verified on Stellar testnet

Contract [`CCD6WTW7CM3MESGU3Y4M2OXJXOZGQLTQSH4F6POZ5AWLPTIYGFI3TWEH`](https://stellar.expert/explorer/testnet/contract/CCD6WTW7CM3MESGU3Y4M2OXJXOZGQLTQSH4F6POZ5AWLPTIYGFI3TWEH)

The contract’s source keeps its first name, `pixel_court`. Renaming it would change the compiled file, which currently matches the deployed one. Both have the SHA-256 hash `83c436799d094aee4c577c9f567fb65fdbf64d58921341a4b4611e9e1785f7e6`. To compare them, use Stellar CLI 30.1.0.

```bash
cd contract && stellar contract build && sha256sum target/wasm32v1-none/release/pixel_court.wasm
stellar contract fetch --id CCD6WTW7CM3MESGU3Y4M2OXJXOZGQLTQSH4F6POZ5AWLPTIYGFI3TWEH --network testnet --out-file live.wasm && sha256sum live.wasm
```

These are separate testnet jobs. The first three transactions cover one batch with exactly one altered pixel. The batch dispute was 7,100 bytes and declared 166,613,703 instructions. Fees are amounts charged in these runs and can vary.

| Job | Transaction | Fee in test XLM |
|---|---|---:|
| 4 | [Shop locked 10 XLM for 20 photos](https://stellar.expert/explorer/testnet/tx/d37c8be3d8431869ec4ae18d19e41b117d4481f72ca159b5a33126cdef69ef75) | 0.4107898 |
| 4 | [Provider committed the results and locked 20 XLM](https://stellar.expert/explorer/testnet/tx/065092609b79386cac6c479bc20110f977057bf04a57e4c34f47c90f58c0a1c1) | 0.2137848 |
| 4 | [Photo 20, pixel (353, 243) returned 30 XLM to the shop](https://stellar.expert/explorer/testnet/tx/f739c162745f34918bbabd3a9e00da1bd0985978749d3802e9064eb1b262c444) | 0.0073072 |
| 5 | [Shop requested a missing row](https://stellar.expert/explorer/testnet/tx/d6c2362ac7f5f0028fe963a564794125b734d0c663f9aa26d7dd10301d68e9a7) | 0.0004027 |
| 5 | [Provider published the row](https://stellar.expert/explorer/testnet/tx/8566b27994323243fd674710a5bdd28943f695b4dfa584991e6d0f32805ac648) | 0.0010779 |
| 5 | [Published row proved the mismatch](https://stellar.expert/explorer/testnet/tx/0bcf6e90992be896c101a8f14df9596cd7d590b9a5507e8eeeedd0ef6f8070fc) | 0.0072539 |
| 6 | [No answer in time, shop refunded](https://stellar.expert/explorer/testnet/tx/be26b3698110d5c984607f87ad19d73cc16418986fd86a817832cfe7d81056c7) | 0.0008086 |
| 7 | [Honest provider paid after review](https://stellar.expert/explorer/testnet/tx/7b09ebe06e56713a0924d4281ea98ca8a07b01469589fbf9cd66baa20e5890ba) | 0.0008086 |

## What the contract checks

The [contract](contract/src/lib.rs) accepts 1 to 100 photos. Each party records one ordered list of 32-byte fingerprints, one per photo. At 20 photos both lists together take 1,280 bytes. Each fingerprint is the root of a tree of row hashes. The photo’s position identifies the input and output to check.

A dispute provides up to 11 original rows, one delivered row and their proofs. The [contract model](contract/src/model.rs) uses integer arithmetic to compute one brightness value from an 11 × 11 neighborhood. Anyone may submit evidence. A successful dispute always pays the original buyer.

### Missing photos

If the provider misses the delivery deadline without recording any results, the buyer can cancel. If the provider recorded the results but a photo is missing, the buyer can request up to three rows per order through the [client](web/src/chain.js).

The buyer sets the response time when opening the order. The provider can check the terms before accepting them by delivering and depositing funds. The contract allows 1 second to 24 hours. For a real order the parties should agree on hours so the provider can respond even if a request arrives overnight. The browser demo uses 30 seconds. The test script uses 30 or 60 seconds.

A request pauses payment. The provider must publish the row and its proof before the deadline. After a valid answer, the buyer has at least the agreed response time to review it. If the deadline passes without an answer, anyone can trigger a refund of both amounts to the buyer. In the test script the buyer pays the request fee and the provider pays the response fee.

This check covers only the requested rows. It cannot guarantee delivery of every file.

### Model limits

The prototype supports a single model that triples the width and height of a grayscale photo. The largest input is 224 × 224 pixels. The contract can confirm a difference in brightness. It cannot tell which software produced the result or why it differs. The demo handles both sides of the order in one browser and does not transfer files between devices.

## Reproduce the checks

After installing the web dependencies, run the [local benchmark](tools/measure.mjs). We used Node.js 22.13.1 on Linux x64. After one warm-up, the script enlarges the 20 sample photos five times. The median gives the 20-photo time. The sum gives the 100-photo time, with the same 20 samples repeated five times. For each size, the script reports the median of five combined checks and its breakdown. The page times the model calculations alone.

```bash
node tools/measure.mjs
```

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
