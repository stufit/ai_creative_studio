#!/usr/bin/env bash
# Build the Apple Vision product check into the model pack directory of profile applevision.productcheck.
# The runner refuses a binary whose recorded source hash differs from this source.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="${ACS_LOCAL_HOME:-$HOME/AIStudio}/models/apple-vision-productcheck"
mkdir -p "$dest"
swiftc -O -o "$dest/productcheck.tmp" "$here/productcheck.swift"
mv "$dest/productcheck.tmp" "$dest/productcheck"
shasum -a 256 "$here/productcheck.swift" | cut -d' ' -f1 > "$dest/source.sha256"
echo "built $dest/productcheck ($(cat "$dest/source.sha256"))"
