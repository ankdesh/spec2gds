# Pinned Harness archives

The pinned inventory for `0.2.3-ankdesh.22` contains 323 original npm archives.
Those archives total 32,779,241 bytes. They are application dependencies.

`../../releases/harness-release-manifest.json` records each archive filename,
version, SHA-256, SHA-512 integrity value, and licence files. Its checksum is pinned
in `../../harness.lock.json`. The archives retain their original licence files and
third-party notices. Do not edit or repack them.

From the repository root, run:

```sh
scripts/setup-all.sh
```

For Assistant dependencies alone, run:

```sh
npm --prefix ai-assistant run install:packages
```

The installer verifies all archives before npm extracts them into `node_modules`.
No GitHub package token is needed. Public npm dependencies still require network
access. The current native addon targets Linux x86-64 with glibc.

For release updates, use `scripts/adopt-harness-release.mjs` with the promoted
release and its consumer verification evidence. Include the original archives
beside the release manifest. See `docs/harness-packages.md` at the repository root.
