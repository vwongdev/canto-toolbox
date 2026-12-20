# Dev Workflow

## Prerequisites

The repo includes a `flake.nix` and a checked-in `.envrc` (`use flake`). With
Nix and [direnv](https://direnv.net/) installed, approve the environment once:

```sh
direnv allow
```

Every shell entering the repo then has the correct Node.js and pnpm versions on
`PATH` automatically — commands are run as `pnpm build`, not
`nix develop --command pnpm build`. No manual version management needed.

Without direnv, `nix develop` drops you into the same shell by hand, and
`nix develop --command <cmd>` runs a single command in it.

Without Nix, install manually:
- Node.js >= 22 (`engines` floor); the dev shell pins `nodejs_24` and CI uses 24
- pnpm >= 10 (use `pnpm@10.33.0` as specified in `packageManager`). pnpm 10
  runs no dependency install scripts unless allowed; `pnpm-workspace.yaml`
  lists the ones skipped on purpose, so add a new one there or allow it

Either way, initialize submodules before building:

```sh
git submodule update --init --recursive
```

## Build

The build is a four-stage pipeline:

```
build:scripts → build:dict → build:ocr → vite build
```

`pnpm build` runs all four; output goes to `dist/`, the unpacked extension.

### Incremental builds

If you only changed extension source (`src/`), skip dictionary and OCR asset
processing:

```sh
pnpm exec vite build
```

The OCR assets only need re-fetching when `fetch-ocr-assets.ts` changes or
`public/ocr/` has been cleaned — `pnpm build:ocr` re-verifies the digests of
what is already there and downloads nothing otherwise.

If you changed `build-tools/` but not dictionaries:

```sh
pnpm build:scripts && pnpm exec vite build
```

### Git worktrees

A linked worktree shares the repository but not the files git ignores: it has
no `node_modules`, no initialized submodules and none of the generated assets.

```sh
pnpm worktree:prepare
pnpm exec vite build
```

`worktree:prepare` (`build-tools/prepare-worktree.sh`) installs dependencies
and copies the generated dictionaries and OCR assets from the main
checkout, which must have run `pnpm build` once. The copies are the main
checkout's output, so a branch that changes `build-tools/` must regenerate
what it changes — `pnpm build:dict` also needs the submodules
(`git submodule update --init --recursive`).

## Playwright

Playwright's Chromium lives in `~/.cache/ms-playwright`. A `postinstall` script
fetches the build matching the installed Playwright on every `pnpm install`
(skipped when `CI` is set, since CI installs it with `--with-deps`), and the dev
shell sets `PLAYWRIGHT_SKIP_BROWSER_GC=1` so worktrees on different Playwright
versions keep their own builds. `.mcp.json` pins `@playwright/mcp`: bump it
deliberately, as a new version can need a new browser build.

## Commit Hooks

Husky installs two hooks (via the `prepare` script):

- **`pre-commit`** — runs `pnpm lint`, `pnpm typecheck` and `pnpm test` in parallel
  (lint caches its results in `.eslintcache`). It first
  checks that `pnpm` is on `PATH`, so committing from a shell that has not
  loaded the dev environment fails with a pointer to `nix develop` rather than a
  confusing error.
- **`commit-msg`** — validates the message against `type(domain): Description`.
  See `.claude/docs/git-conventions.md`.

## Dependency Updates

[Renovate](https://docs.renovatebot.com/) raises the update PRs (`renovate.json`).
Git submodule PRs are a *data* update: they change nothing in `src/`, only the
generated JSON, so the CI e2e job building the dictionaries is the only check.
Renovate commits are shaped to pass `commit-msg`, since a squash merge keeps
the message: `chore(build):` for npm and Nix, `ci(build):` for Actions,
`chore(dict):` for the submodules. Renovate's own commits never run the husky
hooks — they are made server-side — so the format is a convention it is
configured to follow rather than one enforced on it.

## Benchmarking

```sh
pnpm bench
```

Compiles the build tools and runs `build-tools/benchmark.ts` against the
generated `public/data/*.json`. It loads them into `src/dictionary/dictionary.ts`
itself, through stubbed `chrome.runtime.getURL` and `fetch`, so the code timed
is the extension's: `lookupWordAt` at mid-word offsets, enrichment included,
and `segmentRun` on a `SLICE_CHARS` (2,000-character) slice. It fails if
either p99 exceeds its threshold (10 ms and 20 ms). CI runs it in the `e2e` job, right after that job builds the
dictionaries, so an algorithmic regression in the lookup path is caught on
every push.

## Content script size

```sh
pnpm size
```

Runs `build-tools/check-bundle-size.ts` against `dist/`, summing the content
script and the chunks crxjs lists for it as web-accessible, and failing past
`CONTENT_SCRIPT_BUDGET_BYTES`. The content script loads on every page, so CI
checks it in the `e2e` job after `vite build`. Raise the budget deliberately,
not to make a failure go away.

### Screenshot generation

Used for release assets, not for testing:

```sh
pnpm screenshots
```

The script runs `pnpm build` itself before capturing the extension UI with
Playwright, so it needs no build beforehand, but it pays for a full one. The
release workflow runs it under `xvfb` when cutting a version.

### Chrome Web Store publishing

`release.yml` ends by calling `publish-chrome.yml`, which downloads the zip
from the new GitHub release, checks that `manifest.json` sits at the archive
root with the tag's version, and uploads and submits it with
`chrome-webstore-upload-cli`. It needs five repository secrets:
`CWS_EXTENSION_ID`, `CWS_PUBLISHER_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`
and `CWS_REFRESH_TOKEN` (OAuth keys created per
<https://github.com/fregante/chrome-webstore-upload-keys>). Dispatch
`publish-chrome.yml` with a `tag` to retry an upload for a release that
already exists.

Both workflows take `cancel_pending` (off by default). With it on,
`publish-chrome.yml` asks the store API v2 for the item's submitted revision
and, if it is `PENDING_REVIEW`, calls `cancelSubmission` before uploading, so
the new version replaces the one waiting for review. The cancelled version
loses its place in the review queue. The call needs no scope or secret beyond
what publishing already uses.

## Key Build Gotchas

- **Dictionary submodules must be initialized** before `pnpm build:dict` will work. If `public/data/` holds only `radicals.json`, run `git submodule update --init --recursive`.
- **`public/data/` is generated** — do not manually edit `mandarin.json`, `cantonese.json`, `etymology.json` or `frequency.json`. Changes belong in `build-tools/processors/`.
- **`public/ocr/` is generated too** — the models come from Hugging Face with pinned SHA-256 digests, so `pnpm build:ocr` needs network access the first time and fails loudly if a file has changed upstream. To move to a different model, update the URLs *and* the digests in `build-tools/fetch-ocr-assets.ts`.
- **Hugging Face rate-limits shared addresses**, which is why the fetch is sequential and retries 429/5xx with backoff, and why CI and the release workflow both restore `public/ocr/models` from an `actions/cache` keyed on the digests. A cache hit is byte-identical by construction, so changing a model changes the key. A 429 there says nothing about the build — it is the runner's neighbours.
- **`onnxruntime-web` is aliased in `vite.config.ts`** to its extern-wasm entry. Removing the alias makes Rollup emit two ORT binaries (14 MB and 28 MB) into `dist/assets/` alongside the copy in `public/ocr/`, and splits the runtime into two instances so `ort.env` settings stop reaching the one doing the work.
- **`worker.format: 'es'` in `vite.config.ts`** lets Vite bundle fsrs-browser's thread pool, which starts workers from inside a worker. Vite rewrites wasm-bindgen-rayon's self-spawn to `self.location.href`, so pool threads boot `fsrs-train-worker.ts` itself, which answers their init message as the helper would. If an fsrs-browser upgrade changes the helper's message, training hangs: the e2e fit test catches it.
- **`build-tools/dist/` is also generated** — if build tool scripts behave unexpectedly, run `pnpm clean` and rebuild from scratch.
