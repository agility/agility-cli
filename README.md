# Agility CLI

A powerful command-line tool for Agility CMS that provides dependency-aware content synchronization and intelligent instance management.

## Quick Start

```bash
# Install globally
npm install -g @agility/cli
```

**Note:** Authentication happens automatically when you run `pull` or `sync` commands. The `login` and `logout` commands are primarily used for troubleshooting authentication issues (see [Troubleshooting](#troubleshooting)).

## **Required Permissions:** You must be an Org Admin, Instance Admin, or have Manager role to perform CLI operations.

## Commands

### Pull Command

Download content from an Agility CMS instance to your local file system for backup, migration, or synchronization purposes.

```bash
agility pull [options]
```

#### Pull Options

**Core Instance Options:**

| Option         | Type   | Default   | Description                                                                                                                          |
| -------------- | ------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--sourceGuid` | string | _(empty)_ | Source instance GUID. **Optional** — falls back to `AGILITY_GUID` from your `.env` file when omitted.                               |
| `--locales`    | string | _(empty)_ | Comma-separated list of locales to operate on. If not specified, locales are automatically pulled from the instance                 |
| `--channel`    | string | `website` | Channel (digital channel) to pull sitemaps for. Falls back to `AGILITY_WEBSITE` from your `.env` file.                              |

**Content Selection Options:**

| Option       | Type   | Default                                                               | Description                                                                              |
| ------------ | ------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `--elements` | string | `Models,Galleries,Assets,Containers,Content,Templates,Pages,Sitemaps,UrlRedirections` | Comma-separated list of elements to process                                             |
| `--models`   | string | _(empty)_                                                            | Comma-separated list of model reference names to sync (only syncs the specified models) |

#### Syncing deletes

`--syncDeletes` adds a final phase to a sync. For every mapping whose source entity is gone from the source pull it decides:

| Outcome | When |
| --- | --- |
| **deleted** | The source entity is deleted and the target is unchanged since the last sync (or `--overwrite` is set). The mapping is removed. |
| **conflict** (kept) | The target was edited since the last sync. Re-run with `--overwrite` to delete it anyway. |
| **blocked** (kept) | Something that stays on the target still uses it — e.g. a target-only child page, a page or item that links to the content item, items in the container, a container or item built on the model, content that embeds the asset. |
| **mapping removed** | The target is already gone, or another live source entity maps to the same target. |
| **kept** | The source item is unpublished rather than deleted, or the delete could not be confirmed. |

Run it with `--preflight` first: the report lists every planned delete under `Delete …` phases. Deleted pages and content items go to the instance's normal delete flow (the batch is labelled "Deleted by agility-cli --syncDeletes").

**Authentication & Environment Options:**

| Option    | Type    | Default | Description                                                                                                                              |
| --------- | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--token` | string  | _(empty)_ | Personal Access Token for headless/CI authentication. Falls back to `AGILITY_TOKEN`. See [PAT Authentication](#personal-access-token-pat-authentication). |
| `--dev`   | boolean | `false` | Internal/advanced: point the CLI at Agility's development environment instead of production.                                            |

**UI & Output Options:**

| Option       | Type    | Default | Description                                                           |
| ------------ | ------- | ------- | --------------------------------------------------------------------- |
| `--headless` | boolean | `false` | Disable logging and console/terminal output, log to file only (CI/CD) |
| `--verbose`  | boolean | `true`  | Detailed console output                                               |

#### Pull Examples

```bash
# Basic pull
agility pull --sourceGuid="abc123"

# Pull specific elements only
agility pull --sourceGuid="abc123" --locales="en-us" --elements="Models,Content"

# Pull specific locales
agility pull --sourceGuid="abc123" --locales="en-us,fr-ca"
```

---

### Sync Command

Synchronize content between two Agility CMS instances with intelligent dependency resolution.

```bash
agility sync [options]
```

#### Sync Options

**Core Instance Options:**

| Option         | Type   | Default   | Description                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------- | ------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--sourceGuid` | string | _(empty)_ | Source instance GUID (required for sync)                                                                                                                                                                                                                                                                                                                                                                                  |
| `--targetGuid` | string | _(empty)_ | Target instance GUID (required for sync)                                                                                                                                                                                                                                                                                                                                                                                  |
| `--locales`    | string | _(empty)_ | Comma-separated list of locales to operate on. If not specified, locales are automatically pulled from the source instance. **Note:** For sync operations, if locales are not specified, the target instance must have all the same locales set up, or the sync will error. You can selectively sync only specific locales (e.g., `--locales="en-us"`) to avoid requiring all locales to be set up in the target instance |
| `--channel`    | string | `website` | Channel (digital channel) whose sitemap is synced. Falls back to `AGILITY_WEBSITE` from your `.env` file.                                                                                                                                                                                                                                                                                                                  |

**Content Selection Options:**

| Option               | Type   | Default                                                               | Description                                                                                                                                                            |
| -------------------- | ------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--elements`         | string | `Models,Galleries,Assets,Containers,Content,Templates,Pages,Sitemaps,UrlRedirections` | Comma-separated list of elements to process                                                                                                                          |
| `--models`           | string | _(empty)_                                                            | Comma-separated list of model reference names to sync (only syncs the specified models)                                                                              |
| `--models-with-deps` | string | _(empty)_                                                            | Comma-separated list of model reference names to sync with their full dependency tree — includes dependent content, pages, templates, assets, galleries, and containers |
| `--pages`            | string | _(empty)_                                                            | Comma-separated list of page paths, page names, or page IDs to sync. Each selected page brings its child pages and the templates, content, models, containers, assets and galleries they need — nothing else is synced. See [Selective Page Sync](#selective-page-sync). |
| `--containers`       | string | _(empty)_                                                            | Comma-separated list of container reference names, titles, or container IDs to sync. Syncs just those containers and what their content depends on — other containers on the same model are left alone. See [Selective Container Sync](#selective-container-sync). |
| `--contentIDs`       | string | _(empty)_                                                            | Comma-separated list of target content IDs to process directly, bypassing the mappings lookup (e.g. `--contentIDs=121,1221`)                                          |
| `--pageIDs`          | string | _(empty)_                                                            | Comma-separated list of target page IDs to process directly, bypassing the mappings lookup (e.g. `--pageIDs=12,45`)                                                   |

**Operation Control Options:**

| Option          | Type    | Default      | Description                                                                                                                                                                                                                                           |
| --------------- | ------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--overwrite`   | boolean | `false`      | Conflict-scoped override. By default, when a target item has its own changes that conflict with the source (both sides changed since the last sync), the CLI skips it as a conflict to avoid data loss. An item changed only on the target, with the source unchanged, is kept with a warning instead (listed under "Target changes kept" and as `targetChangeKept` warnings in `--jsonSummary`); it isn't a conflict, and a later source change to it is. This applies to content, pages, models, containers, assets, galleries, page templates, URL redirections and list order (page templates and URL redirections have no version, so the CLI stores a hash of each side in the mapping to tell which one changed; a mapping from an older CLI has none, so the first sync after upgrading lets the source win and records them). A page template kept on the target holds back the pages that use it only when it has no section for one of their zones. With `--overwrite`, both kinds are overwritten with the source version. Non-conflicting updates are applied either way. Also covers a mapped target item that no longer exists (deleted or unpublished on the target): by default that is reported as a conflict and skipped, with `--overwrite` the item is recreated and the mapping repointed. |
| `--syncDeletes` | boolean | `false`      | After syncing, delete from the target the entities that were deleted in the source since the last sync (URL redirections, pages, content, containers, templates, models, assets, galleries — dependents first). Only entities the CLI previously synced (that have a mapping) are considered; nothing created directly on the target is touched. A target entity edited since the last sync is reported as a conflict and kept unless `--overwrite` is also set. An entity that something kept on the target still uses (a child page, a page or item that links to the content, a container's items, ...) is kept and reported. Content and page deletes are confirmed against the source first, so an item that was only unpublished is never deleted. Cannot be combined with `--pages`, `--containers`, `--models` or `--models-with-deps`; use `--elements` to limit the types. Works with `--preflight`. Not read from `.env`. See [Syncing deletes](#syncing-deletes). |
| `--security`    | string  | `roles`      | Which component availability rules travel: `roles` (where rules and the roles who can add a component; the target keeps its own users and teams), `where` (where rules only) or `none`. See [Component Availability Rules](#component-availability-rules). Not read from `.env`. |
| `--allowMassDeletes` | boolean | `false` | With `--syncDeletes`: allow a run to delete more than half (and more than 10) of the mapped entities of one type. Without it such a run deletes nothing and fails, because a stale or partial local cache looks the same as a mass delete. |
| `--autoPublish` | string  | _(disabled)_ | Automatically publish synced items that were published in the source instance. Values: `content`, `pages`, `both`. If flag is provided without a value, defaults to `both`. Items that are only in staging (not published) in the source are skipped. |
| `--fullPull`    | boolean | `false`      | Full content re-pull. Discards the stored content sync token for every locale, re-pulls all content items and pages, and removes local content/page files that no longer exist on the instance. Use when a local cache is suspected stale. Models, containers, templates, galleries and assets reconcile against the instance on every pull regardless. |
| `--preflight`   | boolean | `false`      | Dry-run preview. Runs the full source-pull, target-pull, dependency analysis and change detection, then reports the creates/updates/skips/conflicts a real sync would produce — **without writing anything** to the target instance or mapping files. Exits non-zero when conflicts are detected, so CI can gate a real sync on a clean preflight. |

**Authentication & Environment Options:**

| Option    | Type    | Default | Description                                                                                                                              |
| --------- | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `--token` | string  | _(empty)_ | Personal Access Token for headless/CI authentication. Falls back to `AGILITY_TOKEN`. See [PAT Authentication](#personal-access-token-pat-authentication). |
| `--dev`   | boolean | `false` | Internal/advanced: point the CLI at Agility's development environment instead of production.                                            |

**UI & Output Options:**

| Option       | Type    | Default | Description                                                           |
| ------------ | ------- | ------- | --------------------------------------------------------------------- |
| `--headless` | boolean | `false` | Disable logging and console/terminal output, log to file only (CI/CD) |
| `--verbose`  | boolean | `true`  | Detailed console output                                               |

#### Sync Examples

```bash
# Basic sync (pulls fresh data by default, syncs all locales from source)
agility sync --sourceGuid="abc123" --targetGuid="def456"

# Sync specific locale only (target instance only needs this locale set up)
agility sync --sourceGuid="abc123" --targetGuid="def456" --locales="en-us"

# Sync specific elements only
agility sync --sourceGuid="abc123" --targetGuid="def456" --elements="Assets"

# Overwrite target items that conflict with the source (forces conflicting updates through)
agility sync --sourceGuid="abc123" --targetGuid="def456" --overwrite

# Preview what a sync would do without writing anything (exits non-zero if conflicts are found)
agility sync --sourceGuid="abc123" --targetGuid="def456" --preflight

# Also delete from the target what was deleted in the source since the last sync (preview first)
agility sync --sourceGuid="abc123" --targetGuid="def456" --syncDeletes --preflight
agility sync --sourceGuid="abc123" --targetGuid="def456" --syncDeletes

# Sync only specified models (models only, no dependencies)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models="BlogPost,BlogCategory"

# Sync models with their full dependency tree (content, pages, templates, assets, galleries, containers)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models-with-deps="BlogPost,BlogCategory"

# Sync one page structure and its child pages, and nothing else
agility sync --sourceGuid="abc123" --targetGuid="def456" --pages="/my-lottery"

# Sync one container, leaving the other containers on the same model alone
agility sync --sourceGuid="abc123" --targetGuid="def456" --containers="AONHomeLinks"

# Sync and auto-publish everything that was published in source
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish

# Sync and auto-publish only content (not pages)
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish=content

# Sync and auto-publish only pages
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish=pages
```

#### Exit codes

`sync`, `push` and `reverse-sync` use the same codes as [`manage`](#exit-codes-1), so a script or runner can tell why a run stopped. `pull` uses `0`, `1`, `2` and `4`.

| Code | Status     | When                                                                                         |
| ---- | ---------- | -------------------------------------------------------------------------------------------- |
| `0`  | `ok`       | The sync finished with no failed items                                                       |
| `1`  | `error`    | Items failed, or the run stopped partway                                                     |
| `2`  | `usage`    | The run can't start as asked: a missing GUID, or a requested locale the target doesn't have  |
| `3`  | `conflict` | `--preflight` found conflicts. Nothing was written                                           |
| `4`  | `auth`     | Not logged in, the token was refused, or no access to one of the instances                   |

With `--headless` and no usable login, the CLI stops with code `4` instead of opening a browser sign-in, which nobody could finish. Pass `--token` or set `AGILITY_TOKEN`.

#### Progress events

`--events <path>` writes the run's progress to a file while it runs, one JSON object per line, so a runner or UI can show a live run by reading the file as it grows. `--jsonSummary` is still the full report at the end.

```bash
agility sync --sourceGuid="abc123" --targetGuid="def456" --headless --events run/events.ndjson --jsonSummary run/summary.json
```

```json
{"v":1,"seq":1,"t":"2026-12-11T19:05:48.229Z","type":"run-start","command":"sync","source":"abc123","target":"def456","cliVersion":"2.0.0"}
{"v":1,"seq":4,"t":"2026-12-11T19:05:55.102Z","type":"step-start","step":"pushModels","description":"Push content models and field definitions"}
{"v":1,"seq":5,"t":"2026-12-11T19:05:57.311Z","type":"step-end","step":"pushModels","description":"Push content models and field definitions","status":"success","successful":8,"failed":0,"skipped":1,"elapsedMs":2209}
{"v":1,"seq":21,"t":"2026-12-11T19:06:52.493Z","type":"run-end","success":true,"exitCode":0,"exitReason":"ok","totals":{"successful":77,"failed":0,"skipped":25}}
```

- Every line has `v` (the format version), `seq`, `t` and `type`: `run-start`, `step-start`, `step-end` or `run-end`.
- Steps are the pull, then each push step (per locale for content and pages), then page order, deletes and list order. A step that didn't run has a `step-end` with status `notRun` and no `step-start`.
- `run-end` is the last line whenever the CLI gets to report. If the process ends without one, it was killed.
- The file is started fresh on each run. Writing it never fails the run.

### Manage Command

Call the Management API from the command line, one operation at a time. `agility manage` has a command for every method of the [Management SDK](https://www.npmjs.com/package/@agility/management-sdk): reads, writes and deletes on content, pages, templates, models, containers, assets, galleries, batches, users, webhooks, URL redirections and the instance. It's built for scripts and agents as well as people: the output is plain JSON, and each kind of failure has its own exit code.

```bash
agility manage <resource> <action> [arguments] [flags]
```

The full list of commands and their arguments is in the [command reference](docs/manage-commands.md). `agility manage --help` and `agility manage <resource> --help` show the same list.

```bash
# Read
agility manage content get 123 --locale en-us
agility manage content list posts --all --fields contentID,fields.title
agility manage model list --type component --output table
agility manage page sitemap --locale en-us

# Write (asks before it changes anything)
agility manage content save --data @post.json --locale en-us
agility manage content publish 123 --locale en-us
agility manage asset upload ./logo.png --folder /images

# Anything the SDK doesn't wrap: a raw call under /api/v1/instance/<guid>/
agility manage request GET roles
```

#### Instance, locale and login

- **Instance:** `--guid`, or `AGILITY_GUID` in `.env`.
- **Locale:** `--locale`, then `AGILITY_LOCALES` in `.env` when it names exactly one, then the instance's only locale. If more than one is possible, the command stops with exit code 2 and lists them. It never guesses.
- **Login:** the same as the other commands: `--token`, `AGILITY_TOKEN`, or your `agility login`.

#### Output

stdout carries only the result, so `agility manage ... | jq` works. Messages and errors go to stderr.

- `--fields contentID,fields.title` keeps only those fields (dotted paths work). On a list, it applies to each item.
- `--output table` prints a table instead of JSON.
- `--all` pages through every result of a list.
- `--json` prints one result document instead of the bare result:

```json
{
  "schemaVersion": 1,
  "command": "manage content get",
  "status": "ok",
  "exitCode": 0,
  "result": {},
  "errors": [],
  "warnings": [],
  "run": { "startedAt": "…", "durationMs": 0, "cliVersion": "…" }
}
```

Operations on several items also carry `items`, one entry per item. Everything that changes between two identical runs is under `run`.

#### Exit codes

`manage` exits with these codes, with or without `--json`. `sync`, `push` and `reverse-sync` use the same codes ([Sync exit codes](#exit-codes)); `verify` keeps its own.

| Code | Status      | When                                                                          |
| ---- | ----------- | ----------------------------------------------------------------------------- |
| `0`  | `ok`        | It worked                                                                     |
| `1`  | `error`     | Any other failure, including a server error                                   |
| `2`  | `usage`     | A bad flag or argument, an unknown resource or action, or an ambiguous locale |
| `3`  | `conflict`  | HTTP 409: something with that name or URL already exists                      |
| `4`  | `auth`      | HTTP 401 or 403, or not logged in                                             |
| `5`  | `not_found` | HTTP 404                                                                      |
| `6`  | `refused`   | A write or delete with no terminal and no `--yes`, or "no" at the prompt      |

Content and page saves are last-write-wins: the API doesn't check whether someone else changed the item since you read it. So exit code 3 means "already exists", not "edited by someone else". When a save sends the `versionID` it read and the item has changed since, `manage` adds a warning, and the save still goes through.

#### Writes and deletes

- **Confirmation:** a write or delete asks first when it runs in a terminal. `--yes` skips the question. Without a terminal (a script, CI, an agent), it refuses with exit code 6 unless you pass `--yes`.
- **`--dry-run`** shows what would be sent, and sends nothing.
- **`--data`** takes JSON inline, from a file (`--data @item.json`), or from stdin (`--data -`).
- **Batches:** a write that runs as a batch (saves, publishing, workflow actions) waits for the batch to finish and reports each item, up to `--timeout` seconds (300 by default). `--no-wait` returns the batch IDs straight away.
- **Audit log:** each write is recorded in `~/.agility/manage-audit.jsonl` (command, instance, IDs, result). Set `AGILITY_AUDIT_LOG` to another path to move it, or to `off` to turn it off.

```bash
# In a script: no prompt, check the exit code
agility manage content publish 123 --locale en-us --yes --json > result.json
case $? in
  0) echo "published" ;;
  5) echo "no such item" ;;
  *) echo "failed"; cat result.json ;;
esac
```

---

## Advanced Topics

### List Order

A sync puts each synced content list on the target in the source's item order. It runs after content (and `--syncDeletes`), and only changes a list whose order differs from the source's, including when a reorder was the only change in the source.

- The new order applies to the target's staging and live list at once. No item gets a new version, so nothing needs publishing for the order to show.
- Items that exist only on the target keep their relative order after the synced ones.
- A scoped run (`--pages`, `--containers`, `--models`) only orders the lists its content is in, but sends every synced item of those lists, so their order stays whole.
- Each run records, per list, the source's order and the order it left on the target. A list reordered on the target since then, while the source's order didn't change, keeps the target's order with a warning ("Target changes kept"); reordered on both sides, it's a conflict. `--overwrite` sets the source's order either way. Adding or deleting an item isn't a reorder, and neither is a list that still shows the order the last sync replaced (the Fetch API shows an order change a few minutes later; the list is skipped until it does). The first sync after upgrading has no record, so it sets the source's order, as before, and records it.
- `--preflight` lists the lists it would reorder under a `List order` phase, and `--jsonSummary` reports them as the `listOrder` phase.

### Page Order

A sync puts each synced page on the target under the source's parent and in the source's place among its siblings. A page save places a page only when it creates it, so without this a page moved on the source after its first sync would stay where it was on the target. It runs after pages and moves only the pages that are out of place, using the Management API's page move.

- The target's order is read from the Management API when the phase runs, so it already includes the pages this sync created.
- For each parent, the pages already in the source's order stay where they are, and the rest move. Pages that exist only on the target stay where they are.
- A move gives the page a new version and puts it in staging in every locale, because a page's place is shared by all locales. With `--autoPublish` covering pages, a moved page is republished in each locale where it was published on both the source and the target. The sync records the new version, so the next sync doesn't count the move as a change on the target.
- A page left alone because it changed on the target since the last sync (kept with a warning, or a conflict) isn't moved. The other pages are ordered around it. Moving a page on the target gives it a new version, so a move made only on the target is kept this way. `--overwrite` moves it too. A scoped run (`--pages`) only moves the pages in its scope.
- `--preflight` lists the moves under a `Page order` phase, and `--jsonSummary` reports them as the `pageOrder` phase.
- Needs a Management API with the page move route (in production since November 2026).

### Unused Components

When a Component is removed from a page, or replaced with a new one, its item isn't deleted. It stays in the instance and the source pull still returns it, but the Manager can't open it, because a Component is opened through its page. The sync skips these instead of creating them on the target or reporting them as errors.

- A Component counts as unused when no page in any pulled locale places it, no page template places it, and no item that is used links to it (links are read from the whole pull, even under `--models`, `--pages` or `--containers`). Shared Components count too. Nothing is skipped when no page was pulled, or when the pull looks incomplete (a sitemap lists a page that wasn't pulled).
- The run ends with a non-blocking "Unused Components skipped" list. It counts toward the skipped total, never toward failures or the exit code. Items an earlier sync already created on the target are named and left as they are.
- `--preflight` lists each one as a Content skip ("unused Component: not on any page"), `--jsonSummary` reports each as an `unusedComponentSkipped` warning, and `verify` lists each as an `unusedComponent` source defect instead of an unmapped failure.
- To clear them for good, delete them in the source instance.

### Auto-Publish

The `--autoPublish` flag lets you automatically publish synced content and/or pages in the target instance immediately after a sync completes. Only items that are **published in the source instance** will be published in the target — staging-only items are skipped.

#### Modes

| Value     | Behavior                                                                             |
| --------- | ------------------------------------------------------------------------------------ |
| `both`    | Publish both content items and pages (default when flag is provided without a value) |
| `content` | Publish only content items                                                           |
| `pages`   | Publish only pages                                                                   |

#### How It Works

1. During sync, the CLI tracks which content items and pages were successfully pushed to the target instance
2. It also checks the publish state of each item in the source — only items with a published state are eligible
3. After all sync operations complete, the CLI publishes the eligible items in the target using the batch workflow API
4. Publishing is done per-locale to match the workflow API requirements
5. After publishing, reference mappings are updated to reflect the new published versions

A page's components are shared by all of its locales, so a save that adds, removes or reorders components in one locale also puts the page in staging in its other locales. When the page was published in another locale of the run before the save, and is published in the source, `pages` and `both` republish it in that locale too. With `content` or no `--autoPublish`, the sync lists those pages under "Pages Left in Staging by Another Locale's Save" (and in `--jsonSummary` under `autoPublish.warnings`, type `staging`). Locales not included in the run are not checked.

#### Examples

```bash
# Auto-publish everything (content + pages) — flag without value defaults to 'both'
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish

# Explicitly publish both
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish=both

# Publish only content items (skip pages)
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish=content

# Publish only pages (skip content)
agility sync --sourceGuid="abc123" --targetGuid="def456" --autoPublish=pages
```

> **Note:** Auto-publish only works with `sync` operations (not `pull`). Items that fail to sync will not be published. Any publish errors are reported in the final summary alongside sync errors.

---

### Model-Specific Sync

The CLI provides two options for selective synchronization based on specific content models: `--models` and `--models-with-deps`. This is particularly useful for large instances where you only want to sync certain content types.

#### --models

The `--models` parameter syncs **only the specified models** in CSV format. It does not include any dependencies.

```bash
# Sync only the specified models (no dependencies)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models="BlogPost,BlogCategory"
```

#### --models-with-deps

The `--models-with-deps` parameter syncs the specified models **plus their full dependency tree**. It includes:

- Content items based on those models
- Pages that use those content items or their templates
- Templates used by those pages
- Assets referenced by the content and pages
- Galleries referenced by the content and pages
- Containers

```bash
# Sync models with their full dependency tree (content, pages, templates, assets, galleries, containers)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models-with-deps="BlogPost,BlogCategory"
```

#### Model-Specific Examples

```bash
# Sync only models (no dependencies)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models="BlogPost,BlogCategory"

# Sync models with their full dependency tree (content, pages, templates, assets, galleries, containers)
agility sync --sourceGuid="abc123" --targetGuid="def456" --models-with-deps="Product,ProductCategory,ProductReview"
```

#### Benefits of Model-Specific Sync

- **Faster Operations**: Only processes relevant content instead of entire instance
- **Targeted Updates**: Perfect for content-specific deployments
- **Flexible Control**: Choose between models-only or models with dependencies

---

### Component Availability Rules

A component model can carry rules about **who** can add it to a page, **where** it can be
placed (sitemaps, page models and zones), and whether it's **disabled**. The CLI moves them
like this:

- **Pull** saves each model's rules to `model-availability/{modelID}.json`. An instance that
  doesn't support the rules yet is pulled without them.
- **Sync** sends the rules with the models, as the last step, after the pages of
  every locale. What travels depends on `--security` (below). The target checks each page's new placements against its rules, and on a new
  target every placement is new, so pages that are valid on the source are synced before the
  rules arrive. The rules are matched on the target by name: sitemaps by reference name, page
  models by name, and zones by page model name plus zone reference name (and by ID when the
  sync has already mapped that page model or zone).
- A source model with no where rules clears the target's, but only when the source has at least
  one rule on some model. An instance that hasn't been upgraded for the rules yet reads as "no
  rules", so a source with none at all never clears anything.
- If the target's rules can't be read, no rules are synced, and the sync says so.
- A sitemap, page model or zone that was deleted on the source after a rule was saved is left
  out. If that would leave a rule's sitemaps, or its page models and zones, empty, the model's
  where rules aren't synced and the sync warns: sending the rule empty would allow the component
  everywhere, when on the source it's allowed nowhere.
- **Disabled** belongs to each instance and is never overwritten. A model the sync creates is
  disabled at the end of the sync if it's disabled on the source, whatever `--security` says.
- A page the target rejects because of a rule is reported with the reason, for example
  `Rejected by a component availability rule: The "Hero" component isn't allowed in the "Main"
  zone of the "Landing Page" page model.` Once the rules are on the target, a later sync that
  adds a placement the rules don't allow is rejected this way.

#### `--security roles|where|none`

| Rule | `roles` (default) | `where` | `none` |
| --- | --- | --- | --- |
| Where: sitemaps, page models, zones | From the source | From the source | Not touched |
| Who: roles (Administrators, Managers, Designers) | From the source | Not touched | Not touched |
| Who: specific users and teams | The target keeps its own | Not touched | Not touched |
| Disabled | Copied only when the sync creates the model | Same | Same |

Users and teams differ from one instance to the next, so with `roles` the sync sends the
source's roles together with the target's own users and teams. A rule is never widened:

- If only specific users or teams can add a component on the source, the target is limited to
  Administrators (unless it has users or teams of its own, which then stand in). Set the users
  and teams on the target by hand.
- If anyone can add it on the source but the target lists its own users or teams, the target
  keeps them, so it stays narrower than the source.

Each of these is reported in the console, the end-of-run summary and `--jsonSummary`.

---

### Selective Page Sync

`--pages` narrows a sync to one or more page structures. Use it when you want to promote the
pages belonging to a single feature up through your environments, instead of running a full
sync and resolving conflicts on every unrelated page that has drifted.

```bash
# Sync the /my-lottery page and every page underneath it
agility sync --sourceGuid="abc123" --targetGuid="def456" --pages="/my-lottery"

# Several page structures at once
agility sync --sourceGuid="abc123" --targetGuid="def456" --pages="/my-lottery,/promotions"
```

#### Naming a page

Each selector is matched, case-insensitively, against:

- the page path — `/my-lottery` (a leading slash is optional, a trailing slash is ignored),
- the page name — `my-lottery`, or
- the page ID — `1042`.

Selectors are matched across every channel in the source instance.

> **Git Bash on Windows:** the shell rewrites a leading-slash argument into a Windows path, so
> `--pages=/my-lottery` arrives as `C:/Program Files/Git/my-lottery`. Drop the leading slash
> (`--pages="my-lottery"`), double it (`--pages="//my-lottery"`), or set `MSYS_NO_PATHCONV=1`.
> PowerShell and cmd are unaffected. The CLI detects this and says so rather than syncing the
> wrong thing.

#### What gets synced

- **The pages you named, plus all of their child pages,** to any depth.
- **Everything those pages need to render on the target:** the page templates they use, the
  content their Components reference (followed through linked-content fields, including whole
  lists), the models and containers behind that content, and the assets and galleries it
  points at.

Nothing else is touched. URL redirections, unrelated models and every page outside the
selected structures are left alone on the target.

#### What does NOT get synced: parent pages

A selected page's **parents are not synced**. They are only used to work out where the
selected pages belong in the target sitemap, which means they must already exist there.

If a parent has never been synced to the target, the run stops before writing anything:

```
❌ Parent pages of the selected pages have never been synced to the target:
  • [en-us] /products (pageID 3)
💡 Add them to --pages to sync them too, or run a sync that covers them first.
```

Either add the parent to `--pages`, or run a sync that covers it first.

#### Seeing the scope before anything is written

Every `--pages` run prints the resolved page tree before the first write, so you can confirm
the scope is what you expected:

```
🎯 PAGE SCOPE — only these pages and their dependencies will be synced

en-us
  website
    · /products (parent — left unchanged)
      → /products/my-lottery (pageID 10)
        + /products/my-lottery/rules (pageID 11)
        + /products/my-lottery/winners (pageID 12)
```

`→` is a page you named, `+` a child page that comes with it, and `·` a parent shown only for
context. Combine with `--preflight` to see the creates, updates and conflicts that scope
would produce without writing anything.

```bash
agility sync --sourceGuid="abc123" --targetGuid="def456" --pages="/my-lottery" --preflight
```

#### Notes and limits

- `--pages` cannot be combined with `--models`, `--models-with-deps` or `--containers`; each
  defines a different sync scope. Run them as separate syncs.
- A selector that matches no page anywhere stops the run and lists the available page paths.
- With multiple locales, the scope is resolved per locale. A page that exists in one locale
  but not another is reported per locale rather than failing the run.

---

### Selective Container Sync

`--containers` narrows a sync to one or more content containers.

Use it when several containers share a content model. Reusing one model across containers is
the right thing to do — but it means `--models-with-deps` acts on the model and sweeps in
*every* container built on it. If "AON Home Links" and "Mega Millions Home Links" are both
built on a Home Links model, syncing the model promotes both. `--containers` promotes the one
you name.

```bash
# Sync just this container and what its content depends on
agility sync --sourceGuid="abc123" --targetGuid="def456" --containers="AONHomeLinks"

# Several containers at once
agility sync --sourceGuid="abc123" --targetGuid="def456" --containers="AONHomeLinks,AONPromotions"
```

#### Naming a container

Each selector is matched, case-insensitively, against:

- the container reference name — `AONHomeLinks`,
- the container title as it reads in the CMS — `AON Home Links`, or
- the container ID — `312`.

#### What gets synced

- **The containers you named**, and the content items in them.
- **Everything that content needs:** the content it links to through linked-content fields
  (followed transitively, including whole lists), the containers that linked content lives in,
  the models behind all of it, and the assets and galleries it points at.

Nothing else is touched. Other containers on the same model, every page, every page template
and every URL redirection are left alone on the target.

A linked container comes in with only the items that were actually linked to, not its whole
contents — one reference into a large shared container does not drag the rest of it across.

#### Seeing the scope before anything is written

Every `--containers` run prints the resolved scope before the first write:

```
📦 CONTAINER SCOPE — only these containers and their dependencies will be synced

  → AON Home Links (AONHomeLinks) · model: HomeLinks

  Also synced, because in-scope content links to items in them:
  + Games (Games) · model: Game

  Content items in scope — en-us: 12
  Models in scope (2): Game, HomeLinks

  Other containers on these models — left unchanged on the target:
  · Mega Millions Home Links (MegaMillionsHomeLinks) · model: HomeLinks

  No pages, templates or URL redirections are touched by a container sync.
```

`→` is a container you named, `+` one that came along because your content links into it, and
`·` a container on the same model that this run leaves alone — the containers
`--models-with-deps` would have swept in.

Combine with `--preflight` to see the creates, updates and conflicts that scope would produce
without writing anything:

```bash
agility sync --sourceGuid="abc123" --targetGuid="def456" --containers="AONHomeLinks" --preflight
```

#### Notes and limits

- `--containers` cannot be combined with `--models`, `--models-with-deps` or `--pages`; each
  defines a different sync scope. Run them as separate syncs.
- A selector that matches no container stops the run and lists the available container names.
- The model behind a selected container *is* synced — it has to be, or the container cannot be
  created on the target. What stays behind is the other containers built on that model.
- With multiple locales, the container selection is the same for all of them; the content in
  scope is resolved per locale.

### Sync Token Management

The Agility CLI uses the Content Sync SDK for incremental content synchronization. Understanding how sync tokens work is crucial for managing pull and sync operations effectively.

#### How Sync Tokens Work

**Sync tokens** are stored in the `state/sync.json` file and enable incremental content synchronization:

```
agility-files/{instance-guid}/{locale}/preview/state/sync.json
agility-files/{instance-guid}/{locale}/live/state/sync.json
```

**Token Behavior:**

- **First Pull**: No sync token exists → **Full sync** downloads all content
- **Subsequent Pulls**: Sync token exists → **Incremental sync** downloads only changes since last pull
- **Content Sync SDK**: Automatically manages token creation and updates
- **Management SDK**: Templates, models, containers, assets, galleries don't use sync tokens

### Reference Mappings

Reference mappings persist state between two Agility CMS instances during sync operations. They establish relationships between source entities and their corresponding target entities, allowing the CLI to resolve dependencies and avoid conflicts during sync operations.

#### How Mappings Work

When you run a sync operation, the CLI performs a mapping process:

1. **Discovery Phase**: Analyzes both source and target instances to catalog all existing entities
2. **Mapping Creation**: Establishes relationships between source and target entities using reliable identification strategies
3. **Dependency Resolution**: Uses mappings to transform entity references (like model IDs, asset URLs, content references) from source values to target values during sync

#### Mapping Persistence

Mappings are automatically saved to disk to persist state between sync operations:

```
agility-files/
├── mappings/
│  └──{sourceGuid}-{targetGuid}/
│    └── {locale}/
│       ├── item/         # Content items
│       ├── page/         # Page definitions
│    ├── assets/           # Asset files and metadata
│    ├── galleries/    # Gallery definitions
│    ├── models/           # Content models
│    ├── containers/       # Content containers
│    ├── templates/        # Page templates
```

> **⚠️ CRITICAL WARNING: Mapping File Safety**
>
> **If you lose your mappings, syncing again will result in duplicate content being created in the target instance.** The CLI uses mappings to identify existing content and avoid duplicates. Without mappings, it cannot determine what already exists and will create new items.
>
> **Recommended Practices:**
>
> - **Persist your mappings** through shared file storage or a repository (e.g., Git) when working on a team
> - **Do not run multiple CLI processes against the same source→target pair at the same time** - each invocation handles exactly one source/target pair; running two overlapping processes against that same pair can still cause mapping conflicts and duplicate content
> - **Back up your `agility-files/mappings/` directory** before performing destructive operations

### Reverse Sync

Push changes made in the **target** instance back to the **source** instance, reusing the mapping files from the original sync.

```bash
agility reverse-sync --sourceGuid <original-source> --targetGuid <original-target> [options]
```

Pass the **same** `--sourceGuid` / `--targetGuid` you used for the forward `sync`. The CLI swaps the direction internally: it reads from the original target and writes into the original source. All other sync options (`--locales`, `--models`, `--preflight`, `--autoPublish`, ...) work the same way.

#### How it reuses mappings

- Mapping files stay in `agility-files/mappings/{sourceGuid}-{targetGuid}/` in their original orientation. No `{targetGuid}-{sourceGuid}` directory is created.
- Items that were synced forward are matched through the existing mapping records, so they are **updated** in the source rather than duplicated.
- Items that exist only in the target (created there after the forward sync) are created in the source, and a new mapping record is appended to the original file. A later forward `sync` picks that record up and treats the pair as already synced.
- Because reverse-sync writes to the original source instance, the CLI snapshots the mapping pair to `agility-files/mappings-backups/{sourceGuid}-{targetGuid}/{timestamp}/` before the first write of each run (skipped in `--preflight`).

#### Semantics to be aware of

- Sync never deletes. Items that exist only in the source are left alone.
- Do not run a forward `sync` and a `reverse-sync` against the same pair at the same time. Both rewrite the same mapping files and will clobber each other.
- Run `reverse-sync --preflight` first, review the report, then run for real.
- To check the result, run `verify --reverse` with the same GUIDs ([Verify after a reverse sync](#verify-after-a-reverse-sync)). A plain `verify` checks the forward direction.

```bash
# Forward sync A → B
agility sync --sourceGuid A --targetGuid B --locales en-us

# Later: pull B's edits back into A, reusing mappings/A-B
agility reverse-sync --sourceGuid A --targetGuid B --locales en-us --preflight
agility reverse-sync --sourceGuid A --targetGuid B --locales en-us
```

### Verify

Compare a synced target instance against its source and report every difference, independent of the sync's own logs and change tracking.

```bash
agility verify --sourceGuid <source> --targetGuid <target> [--reverse] [--locales en-us,fr-ca] [--channel website] [--models ...] [--pages ...] [--containers ...] [--jsonSummary <path>]
```

Use the same `--sourceGuid` / `--targetGuid` as the forward `sync`. Verify never writes to either instance or to the mapping files. To check a `reverse-sync`, add `--reverse` ([Verify after a reverse sync](#verify-after-a-reverse-sync)).

#### What it does

1. Waits until neither instance has a content update in progress (preview and published), up to 10 minutes.
2. Runs a full pull of both instances, then checks again. If an update ran during the pull, it pulls once more.
3. Compares the two instances through the mapping files:
   - mapping integrity (unmapped source items, mappings to missing targets, two sources mapped to one target)
   - models, containers and templates
   - content counts per model and container, list order, and field values (linked content, assets and companion fields resolved through the mappings)
   - component order within each page zone, and which zone each component is in
   - sitemap parent and sibling order per locale and channel

#### Results

- **Failures**: field mismatches, missing items, components in the wrong order or zone, sitemap order errors.
- **Warnings**: content that exists only on the target, publish-state differences. These don't fail the run.
- **Source defects**: differences explained by the source data, such as an item missing a required field or an item in a deleted container. These are listed but don't fail the run.

The console prints a summary table per locale and the first 20 findings per category. The full report is written to `--jsonSummary`, or to `agility-files/logs/verify-{source}-{target}-{timestamp}.json`.

| Exit code | Meaning                                                                       |
| --------- | ----------------------------------------------------------------------------- |
| `0`       | Target matches source                                                         |
| `1`       | Differences found                                                             |
| `2`       | Could not verify (auth, status check timeout, pull failure, missing mappings) |

```bash
# Blue/green: sync into the new instance, then prove it before switching traffic
agility sync --sourceGuid A --targetGuid B --locales en-us --preflight
agility sync --sourceGuid A --targetGuid B --locales en-us
agility verify --sourceGuid A --targetGuid B --locales en-us
```

#### Verify after a reverse sync

After a `reverse-sync`, run `verify` with `--reverse` and the **same** `--sourceGuid` / `--targetGuid` as the original sync, exactly as `reverse-sync` takes them:

```bash
agility reverse-sync --sourceGuid A --targetGuid B --locales en-us
agility verify --reverse --sourceGuid A --targetGuid B --locales en-us
```

- The original target (B) is the source of truth, and the original source (A) is checked against it. In the findings, "source" means B and "target" means A. The console header and the report say so.
- It reads the mapping files in `agility-files/mappings/A-B/`, the folder the original sync wrote, and doesn't change them.
- Something that exists only on A is a warning, since a reverse sync never touches it. Something added on B that didn't reach A is a failure.
- The report has `"reversed": true` and `"mappingPair"` (the original pair), with `"source"` and `"target"` set to the direction compared. Without `--jsonSummary` it is written to `agility-files/logs/verify-reverse-{source}-{target}-{timestamp}.json`.

Don't swap the GUIDs instead: there are no mapping files for the swapped pair, so verify stops with exit code `2`. A plain `verify` (no `--reverse`) after a reverse sync checks A → B, and reports everything that exists only on A as a failure.

## File Structure

The CLI organizes downloaded content in a structured format:

```
agility-files/
├── mappings/             # Reference mappings for sync operations
├── {instance-guid}/
│   └── {locale}/
│       ├── item/         # Content items
│       ├── page/         # Page definitions
│   ├── assets/           # Asset files and metadata
│   │   ├── json/         # Asset metadata
│   ├── galleries/        # Gallery definitions
│   ├── models/           # Content models
│   ├── model-availability/ # Component availability rules, one file per model that has any
│   ├── containers/       # Content containers
│   ├── templates/        # Page templates
│   ├── sitemap/          # Flat sitemap
│   ├── urlredirections/  # URL redirections
│   ├── state/            # Sync state and tokens
│   ├── nestedsitemap/    # Nested sitemap structure
├── logs/                 # Operation logs
```

### Asset files

Each asset's file is kept inside `agility-files/{instance-guid}/assets/`. An asset whose `originUrl` would resolve outside that folder is refused and reported as a failed asset, and the rest of the run carries on. In `push`, `sync` and `reverse-sync`, a source asset is refused when its file would be uploaded, and that makes the run exit `1`, as any failed asset does. One the target already has, with nothing to upload, is skipped as before. Fix or remove the asset in the source instance to clear a refusal. `pull` logs the error, and its exit code doesn't change.

## Configuration

### Environment Variables

For CI/CD pipelines and automation, you can configure the CLI using environment variables. Command line arguments always override environment variables when both are provided.

| Environment Variable       | Command Argument     | Description                                                      |
| -------------------------- | -------------------- | ---------------------------------------------------------------- |
| `AGILITY_GUID`             | `--sourceGuid`       | Default source instance GUID                                     |
| `AGILITY_TARGET_GUID`      | `--targetGuid`       | Default target instance GUID                                     |
| `AGILITY_LOCALES`          | `--locales`          | Comma-separated list of locales to operate on                    |
| `AGILITY_WEBSITE`          | `--channel`          | Default channel name                                             |
| `AGILITY_ELEMENTS`         | `--elements`         | Default elements to process                                      |
| `AGILITY_MODELS`           | `--models`           | Default models to sync (comma-separated, models only)            |
| `AGILITY_VERBOSE`          | `--verbose`          | Default verbose output setting                                   |
| `AGILITY_HEADLESS`         | `--headless`         | Default headless mode setting                                    |
| `AGILITY_OVERWRITE`        | `--overwrite`        | Default overwrite setting (sync only)                            |
| `AGILITY_DEV`              | `--dev`              | Internal/advanced: target Agility's development environment      |
| `AGILITY_TOKEN`            | `--token`            | Personal Access Token for headless/CI authentication (see below) |

### Personal Access Token (PAT) Authentication

The CLI supports two authentication methods:

- **Browser-based (default):** OAuth login opens automatically when you run `pull` or `sync`. Best for interactive use.
- **Personal Access Token:** A long-lived token you provide directly. Best for CI/CD pipelines, automation, and headless environments where a browser cannot open.

#### Getting a Personal Access Token

There is no UI for token management yet. PATs must be created by calling the Management API directly with an OAuth bearer token.

**Step 1 — Log in via the CLI to get an OAuth token**

```bash
agility login
```

This opens a browser window to authenticate and stores your OAuth token in the system keychain.

**Step 2 — Extract your OAuth token from the keychain**

On macOS:

```bash
security find-generic-password -s "agility-cli" -a "cli-auth-token:prod" -w | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])"
```

On Linux (GNOME keyring):

```bash
secret-tool lookup service agility-cli account cli-auth-token:prod | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['access_token'])"
```

**Step 3 — Determine your Management API base URL**

The URL is determined by the last character(s) of your instance GUID:

| GUID suffix | Base URL                     |
| ----------- | ---------------------------- |
| `u`         | `https://mgmt.aglty.io`      |
| `c`         | `https://mgmt-ca.aglty.io`   |
| `e`         | `https://mgmt-eu.aglty.io`   |
| `a`         | `https://mgmt-aus.aglty.io`  |
| `us2`       | `https://mgmt-usa2.aglty.io` |

