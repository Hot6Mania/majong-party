# Code Signing Policy

This project provides free, open-source Windows & Android binaries built transparently from source via GitHub Actions.

## Scope & Build Integrity

- Official Windows releases (`majong-party-setup-win-v*.exe`) and Android releases (`majong-party-v*.apk`) are built exclusively from commits and tags in `Hot6Mania/majong-party` using GitHub Actions workflows (`.github/workflows/windows-app.yml`, `.github/workflows/android-apk.yml`).
- Release builds do not include telemetry, adware, or undisclosed closed-source executables.

## Privacy & User Data

- All mahjong matches, replay reviews, and downloaded ONNX AI models are stored and processed strictly on the user's device.

## Maintainers & Security

- Maintainer: CheeseNabe (`Hot6Mania`, contact: `rnchemie@gmail.com`)
- Free code signing for Windows installers may be provided via SignPath Foundation when configured.
