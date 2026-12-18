# REVIEW.md: how PRs in agility-cli are reviewed

This file is read by the shared review-pr skill (system-overview `scripts/review-pr/`) and by anyone reviewing a PR
here. Each numbered section under "Review passes" is run by its own reviewer, so each one stands on its own. It
replaces the managed GitHub Claude Code Review. The rules come from what that review caught on PRs #273 to #286,
the test conventions in `.claude/agents/test-writer.md`, `ci/README.md`, and system-overview `components/cli.md`.

**This repo is public.** Everything in a PR is public forever: code, comments, test fixtures, help text, the
commit messages and the PR description.

## Scope

- Review the lines the PR changes. Unchanged code is out of scope unless the change breaks it, or the PR claims to
  fix something the unchanged code still gets wrong.
- Customers run this CLI against their production instances, often unattended in CI (`--headless`). A bug can
  write, overwrite or delete their content. Judge every change by what it does to a customer's instance and to
  their pipeline.

## Review passes

### 1. Correctness

- **Writes and deletes.** Any path that creates, updates, publishes, unpublishes or deletes must:
  - respect `--dry-run`, `--yes`, `--update`, `--overwrite` and `--force` exactly as documented;
  - never write to the source instance in a one-way `sync`.
  
  A path that could write when the user asked for a dry run is Important.
- **Flags.** An unknown or mistyped flag must be rejected, not silently ignored. Otherwise `--dryrun` next to
  `--yes` becomes a real write. Mutually exclusive flags (`--models`, `--models-with-deps`, `--containers`,
  `--pages`) are enforced. An empty or missing required value (`--data ""`) exits 2, never sends an undefined
  body.
- **Paging.** `--all` and every list loop page by `totalCount` or an explicit "no more" signal, not by "this page
  was shorter than I asked for". Check nested response shapes (`items`, `list`, `rows`).
- **Retries and timeouts.** Every retry is bounded in attempts and in total time across the whole run, not only
  per call. A target outage or sustained 429s must fail the run in minutes, not stall it for hours. Only transient
  errors are retried: network errors, 429 and 5xx. A 4xx that will fail every run (400, 413, 415) isn't retried.
  If an item fails the same way on every run (an asset the server rejects), the items that depend on it still sync
  without it, as before, rather than failing every run. Holding them back every run is Important.
- **Auth and tokens.**
  - A run keeps the identity it started with: it never adopts another keychain token or account partway through.
  - A saved PAT wins over `login` (documented), and a change must keep that order or update the docs.
  - `--headless` never opens a browser or waits for input; it fails fast with a usable message.
- **Region routing.** A GUID's region suffix (`u`, `c`, `e`, `a`, `d`, `us2`) picks the API host. Check new code
  uses the shared resolver, not another `endsWith` copy, and handles legacy full GUIDs.
- **Mappings** (`agility-files/mappings/...`) are load-bearing. Losing, overwriting or mis-keying them makes the
  next sync create duplicates in the target. A change to how mappings are read, written or keyed is Important
  unless it migrates the old shape.
- **Scope filters.** With `--containers`, `--models-with-deps` or `--pages`, dependency and "unused" checks must
  look at the same set the push will use. An item outside the scope that something inside it links to still
  counts.
- **Exit codes and events.** Exit codes keep their meaning (`EXIT_CODES` in `src/api-runtime/outcome.ts`):
  0 ok, 1 error, 2 usage, 3 conflict, 4 auth, 5 not found, 6 refused. A transient outage is 1, never 2 (usage) or
  4 (auth). Every `step-start` in the `--events` stream gets a `step-end`, on errors
  too.

### 2. Security and public-repo hygiene

- **No customer data anywhere in the diff:** customer names, instance GUIDs, real URLs, emails or content.
  That covers code, comments, help text, README examples, test fixtures and snapshots. Use neutral examples
  (`acme`, `00000000-u`). This is Important.
- **Secrets:** tokens, PATs and API keys never appear in logs, `--verbose` output, error messages, the events
  stream, saved log files (`agility-files/logs/`) or test fixtures.