**Step 4 — Create the PAT**

```bash
curl -X POST "https://mgmt.aglty.io/api/v1/tokens/create" \
  -H "Authorization: Bearer <your-oauth-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "Name": "my-ci-token",
    "ExpiryDate": "2027-12-31T00:00:00Z"
  }'
```

- `Name` is required (1–100 characters, unique per user)
- `ExpiryDate` is optional — defaults to 2 years from now if omitted (maximum allowed)

**Step 5 — Copy the token from the response**

A successful `201` response looks like:

```json
{
  "tokenID": "550e8400-...",
  "name": "my-ci-token",
  "expiryDate": "2027-12-31T00:00:00Z",
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
}
```

**Copy the `token` value immediately — it is only returned at creation time and cannot be retrieved again.**

**Constraints:**

- Maximum **10 active tokens** per user
- Maximum **2-year expiry** per token
- Tokens **cannot** be used to create or manage other tokens — OAuth login is required for token management
- Rate limited to **5 creation requests per hour**

#### Using a PAT with the CLI

Pass the token via the `--token` flag or the `AGILITY_TOKEN` environment variable:

```bash
# Pass as a flag
agility pull --sourceGuid="abc123" --token="your-pat-here"

# Or set as an environment variable
export AGILITY_TOKEN="your-pat-here"
agility pull --sourceGuid="abc123"

# Or add it to your .env file
echo 'AGILITY_TOKEN=your-pat-here' >> .env
```

