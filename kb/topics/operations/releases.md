---
id: 20261220-releases
title: Releases
tags: [ops, security]
created: 2026-12-20
updated: 2026-12-20
related: [20261012-mobile-client, 20261008-testing, 20261008-running-locally]
summary: How every push to main becomes a GitHub release - version selection, the Windows and Android build jobs, APK signing secrets, and how to build the same artefacts locally.
---

# Releases

> Summary: How every push to main becomes a GitHub release - version selection, the Windows and Android build jobs, APK signing secrets, and how to build the same artefacts locally.

## Workflow (`.github/workflows/release.yml`)

Every push to `main` publishes a release, except pushes that only touch `kb/`, `docs/`, `design/` or Markdown. It can also be started by hand (`workflow_dispatch`); manual runs on other branches test and build without publishing. A `release` concurrency group runs one release at a time. A newer push waits instead of cancelling a build in progress.

1. **Version.** The next patch after the latest `v*` tag (v0.1.0, then v0.1.1, ...). When `tauri.conf.json` names a higher version, that version is used instead, so bump it there for minor and major releases. `scripts/set-version.mjs` stamps the version into `tauri.conf.json` and `desktop/package.json` in the CI checkout only. Tauri derives the installer version and the Android `versionCode` (major × 1,000,000 + minor × 1,000 + patch) from it. Android only installs an update with a higher `versionCode`.
2. **Tests** (Windows runner): `uv run pytest -q`, `pnpm typecheck`, `pnpm test`. A failure blocks the release. The test job installs the Codex and Gemini CLIs (pinned) from npm. Agent creation checks that the harness binary exists, and many tests create Codex or Gemini agents. Fakes replace the model calls, and the CLIs are not part of any release artefact.
3. **Windows** (`windows-latest`): `pnpm bundle`, which runs `scripts/build-backend.py` and `tauri build` with `tauri.release.conf.json`. It produces the NSIS `*_x64-setup.exe` and the `*_x64_en-US.msi`. The installers are not code-signed.
4. **Android** (`ubuntu-latest`, using the runner's preinstalled SDK plus NDK 30, platform 37 and build-tools 35 from `sdkmanager`): `pnpm tauri android build --apk --target aarch64`. Only arm64 is built, because all four ABIs take about four times as long. The job then runs `zipalign` and signs with `apksigner`.
5. **Release:** `gh release create v<version>` on the pushed commit, with fixed install notes followed by GitHub's generated notes.

## Signing secrets

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore (alias `lgt`) |
| `ANDROID_KEYSTORE_PASSWORD` | Store and key password |

Every APK must be signed with the same key, or phones refuse to install it as an update. The key is kept outside the repo. Losing it means users must uninstall before they can install a newer build. Without the secrets, the Android job fails with an error naming them.

## Building locally

- Windows: `cd desktop; pnpm bundle`. Output goes to `src-tauri/target/release/bundle/{nsis,msi}`.
- Android: set `JAVA_HOME` (JDK 21), `ANDROID_HOME` and `NDK_HOME`, then run `pnpm tauri android build --apk --target aarch64`. Tauri leaves the APK unsigned (`gen/android/app/build/outputs/apk/universal/release/`). Sign it with `zipalign -p 4`, then `apksigner sign --ks-key-alias lgt`. On Windows, call `java -jar build-tools/<v>/lib/apksigner.jar`, because `apksigner.bat` breaks on paths with spaces. The build touches the tracked `gen/android/gradlew` and `buildSrc/.kotlin`, so restore them afterwards with `git checkout`.
- Release APKs allow cleartext HTTP for local-network pairing; see [mobile client](../desktop/mobile-client.md).

## Related

- [Mobile client](../desktop/mobile-client.md) — what the APK contains, and local-network pairing.
- [Testing](testing.md) — the suites that gate a release.
- [Running locally](running-locally.md) — development builds, as opposed to release builds.
