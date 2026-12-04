#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
# Keep the release toolchain entirely within the runner's temporary directory.
set -euo pipefail
umask 077
: "${GITHUB_PATH:?GitHub Actions path file required}" "${RUNNER_TEMP:?runner temp directory required}"

version=10.6p2
# https://www.openssh.org/txt/release-10.6p2 (the upstream SHA-256 is base64-encoded).
sha256=9ae44872090cf2f06b3cf9ff147e7f16f309671340763ed2f99248398ae29d5b
work=$(mktemp -d "$RUNNER_TEMP/pagehaven-openssh-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cd "$work"
archive="openssh-$version.tar.gz"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 3 --connect-timeout 15 --max-time 120 \
  "https://cdn.openbsd.org/pub/OpenBSD/OpenSSH/portable/$archive" --output "$archive"
printf '%s  %s\n' "$sha256" "$archive" | sha256sum --check --strict
tar -xzf "$archive"
cd "openssh-$version"
./configure --sysconfdir=/etc/ssh
make -j2 ssh ssh-keygen
bin=$(mktemp -d "$RUNNER_TEMP/pagehaven-openssh-bin.XXXXXXXX")
install -m 755 ssh ssh-keygen "$bin/"
export PATH="$bin:$PATH"

# Check exactly the binaries later steps will see, with no release secrets or remotes.
ssh -Q key | grep -Fx 'ssh-mldsa44-ed25519'
ssh-keygen -q -t mldsa44-ed25519 -N '' -f "$work/probe-key"
read -r algorithm key _ < "$work/probe-key.pub"
printf 'probe@pagehaven.invalid %s %s\n' "$algorithm" "$key" > "$work/allowed-signers"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init --quiet "$work/proof"
cd "$work/proof"
git -c user.name=Pagehaven -c user.email=probe@pagehaven.invalid -c gpg.format=ssh \
  -c user.signingkey="$work/probe-key" commit -q -S --allow-empty -m 'CI signing capability check'
git -c gpg.format=ssh -c gpg.ssh.allowedSignersFile="$work/allowed-signers" verify-commit HEAD
printf '%s\n' "$bin" >> "$GITHUB_PATH"
