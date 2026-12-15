#!/usr/bin/env bash
# Exercise production file transfer, crypto and thumbnail cache code without Android, GTK or a real SD card.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d "${TMPDIR:-/tmp}/vh-picker-test.XXXXXXXX")
trap 'case "$fixture" in "${TMPDIR:-/tmp}"/vh-picker-test.*) rm -rf -- "$fixture";; esac' EXIT
cp "$repo/src-tauri/src/"{video_browser,file_transfer,vault_recovery,crypto,thumbnail_cache}.rs "$fixture/"
printf 'mod file_transfer;\nmod video_browser;\nmod vault_recovery;\nmod crypto;\nmod thumbnail_cache;\n' > "$fixture/lib.rs"
printf '[package]\nname="vh-picker-test"\nversion="0.0.0"\nedition="2021"\n[dependencies]\naes-gcm="0.10"\nsha2="0.10"\nrand="0.8"\ntempfile="3"\nrustix={version="1",features=["fs"]}\nserde={version="1",features=["derive"]}\n[lib]\npath="lib.rs"\n' > "$fixture/Cargo.toml"
cargo test --lib --manifest-path "$fixture/Cargo.toml"
