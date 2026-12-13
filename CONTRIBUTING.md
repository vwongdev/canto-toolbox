# Contributing

Bug reports, dictionary corrections and pull requests are all welcome.

## Reporting a bug

Open an [issue](https://github.com/VWongDev/canto-toolbox/issues/new/choose) and include:

- the extension version (shown at `chrome://extensions/`) and your Chrome version
- the page you were on and the word or image involved
- what you expected and what happened

A wrong or missing definition usually comes from the upstream dictionary. Corrections to [CC-CEDICT](https://www.mdbg.net/chinese/dictionary?page=cc-cedict) or [CC-Canto](https://cc-canto.org/) reach this extension at its next dictionary update.

## Setting up

Follow [Building from Source](README.md#building-from-source) in the README. With [Nix](https://nixos.org/) and [direnv](https://direnv.net/), `direnv allow` in the repo gives the pinned Node.js and pnpm.

Load `dist/` with **Load unpacked** at `chrome://extensions/`, and reload the extension there after each rebuild.

## Making a change

The code lives in `src/`, organised by feature:

| Folder | What it holds |
|--------|---------------|
| `popup/` | Content script: hover detection, the popup, unknown-word marks |
| `ocr/` | Reading Chinese out of images and video frames |
| `dictionary/` | Dictionary loading and lookup |
| `stats/`, `flashcards/`, `settings/` | The extension's pages |
| `shared/` | Code used by more than one feature |

Each feature imports only from `shared/`; `pnpm lint` enforces this. The design notes in [`.claude/docs/architecture/`](.claude/docs/architecture/README.md) explain how each area works and why.

Before opening a pull request, run:

```bash
pnpm lint
pnpm typecheck
pnpm test
```

For changes to what the reader sees or does, also run the end-to-end tests against a fresh build:

```bash
pnpm exec vite build && pnpm test:e2e
```

Add tests for behaviour you change. [`.claude/docs/testing.md`](.claude/docs/testing.md) covers fixtures and mocking.

Never edit generated files: `public/data/` (except `radicals.json`), `public/ocr/` and `build-tools/dist/`.

## Commit messages

Commits follow `type(domain): Description`, for example:

```
fix(popup): Keep popup inside viewport near right edge
```

Git hooks installed by `pnpm install` check this and run lint, typecheck and tests before each commit. The allowed types and domains are listed in [`.claude/docs/git-conventions.md`](.claude/docs/git-conventions.md).

Pull requests are squash-merged, so the commits inside one need not be tidy; the pull request title should follow the same format.

## Licence

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