- **Paths:** request paths and file paths built from user input can't escape. Check `..` with both `/` and `\`,
  percent-encoded forms, and absolute paths. Files are written only under `rootPath`.
- **GitHub workflows:**
  - `permissions:` grants the least each job needs;
  - `id-token: write` (npm trusted publishing) stays on the publish job only;
  - secrets never reach `pull_request` runs from forks;
  - no untrusted input (PR title, branch name, dispatch input) is interpolated straight into `run:`.

### 3. Tests

- Unit tests are Jest, in a `tests/` folder next to the source (`src/core/auth.ts` → `src/core/tests/auth.test.ts`).
  They make no network calls, no keychain (`keytar`) calls and no browser calls, and write only under
  `os.tmpdir()`.
- A behaviour change in `src/core`, `src/lib` or `src/manage` needs a unit test that fails without it. A change to
  how sync behaves end to end (pushers, mappings, ordering, dependencies) also needs a hermetic sync test in
  `src/tests/sync` (`npm run test:hermetic`).
- A new or changed command or flag needs a test of its parsing and its guards (dry run, required values, mutual
  exclusion), as well as of what it does.
- A bug fix needs a regression test that reproduces the bug.
- Loosening, skipping or deleting an assertion alongside a behaviour change is Important.
- Changes that only the live sync test can prove (`sync-permutation.yml`): the PR says it was run, and the result.

### 4. Conventions

- Prettier (`.prettierrc`: 120 columns, double quotes, trailing commas es5) and `npm run lint` clean. Don't
  reformat code the PR doesn't otherwise change.
- Path aliases (`core/*`, `lib/*`, `types/*`), not deep relative imports across those roots.
- State goes through `src/core/state.ts`. Logging goes through the `Logs` class, not bare `console.log` in library
  code.
- Customer-facing text (help, logs, errors, README) says **"Components", not "modules"**. A renamed log line
  breaks customers' log filters, so the PR says so.
- `--help` text, `README.md` and `docs/manage-commands.md` (generated by `npm run docs:manage`) change with the
  command or flag they describe.

### 5. Safe to ship alone

- **Releases go to npm `beta` first,** from a `v*` tag, and only a person moves `latest` after the live sync test.
  The `package.json` version matches the tag. A change to `npm-publish.yml` must keep "a cancelled or failed run
  publishes nothing and moves no dist-tag".
- **The CLI's public contract** is its command names, flags, defaults, exit codes, the `--events` format, the
  on-disk layout of `agility-files/` and mappings, and output people parse (`--output json`, `--fields`). Breaking
  any of these needs a major version, a note in the PR and the README, and a migration for files on disk.
  Changing a default is a breaking change.
- **New behaviour that writes more than before** (new entity types synced, deletes propagated) is off by default
  behind a flag, or the PR says why not.
- **Dependency bumps** of `@agility/management-sdk` and `@agility/content-fetch` (two Fetch SDK versions are in
  use on purpose; see system-overview `components/cli.md` §4) are checked against the calls the CLI makes.

## Severity

- **Important (fix before merge):**
  - anything that can write, overwrite or delete customer content unexpectedly;
  - lost or mis-keyed mappings;
  - an unbounded retry or hang;
  - auth that switches identity or prompts in `--headless`;
  - a security or customer-data finding in pass 2;
  - a broken public contract without a major version;
  - a behaviour change without a test;
  - a weakened test.
- **Nit:** naming, readability, log wording that no filter depends on, a test that could be tighter, docs that lag
  slightly.

## Output format

One line per finding, Important first: **[Important]** or **[Nit]**, a short title, `file:line`, then at most two
sentences: what goes wrong for whom, and the fix.

## Exclusions

- `package-lock.json`, `yarn.lock`, `dist/`, `structure.txt`, and `docs/manage-commands.md` (generated; check
  only that it was regenerated).
- `changelog.md` wording.
- Whitespace-only diffs.
