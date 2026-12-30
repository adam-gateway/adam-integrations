# Working in adam-integrations

Five npm packages in `packages/`, published as `@adam-gateway/<folder>`. Start at the [README](README.md); each package has a page in `docs/`.

## Rules

- This repository and its packages are public. No secret, price, customer, private repository or company behind a model goes into them.
- Load the `aa-ssdlc` skill before a change (`npx skills add vaam-apps/aa-ssdlc`).
- `pi`, `kilo` and `setup` use files of `packages/opencode/src`. Test all four when one of those changes, and touch each package that needs the change, or release-please gives it no version.
- Another is the default, and every part of it is an option. A key or token of one gateway never goes to another.
- A new file in a package needs a line in `tools/npm-package-check.ts`.
- `packages/setup` holds the same thing twice: `src/` and `setup.sh`. A test compares the two.
- Nothing CI makes stays on GitHub: no artifact upload, no Actions cache.
- Releases go through `release-npm.yml` only, with OIDC and provenance: [releases](docs/releases.md). Never add an npm token.

## Commits

Conventional Commits, checked by `tools/commit-lint.ts`, for the pull request's title too. `git config core.hooksPath .githooks` checks them on your machine.
