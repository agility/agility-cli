# `agility manage` command reference

<!-- Generated from src/manage/registry by `npm run docs:manage`. Do not edit by hand. -->

How `manage` works (output, the `--json` result document, exit codes, confirmation) is in the README's [Manage Command](../README.md#manage-command) section. This page lists every command.

## Flags every command takes

| Flag | Type | Default | Description |
|---|---|---|---|
| `--guid` | string |  | Instance GUID. Defaults to AGILITY_GUID in .env. |
| `--locale` | string |  | Locale, e.g. en-us. Defaults to the instance's only locale. |
| `--json` | boolean | `false` | Print one JSON document with status, exit code, result and errors |
| `--output` | json\|table | `"json"` | Result format without --json |
| `--fields` | string |  | Comma-separated fields to keep (dotted paths allowed), e.g. contentID,fields.title |
| `--all` | boolean | `false` | Page through every result of a list action |
| `--token` | string |  | Personal access token. Defaults to AGILITY_TOKEN or your login. |
| `--dev` | boolean | `false` | Use the dev environment |
| `--yes` | boolean | `false` | Writes and deletes: run without the confirmation prompt (required when there's no terminal) |
| `--dry-run` | boolean | `false` | Writes and deletes: show what would be sent, and send nothing |
| `--wait` | boolean | `true` | Wait for the write's batch to finish and report each item. --no-wait returns the batch IDs |
| `--timeout` | number | `300` | Seconds to wait for a batch |

87 commands: 43 reads, 33 writes, 11 deletes, plus `manage request`.

[content](#content) · [page](#page) · [template](#template) · [model](#model) · [container](#container) · [asset](#asset) · [gallery](#gallery) · [batch](#batch) · [user](#user) · [webhook](#webhook) · [redirect](#redirect) · [instance](#instance) · [search](#search)

## content

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage content get <id>` | read | `id` (number): Content item ID<br>*needs a locale* | Get a content item |
| `agility manage content list <referenceName>` | read | `referenceName` (string): Container reference name<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>`--sort` (string)<br>`--direction` (string, asc\|desc)<br>`--filter` (string)<br>`--list-fields` (string)<br>`--show-deleted` (boolean, default false)<br>*needs a locale*<br>*paged* | List the items in a container |
| `agility manage content list-filtered <referenceName>` | read | `referenceName` (string): Container reference name<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>`--sort` (string)<br>`--direction` (string, asc\|desc)<br>`--filter` (string)<br>`--list-fields` (string)<br>`--show-deleted` (boolean, default false)<br>`--where` (json)<br>*needs a locale*<br>*paged* | List the items in a container with a structured filter |
| `agility manage content history <id>` | read | `id` (number): Content item ID<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>*needs a locale* | Version history of a content item |
| `agility manage content comments <id>` | read | `id` (number): Content item ID<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>*needs a locale* | Workflow comments on a content item |
| `agility manage content save` | write | `--data` (json, required)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Create or update content items (an object, or an array for several) |
| `agility manage content publish <id>` | write | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Publish a content item |
| `agility manage content unpublish <id>` | write | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Unpublish a content item |
| `agility manage content request-approval <id>` | write | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Request approval for a content item |
| `agility manage content approve <id>` | write | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Approve a content item |
| `agility manage content decline <id>` | write | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Decline a content item |
| `agility manage content delete <id>` | delete | `id` (number): Content item ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Delete a content item |
| `agility manage content workflow <operation> <ids>` | write | `operation` (string): Workflow operation<br>`ids` (number[]): Comma-separated content item IDs<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Run a workflow operation on several content items in one batch |
| `agility manage content reorder <referenceName> <ids>` | write | `referenceName` (string): List reference name<br>`ids` (number[]): Comma-separated content item IDs, in the new order<br>`--skip-unknown` (boolean, default false)<br>*needs a locale* | Set the order of the items in a list |

## page

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage page get <id>` | read | `id` (number): Page ID<br>*needs a locale* | Get a page |
| `agility manage page sitemap` | read | *needs a locale* | The page tree for a locale |
| `agility manage page history <id>` | read | `id` (number): Page ID<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>*needs a locale* | Version history of a page |
| `agility manage page comments <id>` | read | `id` (number): Page ID<br>`--take` (number, default 50)<br>`--skip` (number, default 0)<br>*needs a locale* | Workflow comments on a page |
| `agility manage page save` | write | `--data` (json, required)<br>`--parent-id` (number)<br>`--place-before` (number)<br>`--other-locale-page-id` (number)<br>`--other-locale` (string)<br>`--link-existing-components` (boolean, default false)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Create or update a page |
| `agility manage page move <id>` | write | `id` (number): Page ID<br>`--parent-id` (number)<br>`--place-before` (number)<br>*needs a locale* | Move a page in the sitemap |
| `agility manage page publish <id>` | write | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Publish a page |
| `agility manage page unpublish <id>` | write | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Unpublish a page |
| `agility manage page request-approval <id>` | write | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Request approval for a page |
| `agility manage page approve <id>` | write | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Approve a page |
| `agility manage page decline <id>` | write | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Decline a page |
| `agility manage page delete <id>` | delete | `id` (number): Page ID<br>`--comments` (string)<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Delete a page |
| `agility manage page workflow <operation> <ids>` | write | `operation` (string): Workflow operation<br>`ids` (number[]): Comma-separated page IDs<br>*needs a locale*<br>*waits for its batch (`--timeout`, `--no-wait`)* | Run a workflow operation on several pages in one batch |

## template

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage template list` | read | `--zones` (boolean, default false)<br>`--search` (string)<br>*needs a locale* | List page templates |
| `agility manage template get <id>` | read | `id` (number): Page template ID<br>*needs a locale* | Get a page template |
| `agility manage template get-by-name <name>` | read | `name` (string): Page template name<br>*needs a locale* | Get a page template by name |
| `agility manage template item-templates <id>` | read | `id` (number): Page template ID<br>*needs a locale* | The zone definitions of a page template |
| `agility manage template save` | write | `--data` (json, required)<br>*needs a locale* | Create or update a page template |
| `agility manage template delete <id>` | delete | `id` (number): Page template ID<br>*needs a locale* | Delete a page template |

## model

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage model get <id>` | read | `id` (number): Model ID | Get a content or component model |
| `agility manage model get-by-name <referenceName>` | read | `referenceName` (string): Model reference name | Get a model by reference name |
| `agility manage model list` | read | `--type` (string, content\|component, default "content")<br>`--include-defaults` (boolean, default false) | List content models, or component models with --type component |
| `agility manage model availability <id>` | read | `id` (number): Component model ID | Get a component model's availability rules (who can add it, where it can go) |
| `agility manage model availability-list` | read |  | List the availability rules of every model that has any |
| `agility manage model save` | write | `--data` (json, required) | Create or update a content or component model |
| `agility manage model save-availability <id>` | write | `id` (number): Component model ID<br>`--data` (json, required) | Save a component model's availability rules (who can add it, where it can go) |
| `agility manage model delete <id>` | delete | `id` (number): Model ID | Delete a model |

## container

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage container get <id>` | read | `id` (number): Container ID | Get a container |
| `agility manage container get-by-name <referenceName>` | read | `referenceName` (string): Container reference name | Get a container by reference name |
| `agility manage container list` | read |  | List every container |
| `agility manage container list-paged` | read | `--take` (number, default 100)<br>`--skip` (number, default 0)<br>`--updated-since` (string)<br>*paged* | List containers a page at a time |
| `agility manage container by-model <modelId>` | read | `modelId` (number): Model ID | List the containers that use a model |
| `agility manage container security <id>` | read | `id` (number): Container ID | Get a container's permissions |
| `agility manage container notifications <id>` | read | `id` (number): Container ID | List a container's notification settings |
| `agility manage container save` | write | `--data` (json, required)<br>`--force-reference-name` (boolean, default false) | Create or update a container |
| `agility manage container delete <id>` | delete | `id` (number): Container ID | Delete a container |

## asset

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage asset list` | read | `--take` (number, default 100)<br>`--skip` (number, default 0)<br>*paged* | List media |
| `agility manage asset get <id>` | read | `id` (number): Media ID | Get a media item |
| `agility manage asset get-by-url <url>` | read | `url` (string): Media URL | Get a media item by its URL |
| `agility manage asset default-container` | read |  | The instance's default media container |
| `agility manage asset upload <file>` | write | `file` (string): Local file to upload<br>`--folder` (string, default "/")<br>`--gallery-id` (number) | Upload a file |
| `agility manage asset move <id> <folder>` | write | `id` (number): Asset (media) ID<br>`folder` (string): Destination folder path | Move an asset to another folder |
| `agility manage asset delete <id>` | delete | `id` (number): Asset (media) ID | Delete an asset |
| `agility manage asset folder-create <path>` | write | `path` (string): Folder path (origin key) | Create an asset folder |
| `agility manage asset folder-rename <path> <newName>` | write | `path` (string): Current folder path<br>`newName` (string): New folder path<br>`--media-id` (number) | Rename an asset folder |
| `agility manage asset folder-delete <path>` | delete | `path` (string): Folder path (origin key)<br>`--media-id` (number) | Delete an asset folder |

## gallery

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage gallery list` | read | `--search` (string)<br>`--take` (number, default 100)<br>`--skip` (number, default 0)<br>*paged* | List galleries |
| `agility manage gallery get <id>` | read | `id` (number): Gallery ID | Get a gallery |
| `agility manage gallery get-by-name <name>` | read | `name` (string): Gallery name | Get a gallery by name |
| `agility manage gallery save` | write | `--data` (json, required) | Create or update a gallery |
| `agility manage gallery delete <id>` | delete | `id` (number): Gallery ID | Delete a gallery |

## batch

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage batch get <id>` | read | `id` (number): Batch ID<br>`--expand` (boolean, default false) | Get a batch and its state |
| `agility manage batch types` | read |  | The batch operation and state types |
| `agility manage batch publish <id>` | write | `id` (number): Batch ID<br>*waits for its batch (`--timeout`, `--no-wait`)* | Publish the items of a batch |
| `agility manage batch unpublish <id>` | write | `id` (number): Batch ID<br>*waits for its batch (`--timeout`, `--no-wait`)* | Unpublish the items of a batch |
| `agility manage batch approve <id>` | write | `id` (number): Batch ID<br>*waits for its batch (`--timeout`, `--no-wait`)* | Approve the items of a batch |
| `agility manage batch decline <id>` | write | `id` (number): Batch ID<br>*waits for its batch (`--timeout`, `--no-wait`)* | Decline the items of a batch |
| `agility manage batch request-approval <id>` | write | `id` (number): Batch ID<br>*waits for its batch (`--timeout`, `--no-wait`)* | Request approval for the items of a batch |

## user

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage user list` | read |  | List the users with access to the instance |
| `agility manage user me` | read |  | The signed-in user |
| `agility manage user get <id>` | read | `id` (number): Server user ID | Get a user by server user ID |
| `agility manage user save <email>` | write | `email` (string): The user's email address<br>`--roles` (json, required)<br>`--first-name` (string)<br>`--last-name` (string) | Add a user to the instance, or change their roles |
| `agility manage user delete <id>` | delete | `id` (number): User ID | Remove a user from the instance |

## webhook

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage webhook list` | read | `--take` (number, default 50)<br>`--page-token` (string) | List webhooks |
| `agility manage webhook get <id>` | read | `id` (string): Webhook ID | Get a webhook |
| `agility manage webhook history <id>` | read | `id` (string): Webhook ID<br>`--from` (string)<br>`--to` (string)<br>`--take` (number, default 50)<br>`--page-token` (string) | Delivery history of a webhook |
| `agility manage webhook save` | write | `--data` (json, required) | Create or update a webhook |
| `agility manage webhook delete <id>` | delete | `id` (string): Webhook ID | Delete a webhook |
| `agility manage webhook rotate-secret <id>` | write | `id` (string): Webhook ID | Issue a new signing secret for a webhook |

## redirect

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage redirect delete <ids>` | delete | `ids` (number[]): Comma-separated URL redirection IDs | Delete URL redirections |

## instance

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage instance locales` | read |  | The instance's locales |
| `agility manage instance fetch-status` | read | `--mode` (string, fetch\|preview, default "fetch")<br>`--wait` (boolean, default false) | Fetch API sync status |

## search

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage search query <text>` | read | `text` (string): Text to search for; quote a phrase for an exact match<br>`--kinds` (string[])<br>`--containers` (string[])<br>`--models` (string[])<br>`--state` (string, staging\|published\|unpublished\|any)<br>`--modified-after` (string)<br>`--take` (number, default 25)<br>`--skip` (number, default 0) | Search content, components, pages, assets, models and containers |

## request

| Command | Effect | Arguments | Description |
|---|---|---|---|
| `agility manage request <method> <path>` | any | `method`: GET, POST, PUT or DELETE<br>`path`: relative to `/api/v1/instance/<guid>/`, e.g. `roles`<br>`--data` (json) | A raw Management API call, for routes the SDK doesn't wrap. POST, PUT and DELETE are treated as writes. |
