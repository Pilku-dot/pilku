#!/usr/bin/env bash
# Builds the contract and installs it, with its model, on Stellar's test network.
# The deployer is a throwaway test account kept in .secrets (not in the repo).
set -euo pipefail
cd "$(dirname "$0")/.."
CONFIG="$PWD/.secrets"
mkdir -p "$CONFIG"

(cd contract && stellar contract build)
stellar keys address deployer --config-dir "$CONFIG" >/dev/null 2>&1 ||
  stellar keys generate deployer --network testnet --fund --config-dir "$CONFIG"

TOKEN=$(stellar contract id asset --asset native --network testnet --config-dir "$CONFIG")
ID=$(stellar contract deploy \
  --wasm contract/target/wasm32v1-none/release/pixel_court.wasm \
  --source deployer --network testnet --config-dir "$CONFIG" \
  -- --token "$TOKEN")
stellar contract invoke --id "$ID" --source deployer --network testnet --config-dir "$CONFIG" \
  -- install --model-file-path fixtures/model.bin

printf '{\n  "network": "testnet",\n  "contract": "%s",\n  "token": "%s"\n}\n' "$ID" "$TOKEN" > web/src/deployment.json
cat web/src/deployment.json
