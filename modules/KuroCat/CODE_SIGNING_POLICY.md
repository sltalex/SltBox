# Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Scope

This policy applies to official Windows binaries and installers published from the public [qianyiai/KuroCat](https://github.com/qianyiai/KuroCat) repository via GitHub Actions on GitHub-hosted runners:

- Main desktop executable (`KuroCat.exe`)
- Windows NSIS installer (`KuroCat-*-x64-setup.exe`)

Only binaries built directly from source code in this repository are submitted for signing.

## Team Roles

- **Authors / Committers**: [@qianyiai](https://github.com/qianyiai) (Aozhou Hao) and external open-source contributors via reviewed pull requests.
- **Reviewers**: [@qianyiai](https://github.com/qianyiai) (Aozhou Hao) — reviews all code changes and community pull requests before merging to `main`.
- **Approvers**: [@qianyiai](https://github.com/qianyiai) (Aozhou Hao) — reviews and approves release signing requests in SignPath.

## Build & Release Security

- All signed Windows releases are built exclusively on GitHub-hosted runners via [`.github/workflows/release.yml`](.github/workflows/release.yml).
- Production signing requests (`release-signing`) enforce SignPath Trusted Build System (`GitHub.com`) origin verification against `https://github.com/qianyiai/KuroCat.git`.
- Local developer builds are never signed with the SignPath Foundation production certificate.

## Privacy Policy

KuroCat is a local-first, free, open-source desktop companion:

- **No keystroke logging or transmission**: Global keyboard/mouse hooks are used solely in memory to drive on-screen pet animations and are never recorded to disk or transmitted over the network.
- **Automatic Password Privacy Guard**: When a password input field is focused, keystrokes are suppressed directly in the native Rust layer before reaching the UI or local OBS preview.
- **No hidden network reporting**: KuroCat does not send personal data or usage telemetry to external servers without explicit user action (such as checking for updates via the public release manifest).
