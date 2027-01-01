# Fork Release Pipeline

This is the low-plumbing path for maintaining a personal fork that carries local patches while still regularly pulling upstream changes.

## Required sequence

Always ship fork work in this order. Do not skip steps.

1. **Open a PR** from the feature branch into `main`.
2. **Merge the PR** into `main`.
3. **Check the Claude Code contract** on the box that runs the daemon, with the Claude Code it will launch: `npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.cache-warm-fork.local.e2e.test.ts`. A failure means a Claude Code upgrade broke what the v2 fork warm-up relies on ([the v2 contract check](fork-decisions.md#claude-prompt-cache-warming)); fix it or keep the host on v1 before releasing.
4. **Release from `main`** by tagging the merge commit (or dispatching workflows with `checkout_ref` set to `main` / that merge SHA).

Rules:

- Never push a `v*` release tag from an unmerged feature branch.
- Never treat a local commit or feature-branch HEAD as the release target when `main` does not contain it yet.
- If you already pushed a tag too early, delete the tag and any half-built GitHub Release, merge the PR, then recreate the tag on the `main` merge commit and push it again.
- Version bumps for fork releases live in the tag / workflow inputs. Do not land package-version churn on the feature PR just to cut a release.

After the tag is on `main`, the tag-triggered workflows build the [release targets](#release-targets) the repository enables: macOS Apple silicon, the Android APK and the npm packages unless you change it. You can also dispatch those workflows manually with the same tag and `checkout_ref=main`.

## Release targets

The `RELEASE_TARGETS` repository variable lists what a `vX.Y.Z` tag builds, comma-separated. When it is unset, a tag builds `desktop-macos-arm64,gpui-macos-arm64,android-apk,npm`. Keep `npm` in any value you set: a daemon or CLI installed with npm (for example on a remote dev box) updates from those release tarballs, and v0.15.904 and v0.15.905 shipped without them because the default then left `npm` out.

| Target                   | Builds                                                         | Workflow                         |
| ------------------------ | -------------------------------------------------------------- | -------------------------------- |
| `desktop-macos-arm64`    | macOS Apple silicon `.dmg`/`.zip`                              | `desktop-release.yml`            |
| `desktop-macos-x64`      | macOS Intel `.dmg`/`.zip`, about 25 minutes on a scarce runner | `desktop-release.yml`            |
| `desktop-windows`        | Windows x64 and arm64 installers                               | `desktop-release.yml`            |
| `desktop-linux`          | Linux AppImage, `.deb`, `.rpm`, tarball                        | `desktop-release.yml`            |
| `gpui-macos-arm64`       | Experimental GPUI `.dmg` for Apple silicon, 30 to 55 minutes   | `gpui-release.yml`               |
| `android-apk`            | `paseo-vX.Y.Z-android.apk`                                     | `android-apk-release.yml`        |
| `android-browser-native` | The Browser proxy's Kotlin tests and debug build (no artifact) | `android-browser-native.yml`     |
| `docker`                 | `ghcr.io/<fork-owner>/paseo:<version>`                         | `docker.yml`                     |
| `npm`                    | npm global-install tarballs                                    | `npm-global-install-release.yml` |

`all` enables every target. To turn targets on, set the whole list:

```bash
gh variable set RELEASE_TARGETS --repo iamriajul/paseo --body "desktop-macos-arm64,desktop-macos-x64,android-apk,docker"
gh variable delete RELEASE_TARGETS --repo iamriajul/paseo   # back to the default
```

`scripts/release-targets.mjs` owns the names, the default, and the validation. An unknown name fails the run's `release-targets` job instead of silently dropping a build. A disabled target's jobs are skipped before a runner starts.

Explicit requests build what they name, whatever the variable says:

- Dispatching `gpui-release.yml`, `docker.yml`, `npm-global-install-release.yml`, `android-apk-release.yml`, or `android-browser-native.yml` builds that target.
- Dispatching `desktop-release.yml` with `platform` set to `macos`, `linux`, or `windows` builds that platform, both arches for `macos`. Its `targets` input overrides the variable for one run, for example `desktop-macos-x64` to add an Intel build to an existing release.
- `desktop-v*`, `desktop-<os>-v*`, and `android-v*` tags build their platform.

Release notes sync, `create-release`, and `finalize-rollout` always run. `finalize-rollout` uploads the updater manifests once every enabled desktop platform has built, ignores disabled ones, and publishes the release if npm Global Install Release has not already. With only `desktop-macos-arm64`, `latest-mac.yml` lists the arm64 zip alone, so Intel Macs installed from an older release get an update error until `desktop-macos-x64` is enabled again. With no desktop target, it publishes the release without manifests.

Every release workflow creates the release through `node scripts/github-release.mjs --ensure`, always as a draft, and uploads to the release the same script resolves. npm Global Install Release publishes it with `--publish` as soon as its tarballs are up, so a failed or cancelled desktop build does not keep the daemon packages on a draft. Desktop updaters still see no update until `finalize-rollout` uploads the channel manifest, which comes after every desktop asset. A tag push starts four workflows that each need the release, and GitHub lets several releases share one tag, so the script keeps one canonical release (a published one if it exists, otherwise the oldest draft) and deletes empty duplicates, including before it publishes. [fork-decisions.md](fork-decisions.md#release-single-creator) records why.

Main pushes and pull requests still run the Docker build check and the path-filtered Android Browser native check; the variable only governs release tags.

`whatsapp-call-v<version>` releases are not part of this. They hold the program the daemon uses to place WhatsApp calls, have their own version, and are published by dispatching `whatsapp-call-helper.yml` on `main` ([packages/whatsapp-call/README.md](../packages/whatsapp-call/README.md#building)). Keep them prereleases: the app and the daemon read `releases/latest` to find Paseo updates.

## Mac runner

The `MACOS_RUNNER` repository variable is the `runs-on` label for every Apple Silicon job: the macOS desktop build, the macOS server tests in CI, and the Nix macOS build. When it is unset they use GitHub's `macos-latest`. The next run picks up a change; a run that already exists keeps the runner it started with.

```bash
gh variable set MACOS_RUNNER --repo iamriajul/paseo --body "namespace-profile-mac"   # a Namespace profile
gh variable delete MACOS_RUNNER --repo iamriajul/paseo                               # back to GitHub's
```

GitHub cancels a job that gets no runner within about 15 minutes ("The job was not acquired by Runner of type hosted"), and it said in December 2026 that Apple Silicon capacity for public repositories would stay short into early 2027. The Intel build keeps GitHub's `macos-26-intel`.

## Android runner

The `ANDROID_RUNNER` repository variable is the `runs-on` label for `publish-fork-android-apk` in `.github/workflows/android-apk-release.yml`. When it is unset the job uses GitHub's `ubuntu-latest`. The next run picks up a change; a run that already exists keeps the runner it started with.

```bash
gh variable set ANDROID_RUNNER --repo iamriajul/paseo --body "namespace-profile-android"   # a Namespace profile
gh variable delete ANDROID_RUNNER --repo iamriajul/paseo                                   # back to GitHub's
```

`scripts/android-build-resources.mjs` scales Gradle's `--max-workers` from the runner's CPU cores and memory (keeping `2` on GitHub's 4-vCPU / 16 GB runner) and adds swap only when memory is under 32 GB.

## What The Fork Publishes

- Desktop installers and updater manifests are published to the fork's GitHub Releases.
- Docker daemon images are published to `ghcr.io/<fork-owner>/paseo`.
- npm global-install tarballs are published to the fork's GitHub Releases.
- The build stamps package versions inside CI from the release version you choose, so fork-only releases do not require committing package-version churn.

The desktop app's updater metadata is generated from the repository running the workflow. The app reads the repository in `packages/protocol/src/release-repository.ts` for updates, and so does a host's Update button; change it there when you publish from another fork. Installs from before this was fixed (v0.22.908 and older) look at official Paseo: install the next DMG by hand once. See [updates-from-fork-releases](fork-decisions.md#updates-from-fork-releases).

By default, fork desktop builds keep the official desktop app ID (`sh.paseo.desktop`) so personal releases stay close to upstream. Override with `PASEO_DESKTOP_APP_ID` only when a fork intentionally needs a distinct app id.

## Version Choice

Use a monotonically increasing version in your fork.

Stable-channel example:

```text
v0.1.900
```

This fork ships stable releases only. Tag every release `vX.Y.Z`, with no `-beta.N` suffix. The desktop app stays on the stable channel.

## Desktop From GitHub UI

Run `.github/workflows/desktop-release.yml` with:

| Input           | Value                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| `tag`           | Your chosen version tag, e.g. `v0.1.900`                                                                        |
| `platform`      | `all`, `macos`, `linux`, or `windows`                                                                           |
| `targets`       | Empty to use `RELEASE_TARGETS`, or a list such as `desktop-macos-x64` (see [Release targets](#release-targets)) |
| `checkout_ref`  | The branch, tag, or SHA to build                                                                                |
| `publish`       | `true`                                                                                                          |
| `rollout_hours` | `0` for immediate personal rollout                                                                              |

The workflow creates or updates the GitHub Release in the fork and uploads installers plus Electron updater manifests.

### macOS Signing

If these secrets are present, macOS artifacts are signed and notarized:

- `APPLE_CERTIFICATE`
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_ID`
- `APPLE_PASSWORD`
- `APPLE_TEAM_ID`

If they are missing, the workflow builds unnotarized macOS artifacts and applies an ad-hoc signature to the generated `.app` before DMG/zip packaging. Those builds are usable for personal testing with the normal macOS Gatekeeper bypass, including on Apple Silicon, but they are not a smooth public distribution experience. Public distribution still requires a real Developer ID signature and notarization.

## Docker Daemon Image From GitHub UI

Run `.github/workflows/docker.yml` on the branch you want to publish with:

| Input            | Value                                        |
| ---------------- | -------------------------------------------- |
| `paseo_version`  | The same version without `v`, e.g. `0.1.900` |
| `publish`        | `true`                                       |
| `publish_latest` | `true`                                       |

The image is published as:

```text
ghcr.io/<fork-owner>/paseo:<version>
```

Use that image for remote daemon hosts when you want them to run the forked server code.

## npm Global Install Daemon From GitHub UI

If a remote host uses `npm install -g @getpaseo/cli`, publish forked npm tarballs to the same GitHub Release and install the CLI tarball URL instead of the upstream npm package.

Run `.github/workflows/npm-global-install-release.yml` on the branch you want to publish with:

| Input          | Value                                    |
| -------------- | ---------------------------------------- |
| `tag`          | Your chosen version tag, e.g. `v0.1.900` |
| `checkout_ref` | The branch, tag, or SHA to build         |
| `publish`      | `true`                                   |

Then install or update the daemon package on the Linux host:

```bash
npm install -g "https://github.com/<fork-owner>/paseo/releases/download/v0.1.900/getpaseo-cli-0.1.900.tgz"
```

The CLI tarball keeps the package name `@getpaseo/cli`, but its internal `@getpaseo/*` dependencies point at tarballs from the same GitHub Release. That means npm installs the forked daemon code without needing access to the upstream npm scope or a private package registry.

## Android APKs

Fork Android APKs are built locally in GitHub Actions, not on Expo Cloud. The workflow runs `expo prebuild`, applies the fork app identity, signs the generated Gradle release build, and uploads:

```text
paseo-vX.Y.Z-android.apk
```

Fork APKs default to the same product identity as official Paseo:

| Setting    | Value                 |
| ---------- | --------------------- |
| App name   | `Paseo`               |
| Package ID | `sh.paseo`            |
| URL scheme | `paseo`               |
| Updates    | Upstream EAS disabled |

That keeps package id, launcher name, deep-link scheme, and release asset names aligned with upstream so the fork APK can replace an existing official install. Override with `PASEO_ANDROID_PACKAGE_ID`, `PASEO_ANDROID_APP_NAME`, or `PASEO_URL_SCHEME` only when a fork intentionally needs a distinct brand.

Configure these repository secrets once for a secure, stable signing key:

| Secret                      | Value                                  |
| --------------------------- | -------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | Base64 encoded `.jks` keystore         |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password                      |
| `ANDROID_KEY_ALIAS`         | Keystore alias, usually `paseo-upload` |
| `ANDROID_KEY_PASSWORD`      | Key password                           |

### Optional: mobile push for fork APKs

Fork APKs do **not** get push notifications unless you also configure Expo + Firebase for the APK package id (default `sh.paseo`). The local Gradle fork build path needs:

| Kind     | Name                          | Value                                                                |
| -------- | ----------------------------- | -------------------------------------------------------------------- |
| Variable | `PASEO_EXPO_PROJECT_ID`       | Expo project UUID (baked in as `extra.eas.projectId`)                |
| Variable | `PASEO_EXPO_OWNER`            | Expo account/org slug (optional; sets app `owner`)                   |
| Variable | `PASEO_EXPO_UPDATES_URL`      | EAS Update URL, e.g. `https://u.expo.dev/<project-uuid>` (optional)  |
| Secret   | `GOOGLE_SERVICES_FILE_BASE64` | Base64 of `google-services.json` for package `sh.paseo` (or your id) |

Expo project id / owner / updates URL are **not secrets** — store them as repository **Variables** (`Settings → Secrets and variables → Actions → Variables`). The workflow reads `vars.*` first and only falls back to `secrets.*` if you previously stored them as secrets.

```bash
gh variable set PASEO_EXPO_PROJECT_ID --repo <owner>/paseo -b '<expo-project-uuid>'
gh variable set PASEO_EXPO_OWNER --repo <owner>/paseo -b '<expo-username-or-org>'
gh variable set PASEO_EXPO_UPDATES_URL --repo <owner>/paseo -b 'https://u.expo.dev/<expo-project-uuid>'
base64 -w0 google-services.json | gh secret set GOOGLE_SERVICES_FILE_BASE64 --repo <owner>/paseo
```

You must still upload the **Firebase FCM service account** to that same Expo project (Expo dashboard / `eas credentials`). That server credential is separate from `google-services.json`. Without it, the APK may register an Expo token that never delivers.

If project id or google-services is missing, the fork APK still builds; the workflow warns and push will not work on that install.

If all four Android signing secrets are missing, the workflow still publishes an APK using the committed public insecure fallback key at `scripts/android-insecure-fallback-upload-keystore.jks.base64`. This is only a convenience path for fork smoke testing. Anyone with the repository can sign an APK with that public fallback key, so do not distribute fallback-signed APKs as trusted production builds.

Fallback-signed releases make the warning visible in two places:

- the APK asset name contains `INSECURE-PUBLIC-FALLBACK-KEY`
- a warning text asset is uploaded beside the APK

If only some Android signing secrets are configured, the workflow fails instead of falling back. Partial signing configuration usually means a fork owner intended to use secure signing but missed a secret.

While `android-apk` is a [release target](#release-targets) (the default), `vX.Y.Z` tags publish the APK whether secure signing secrets are present or the fallback path is used. You can also dispatch `.github/workflows/android-apk-release.yml` with `tag` plus optional `checkout_ref` to rebuild a release from a branch without moving the tag.

## Web App Deploys

Generic `vX.Y.Z` fork tags skip the hosted web app deploy workflow. That avoids failing personal fork releases that do not have Cloudflare credentials configured. If you want to deploy the fork's hosted web app, push an `app-vX.Y.Z` tag or dispatch `.github/workflows/deploy-app.yml` with the required Cloudflare secrets available.

## Keeping Up With Upstream

[fork-sync.md](fork-sync.md) owns the sync procedure. In short: this fork is a rebase queue, so syncing replays the fork commits onto the next upstream stable release tag rather than merging. Once the rebase is done and `npm run fork:verify` is green, run the desktop and Docker workflows again with a higher version.

`packages/app/src/agent-stream/view.tsx` is the highest-conflict file — native fork and official work land in the same region. After resolving a conflict there, diff it against the previous release tag and run `fork:verify`, not just typecheck.

Check the sync PR's CI status before merging — don't merge red. Two consecutive syncs (v0.3.0 PR #48, v0.4.0 PR #57) merged with failing Playwright shards, including `chat-outline.spec.ts`, because a conflict hunk silently dropped wiring from `view.tsx`. Diff each red job against the previous sync's CI; triage what's new.

The Browser localhost routing feature requires both sides to be updated:

- Desktop app built from the fork.
- Every host daemon, local or remote, running a fork build that advertises `server_info.features.tcpTunnel`. Use either the forked Docker image or the forked npm global-install tarball.
