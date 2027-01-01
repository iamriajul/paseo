#!/usr/bin/env bash
# Publishes dist/ as the GitHub release of the version in Cargo.toml. CI runs this on main.
set -euo pipefail

cd "$(dirname "$0")/.."
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -1)"
tag="whatsapp-call-v$version"

if gh release view "$tag" >/dev/null 2>&1; then
  echo "$tag is already published. The daemon pins its checksums, so it cannot change." >&2
  echo "Raise the version in Cargo.toml instead." >&2
  exit 1
fi

cd dist
sha256sum paseo-whatsapp-call-linux-x64 paseo-whatsapp-call-linux-arm64 | tee SHA256SUMS
{
  echo "The program Paseo uses to call you on WhatsApp. Paseo downloads it by itself."
  echo
  echo '```'
  cat SHA256SUMS
  echo '```'
} >notes.md

# A prerelease can never become releases/latest, which the app and the daemon read for updates.
gh release create "$tag" \
  --target "$GITHUB_SHA" \
  --title "WhatsApp call helper $version" \
  --notes-file notes.md \
  --prerelease \
  --latest=false \
  paseo-whatsapp-call-linux-x64 \
  paseo-whatsapp-call-linux-arm64 \
  SHA256SUMS \
  THIRD-PARTY-LICENSES.txt
cat notes.md >>"$GITHUB_STEP_SUMMARY"