Once provided, the CLI stores the PAT securely in your system keychain. Subsequent commands in the same environment will use the stored token automatically.

For CI/CD pipelines, combine `AGILITY_TOKEN` with `--headless` to suppress interactive output:

```bash
AGILITY_TOKEN="your-pat-here" agility sync \
  --sourceGuid="abc123" \
  --targetGuid="def456" \
  --headless
```

## Troubleshooting

### Authentication Issues

Authentication happens automatically when you use `pull` or `sync` commands. However, if you encounter authentication errors, you can manually manage your authentication:

```bash
# Clear existing authentication
agility logout

# Re-authenticate (opens browser window)
agility login
```

**Note:** The `login` command opens a browser window for secure authentication. You must be an Org Admin, Instance Admin, or have Manager role to perform CLI operations.

### Log Files

All operations create detailed logs. Check the following locations:

- Operation logs: `agility-files/{instance-guid}/{locale}/preview/logs/` or `agility-files/{instance-guid}/{locale}/live/logs/`
- General logs: `agility-files/logs/` (if applicable)

## Contributing

### Branching and Development

All work happens on feature branches off `main`. When your change is ready, open a pull request and squash-merge it into `main`. This keeps the commit history on `main` linear and easy to read.

```bash
# Start a feature
git checkout main && git pull
git checkout -b feat/my-feature

# ... make changes ...

# Push and open a PR, then squash-merge via GitHub
```

