#!/usr/bin/env bash
# Builds the release program for this computer's processor and checks what came out.
#
# It compiles inside manylinux_2_28, so the result runs on glibc 2.28 and newer: the same floor as
# the Node.js that runs the daemon. The Rust toolchain comes from the outside, unchanged.
set -euo pipefail

cd "$(dirname "$0")/.."
newest_glibc="2.28"

case "$(uname -m)" in
  x86_64)
    image="quay.io/pypa/manylinux_2_28_x86_64@sha256:25f75f7332e4b98ba5076ee23a4214d7e4234a558dd926fc547dac0b6f7400be"
    name="paseo-whatsapp-call-linux-x64"
    ;;
  aarch64)
    image="quay.io/pypa/manylinux_2_28_aarch64@sha256:457de0f08c04a2e0ad0949feb63463c9793f112da2c169fdb8d224c9b5ea7627"
    name="paseo-whatsapp-call-linux-arm64"
    ;;
  *)
    echo "unsupported processor: $(uname -m)" >&2
    exit 1
    ;;
esac

toolchain="$(rustc --print sysroot)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
cargo fetch --locked

# No network: everything the build may use is in Cargo.lock and has been fetched.
docker run --rm --network none \
  --user "$(id -u):$(id -g)" \
  --volume "$PWD:/src" --workdir /src \
  --volume "$toolchain:/toolchain:ro" \
  --volume "$cargo_home/registry:/cargo/registry" \
  --volume "$cargo_home/git:/cargo/git" \
  --env CARGO_HOME=/cargo --env HOME=/tmp --env CARGO_TARGET_DIR=/src/target/manylinux \
  "$image" \
  bash -c 'export PATH="/toolchain/bin:$PATH" && cargo build --release --locked --offline'

mkdir -p dist
install -m 0755 target/manylinux/release/paseo-whatsapp-call "dist/$name"

needs="$(objdump -T "dist/$name" | grep -oE 'GLIBC_[0-9.]+' | sort -Vu | tail -1)"
echo "$name needs $needs"
if [[ "$(printf '%s\n' "GLIBC_$newest_glibc" "$needs" | sort -V | tail -1)" != "GLIBC_$newest_glibc" ]]; then
  echo "$name needs a newer glibc than $newest_glibc" >&2
  exit 1
fi
# Only the C library may be linked from the outside.
if objdump -p "dist/$name" | awk '/NEEDED/{print $2}' |
  grep -vE '^(libc|libm|libdl|libpthread|librt|libgcc_s|ld-linux-[a-z0-9-]+)\.so\.[0-9]+$'; then
  echo "$name links a library that other computers may not have" >&2
  exit 1
fi

state="$(mktemp -d)"
answer="$("dist/$name" --state-dir "$state" </dev/null)"
rm -rf "$state"
echo "$answer"
grep -q '"type":"ready","protocol":1' <<<"$answer"
