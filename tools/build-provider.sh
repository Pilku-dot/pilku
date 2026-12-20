#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
rustc +1.95.0 --edition=2021 --target wasm32v1-none --crate-type=cdylib \
  -C opt-level=3 -C target-feature=+simd128 -C panic=abort -C strip=symbols \
  tools/provider.rs -o web/src/provider.wasm
