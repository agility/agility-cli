import { Endpoint, flag, pos, takeSkip } from "../types";

const listParams = (a: any) => ({
  filter: a.filter ?? "",
  fields: a.listFields ?? "",
  sortDirection: a.direction ?? "",
  sortField: a.sort ?? "",
  showDeleted: !!a.showDeleted,
  take: a.take,
  skip: a.skip,
});

/**
 * A content-list response as people read it (2.0.1). The API nests its rows one level (`items: [[…]]`) and names the
 * content ID `itemContainerID`; `contentItemID` is the version ID, which `content get` doesn't take. Each page is
 * flattened, so `--all` pages by rows (in 2.0.0 it advanced one row per request and repeated rows), and every row gets
 * `contentID` (the ID `content get`, `publish` and the rest take) and `versionID`. The API's own fields stay on each
 * row, but the shape changes: `items` is a flat list of rows, not one inner list per page. A script that read 2.0.0's
 * `items[0][…]` must read `items[…]` (release note on PR #287).
 */
export function normalizeContentList(result: any): any {
  if (!result || typeof result !== "object" || !Array.isArray(result.items)) return result;
  const rows = result.items.every((row: unknown) => Array.isArray(row)) ? result.items.flat() : result.items;
  return {
    ...result,
    items: rows.map((row: any) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) return row;
      const ids: Record<string, unknown> = {};
      if (row.contentID === undefined && row.itemContainerID !== undefined) ids.contentID = row.itemContainerID;
      if (row.versionID === undefined && row.contentItemID !== undefined) ids.versionID = row.contentItemID;
      return { ...ids, ...row };
    }),
  };
}

// Only flags the SDK method really sends: getContentItems sends filter but not showDeleted, and
// getContentList sends showDeleted but not filter (it takes --where instead). A flag that is
// accepted and dropped would look applied while it isn't.
const listFlags = [
  ...takeSkip(50),
  flag("sort", "string", "Field to sort by"),
  flag("direction", "string", "Sort direction", { choices: ["asc", "desc"] }),
  flag("list-fields", "string", "Comma-separated fields for the server to return"),
];

export const content: Endpoint[] = [
  {
    resource: "content",
    action: "get",
    describe: "Get a content item",
    effect: "read",
    sdk: ["contentMethods.getContentItem"],
    args: [pos("id", "number", "Content item ID")],
    needsLocale: true,
    call: (c, a) => c.contentMethods.getContentItem(a.id, a.guid, a.locale),
  },
  {
    resource: "content",
    action: "list",
    describe: "List the items in a container (each row's contentID is the ID other content commands take)",
    effect: "read",
    sdk: ["contentMethods.getContentItems"],
    args: [
      pos("referenceName", "string", "Container reference name"),
      ...listFlags,
      flag("filter", "string", "Server-side filter expression"),
    ],
    needsLocale: true,
    paged: { take: "take", skip: "skip" },
    call: async (c, a) =>
      normalizeContentList(await c.contentMethods.getContentItems(a.referenceName, a.guid, a.locale, listParams(a))),
  },
  {
    resource: "content",
    action: "list-filtered",
    describe: "List the items in a container with a structured filter",
    effect: "read",
    sdk: ["contentMethods.getContentList"],
    args: [
      pos("referenceName", "string", "Container reference name"),
      ...listFlags,
      flag("show-deleted", "boolean", "Include deleted items", { default: false }),
      flag("where", "json", "ContentListFilterModel as JSON, @file.json or - for stdin"),
    ],
    needsLocale: true,
    paged: { take: "take", skip: "skip" },
    call: async (c, a) =>
      normalizeContentList(
        await c.contentMethods.getContentList(a.referenceName, a.guid, a.locale, listParams(a), a.where)
      ),
  },
  {
    resource: "content",
    action: "history",
    describe: "Version history of a content item",
    effect: "read",
    sdk: ["contentMethods.getContentHistory"],
    args: [pos("id", "number", "Content item ID"), ...takeSkip(50)],
    needsLocale: true,
    call: (c, a) => c.contentMethods.getContentHistory(a.locale, a.guid, a.id, a.take, a.skip),
  },
  {
    resource: "content",
    action: "comments",
    describe: "Workflow comments on a content item",
    effect: "read",
    sdk: ["contentMethods.getContentComments"],
    args: [pos("id", "number", "Content item ID"), ...takeSkip(50)],
    needsLocale: true,
    call: (c, a) => c.contentMethods.getContentComments(a.locale, a.guid, a.id, a.take, a.skip),
  },
];
