# Releasing

How a version reaches people: dibs.cc, npm, GitHub and the plugin marketplaces. The steps in AGENTS.md (suite twice, version bumps, CHANGELOG) come first; this is what happens after.

## Where a release goes

| where | what | how people get it |
|---|---|---|
| `https://dibs.cc/install.sh` | install.sh with the release's sha256 written in | `curl -fsSL https://dibs.cc/install.sh \| sh` |
| `https://dibs.cc/install.ps1` | install.ps1, the same for native Windows | `irm https://dibs.cc/install.ps1 \| iex` |
| `https://dibs.cc/releases/` | `dibs-vX.tar.gz`, `dibs-vX.tar.gz.sha256`, `install-vX.sh`, `install-vX.ps1` | install.sh and install.ps1 download the tarball and always check its sum |
| `https://dibs.cc/mac/` | the signed, notarized `dibs-X.dmg` and `latest.json` | `/mac/` redirects to the newest DMG; the app checks `latest.json` daily |
| npm | `@dibssoftware/dibs` | `npm i -g @dibssoftware/dibs` |
| GitHub | the tag, and a release with GitHub's own tarball (`.github/workflows/release.yml`) | the repo, and the Claude Code and Codex plugin marketplaces |

The dibs.cc files live in the R2 bucket `dibs-releases`; the `dibs-waitlist` Worker serves `/install.sh`, `/install.ps1`, `/releases/*` and `/mac/*` from it.

## Steps

From the public repo, after the AGENTS.md steps and with the version bumped everywhere (test/version.test.mjs checks):

1. Each change in the release lands in the public repo as a commit of its own, with its own message, authored and committed by `dibs maintainers <licensing@dibs.cc>`. Never one squashed commit per release, and never a rewrite of what's already public. `release.sh` refuses a tag with any other author since the last tag.
2. `sh test/macs.sh here <machine>` runs the whole suite on your own Macs, split between them, and names the commit that passed. Read the result, then tag that commit and no other.
3. `git tag vX && git push origin main vX`. The release workflow runs the suite on Linux, makes the GitHub release, and publishes `@dibssoftware/dibs` to npm through trusted publishing: no npm token anywhere, and npm shows the package's provenance as that workflow run. package.json has no dependencies and no scripts, so nothing runs on anyone's machine at install.
4. Only once that run says success: `sh release.sh` uploads the tarball, its sum, install.sh and install.ps1 to dibs.cc, then downloads each back and compares bytes. `DIBS_DRY_RUN=1` builds and checks without uploading.
5. The Mac app: `dibs run xcode-build -m "build the Mac app for release" -- app/release.sh`, then `sh release.sh --mac` to upload the DMG and, last, `latest.json`.
6. Plugin users get the new version once the `version` in `.claude-plugin/plugin.json` changes and their marketplace refreshes (`claude plugin marketplace update dibs`).

The tarball is `git archive` of the tag through `gzip -n`, so the same tag always gives the same bytes and the same sum.

## Waived checks

- 0.0.194: `claude plugin validate --strict .` fails on one warning, that claude.ai refuses a plugin with files in `bin/`. v0.0.181 fails it the same way under Claude Code 2.1.337, so it isn't a regression; the plain `claude plugin validate .` passes. Moving `dibs.mjs` and `dibs-guard.mjs` out of `bin/` is left for a later release.
- 0.0.194: tagged but never released. Its release workflow failed twice on flaky macOS tests, so nothing went to GitHub releases, npm or dibs.cc. 0.0.195 replaces it, with the Windows tests passing; `install.ps1` is no longer pinned.
- 0.0.195: the strict plugin check fails on the same `bin/` warning as 0.0.194 and is waived the same way.
- 0.0.199: tagged but never released. Its macOS run failed on a real bug, a connected computer losing its name. It was the download on dibs.cc for a minute or two before 0.0.198 went back.
- 0.0.200: tagged but never released. GitHub had no Mac to run its tests on. 0.0.201 replaces both.
- 0.0.206: tagged but never released. On the mini, a throttle watcher from two days earlier wrote the alerts its own way over the new version's, and the page listed 89 problems instead of 2. Its release run was canceled, and 0.0.207 replaces it.