### Releasing to npm

Releases are published to npm automatically via GitHub Actions when a version tag is pushed to a commit on `main`.

**Steps:**

1. Bump the version in `package.json` on `main` (directly or via a PR)
2. Pull the latest `main` locally, then tag and push:

```bash
git checkout main && git pull
git tag v1.0.0-beta.14.0
git push origin v1.0.0-beta.14.0
```

The workflow will verify the tag is on `main`, build the project, and publish to npm. Tags pushed on non-`main` commits are ignored.

> **Required secret:** The repo must have an `NPM_TOKEN` secret (Settings → Secrets → Actions) set to an npm Automation token with publish access to `@agility/cli`.

---

## Support

- **Documentation**: [Agility CMS Help Center](https://help.agilitycms.com/hc/en-us)
- **Community**: [Agility Slack](https://join.slack.com/t/agilitycommunity/shared_invite/enQtNzI2NDc3MzU4Njc2LWI2OTNjZTI3ZGY1NWRiNTYzNmEyNmI0MGZlZTRkYzI3NmRjNzkxYmI5YTZjNTg2ZTk4NGUzNjg5NzY3OWViZGI)
- **Issues**: [GitHub Issues](https://github.com/agility/agility-cms-management-cli/issues)
- **Website**: [agilitycms.com](https://agilitycms.com)

---

_Built with ❤️ by the Agility CMS team_
