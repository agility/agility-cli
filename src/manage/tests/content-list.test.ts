import { callAll } from "../runner";
import { content, normalizeContentList } from "../registry/content";
import { Endpoint } from "../types";

// What the Management API returns for `{locale}/list/{referenceName}`: rows nested one level, the content ID named
// itemContainerID and the version ID contentItemID (system-overview components/management-api.md).
const page = (from: number, to: number, total: number) => ({
  recordOffset: from,
  totalCount: total,
  pageSize: to - from,
  items: [
    Array.from({ length: to - from }, (_, i) => ({
      contentItemID: 900 + from + i,
      itemContainerID: 10 + from + i,
      contentViewID: 6,
    })),
  ],
});

describe("normalizeContentList (2.0.1)", () => {
  it("flattens the rows and adds contentID and versionID, keeping the API's fields", () => {
    const r = normalizeContentList(page(0, 2, 2));
    expect(r.items).toEqual([
      { contentID: 10, versionID: 900, contentItemID: 900, itemContainerID: 10, contentViewID: 6 },
      { contentID: 11, versionID: 901, contentItemID: 901, itemContainerID: 11, contentViewID: 6 },
    ]);
    expect(r.totalCount).toBe(2);
  });

  it("leaves rows that already have a contentID, flat lists and other shapes alone", () => {
    expect(normalizeContentList({ items: [{ contentID: 5, x: 1 }] }).items).toEqual([{ contentID: 5, x: 1 }]);
    expect(normalizeContentList({ items: [] }).items).toEqual([]);
    expect(normalizeContentList(null)).toBeNull();
    expect(normalizeContentList({ totalCount: 0 })).toEqual({ totalCount: 0 });
  });

  it.each(["list", "list-filtered"])("content %s returns the normalized rows", async (action) => {
    const e = content.find((x) => x.action === action)!;
    const client: any = {
      contentMethods: {
        getContentItems: async () => page(0, 2, 2),
        getContentList: async () => page(0, 2, 2),
      },
    };
    const r: any = await e.call(client, { guid: "g", locale: "en-us", referenceName: "posts", take: 50, skip: 0 });
    expect(r.items.map((x: any) => x.contentID)).toEqual([10, 11]);
  });

  it("--all pages by rows: 25 items at 10 a page is 3 requests with no repeats", async () => {
    const e = content.find((x) => x.action === "list")!;
    const skips: number[] = [];
    const client: any = {
      contentMethods: {
        getContentItems: async (_r: string, _g: string, _l: string, p: any) => {
          skips.push(p.skip);
          return page(p.skip, Math.min(p.skip + p.take, 25), 25);
        },
      },
    };
    const r: any = await callAll(e as Endpoint, client, {
      guid: "g",
      locale: "en-us",
      referenceName: "posts",
      take: 10,
      skip: 0,
    });
    expect(skips).toEqual([0, 10, 20]);
    expect(r.items.map((x: any) => x.contentID)).toEqual(Array.from({ length: 25 }, (_, i) => 10 + i));
  });
});
