#!/usr/bin/env sh
# Builds ../src/stream.wasm. With --check, only says whether the committed file is what this source builds.
set -eu
cd "$(dirname "$0")"
home=${CARGO_HOME:-$HOME/.cargo}
# No path of this machine goes into the file, so every machine builds the same bytes.
export RUSTFLAGS="--remap-path-prefix=$home=/cargo --remap-path-prefix=$(pwd)=/stream"
CARGO_TARGET_DIR=$(pwd)/target cargo build --release --locked --target wasm32-unknown-unknown
built=target/wasm32-unknown-unknown/release/tasks_stream.wasm
if [ "${1:-}" = --check ]; then
  cmp "$built" ../src/stream.wasm
else
  cp "$built" ../src/stream.wasm
fi
