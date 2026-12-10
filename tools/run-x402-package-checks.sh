#!/bin/sh
# Install the already-built tarball in a clean directory and grade it.
# Requires node, npm, and a completed `npm run build` in this repo.
# Does not publish. Talks only to 127.0.0.1 once the packages are installed.
set -eu
root=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
dest=${TMPDIR:-/tmp}/spendpreflight-x402-package-checks
rm -rf "$dest"
mkdir -p "$dest/pack" "$dest/sandbox"
(cd "$root" && npm pack --pack-destination "$dest/pack")
tarball=$(ls "$dest/pack"/spendpreflight-*.tgz)
cp "$root/tools/x402-package-checks.mjs" "$dest/sandbox/x402-package-checks.mjs"
cd "$dest/sandbox"
npm init -y >/dev/null
npm install "$tarball" x402-conformance-svm@1.6.0 @x402/fetch@2.28.0 @x402/core@2.28.0
node x402-package-checks.mjs
