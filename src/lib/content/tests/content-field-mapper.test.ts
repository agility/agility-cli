import { resetState } from "core/state";
import { ContentFieldMapper, createContentFieldMapper } from "lib/content/content-field-mapper";

// Prevent ContentItemMapper and AssetMapper constructors from touching the filesystem
jest.mock("lib/mappers/content-item-mapper", () => ({
  ContentItemMapper: jest.fn().mockImplementation(() => ({
    getContentItemMappingByContentID: jest.fn().mockReturnValue(null),
  })),
}));

jest.mock("lib/mappers/asset-mapper", () => ({
  AssetMapper: jest.fn().mockImplementation(() => ({
    getAssetMappingByMediaUrl: jest.fn().mockReturnValue(null),
    remapUrlByContainer: jest.fn().mockReturnValue(null),
  })),
}));

// Prevent AssetReferenceExtractor from causing side-effects
jest.mock("lib/assets/asset-reference-extractor", () => ({
  AssetReferenceExtractor: jest.fn().mockImplementation(() => ({})),
}));

beforeEach(() => {
  resetState();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeMapper(): ContentFieldMapper {
  return new ContentFieldMapper();
}

function makeReferenceMapper(overrides: any = {}): any {
  return {
    getContentItemMappingByContentID: jest.fn().mockReturnValue(null),
    ...overrides,
  };
}

function makeAssetMapper(overrides: any = {}): any {
  return {
    getAssetMappingByMediaUrl: jest.fn().mockReturnValue(null),
    remapUrlByContainer: jest.fn().mockReturnValue(null),
    isKnownAssetUrl: jest.fn().mockReturnValue(false),
    ...overrides,
  };
}

// ─── createContentFieldMapper ─────────────────────────────────────────────────

describe("createContentFieldMapper", () => {
  it("returns a ContentFieldMapper instance", () => {
    expect(createContentFieldMapper()).toBeInstanceOf(ContentFieldMapper);
  });
});

// ─── mapContentFields — null / non-object inputs ──────────────────────────────

describe("ContentFieldMapper.mapContentFields", () => {
  let mapper: ContentFieldMapper;

  beforeEach(() => {
    mapper = makeMapper();
  });

  describe("null / non-object inputs", () => {
    it.each([
      ["null", null],
      ["undefined", undefined],
      ["a number", 42],
      ["a string", "hello"],
    ])("returns the input unchanged for %s with zero warnings/errors", (_label, input) => {
      const result = mapper.mapContentFields(input as any);
      expect(result.mappedFields).toBe(input);
      expect(result.validationWarnings).toBe(0);
      expect(result.validationErrors).toBe(0);
    });
  });

  describe("primitive field pass-through", () => {
    it("passes through string, number and boolean fields unchanged when no context is given", () => {
      const fields = { title: "Hello", count: 5, active: true };
      const result = mapper.mapContentFields(fields);
      expect(result.mappedFields).toEqual(fields);
      expect(result.validationErrors).toBe(0);
    });
  });

  describe("list reference fields", () => {
    it("passes through a referencename+fulllist field unchanged", () => {
      const fields = {
        items: { referencename: "my-list", fulllist: true },
      };
      const result = mapper.mapContentFields(fields);
      expect(result.mappedFields.items).toEqual(fields.items);
      expect(result.validationErrors).toBe(0);
    });

    it("passes through a referenceName+fullList (camelCase) field unchanged", () => {
      const fields = {
        items: { referenceName: "other-list", fullList: true },
      };
      const result = mapper.mapContentFields(fields);
      expect(result.mappedFields.items).toEqual(fields.items);
    });
  });

  describe("asset attachment fields — no context", () => {
    it("returns a warning when a single asset object has no referenceMapper context", () => {
      const fields = { image: { url: "https://cdn.aglty.io/guid/assets/photo.jpg", label: "Hero" } };
      const result = mapper.mapContentFields(fields);
      expect(result.validationWarnings).toBeGreaterThan(0);
    });

    it("returns a warning for an AttachmentList array when no referenceMapper context is provided", () => {
      const fields = {
        gallery: [{ url: "https://cdn.aglty.io/guid/assets/a.jpg" }, { url: "https://cdn.aglty.io/guid/assets/b.jpg" }],
      };
      const result = mapper.mapContentFields(fields);
      expect(result.validationWarnings).toBeGreaterThan(0);
    });
  });

  describe("asset attachment fields — with context", () => {
    it("maps the URL using assetMapper when an exact URL match is found", () => {
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest.fn().mockReturnValue({
          sourceUrl: "https://cdn.aglty.io/src/assets/photo.jpg",
          targetUrl: "https://cdn.aglty.io/tgt/assets/photo.jpg",
        }),
      });
      const context = {
        referenceMapper: makeReferenceMapper(),
        assetMapper,
      };
      const fields = { image: { url: "https://cdn.aglty.io/src/assets/photo.jpg", label: "Hero" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.image.url).toBe("https://cdn.aglty.io/tgt/assets/photo.jpg");
      expect(result.validationErrors).toBe(0);
    });

    it("leaves the URL unchanged when assetMapper returns null", () => {
      const context = {
        referenceMapper: makeReferenceMapper(),
        assetMapper: makeAssetMapper(),
      };
      const fields = { image: { url: "https://cdn.aglty.io/guid/assets/photo.jpg" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.image.url).toBe("https://cdn.aglty.io/guid/assets/photo.jpg");
    });

    it("maps URLs in an array of asset objects", () => {
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest.fn().mockImplementation((url: string) => {
          if (url === "https://cdn.aglty.io/src/assets/a.jpg") {
            return { sourceUrl: url, targetUrl: "https://cdn.aglty.io/tgt/assets/a.jpg" };
          }
          return null;
        }),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = {
        gallery: [{ url: "https://cdn.aglty.io/src/assets/a.jpg" }],
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.gallery[0].url).toBe("https://cdn.aglty.io/tgt/assets/a.jpg");
    });
  });

  describe("content reference fields", () => {
    it("adds a warning when a contentid field has no referenceMapper context", () => {
      const fields = { related: { contentid: 10 } };
      const result = mapper.mapContentFields(fields);
      expect(result.validationWarnings).toBeGreaterThan(0);
    });

    it("maps contentid when referenceMapper finds the source content", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ contentID: 99 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { related: { contentid: 10 } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.related.contentid).toBe(99);
      expect(result.validationErrors).toBe(0);
    });

    it("maps contentID (capital D) when referenceMapper finds the source content", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ contentID: 77 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { link: { contentID: 10 } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.link.contentID).toBe(77);
    });

    it("increments warnings when contentid mapping is not found", () => {
      const context = {
        referenceMapper: makeReferenceMapper(),
        assetMapper: makeAssetMapper(),
      };
      const fields = { related: { contentid: 10 } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.validationWarnings).toBeGreaterThan(0);
    });

    it("maps sortids by replacing each source ID with its target ID", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          const map: Record<number, number> = { 1: 101, 2: 102, 3: 103 };
          return map[id] ? { contentID: map[id] } : null;
        }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { list: { sortids: "1,2,3" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.list.sortids).toBe("101,102,103");
    });

    it("keeps original ID when sortid mapping is not found", () => {
      const context = {
        referenceMapper: makeReferenceMapper(),
        assetMapper: makeAssetMapper(),
      };
      const fields = { list: { sortids: "5,6" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.list.sortids).toBe("5,6");
    });
  });

  // ─── single-item linked-content selection (PROD-2341) ───────────────────────
  describe("single-item linked-content selection", () => {
    it("emits the remapped contentID as a SCALAR string for { contentid, fulllist:false } (the drawGame shape)", () => {
      // Real mapper records expose `targetContentID`, NOT `contentID`; the remap must read that,
      // and the batch engine reads the field with `row[col] as string`, so it must be a scalar.
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 571 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { drawGame: { contentid: 11868, fulllist: false } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.drawGame).toBe("571");
      expect(result.validationErrors).toBe(0);
    });

    it("handles the capital-D contentID / fullList keys for a single-item selection", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 109 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { drawGame: { contentID: 11877, fullList: false } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.drawGame).toBe("109");
    });

    it("warns and leaves the value untouched when the referenced item is not mapped", () => {
      const context = { referenceMapper: makeReferenceMapper(), assetMapper: makeAssetMapper() };
      const fields = { drawGame: { contentid: 99999, fulllist: false } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.drawGame).toEqual({ contentid: 99999, fulllist: false });
      expect(result.validationWarnings).toBeGreaterThan(0);
    });

    it("leaves an empty selection ({ fulllist:false }, no contentid) unchanged", () => {
      const context = { referenceMapper: makeReferenceMapper(), assetMapper: makeAssetMapper() };
      const fields = { drawGame: { fulllist: false } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.drawGame).toEqual({ fulllist: false });
    });

    it("does NOT scalar-ize a bare nested { contentid } reference (no fulllist key) — keeps object remap via targetContentID", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 99 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { related: { contentid: 10 } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.related).toEqual({ contentid: 99 });
    });

    it("does NOT scalar-ize a whole-list link ({ fulllist:true }) — leaves it as a list reference", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 571 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { items: { referencename: "somelist", fulllist: true } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.items).toEqual({ referencename: "somelist", fulllist: true });
    });

    it("remaps sortids (multi-select) using targetContentID as a comma string", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          const map: Record<number, number> = { 11868: 571, 11877: 109 };
          return map[id] ? { targetContentID: map[id] } : null;
        }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { list: { sortids: "11868,11877" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.list.sortids).toBe("571,109");
    });

    // PROD-2442: a full-list "grid" Linked Content field looks exactly like a bare list-by-name
    // reference (referencename + fulllist:true) but can ALSO carry a populated sortids — a custom
    // sort order, via the model's SortIDFieldName setting. isListReferenceField() used to match on
    // referencename+fulllist alone and short-circuit mapSingleField() before this sortids remap ever
    // ran, shipping raw SOURCE content IDs to the target. Confirmed live against a Shared Grid field
    // with a custom sort order on test instance a921a90f-us2.
    it("PROD-2442: remaps sortids on a full-list grid field instead of treating it as an inert list reference", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          const map: Record<number, number> = { 13084: 14084, 13085: 14085, 13086: 14086, 13087: 14087, 13088: 14088 };
          return map[id] ? { targetContentID: map[id] } : null;
        }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = {
        sharedGridSorted: {
          referencename: "linktesttargets",
          containerID: 1667,
          sortids: "13088,13087,13086,13085,13084",
          fulllist: true,
        },
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.sharedGridSorted.sortids).toBe("14088,14087,14086,14085,14084");
      // still a full-list link, unrelated properties untouched
      expect(result.mappedFields.sharedGridSorted.fulllist).toBe(true);
      expect(result.mappedFields.sharedGridSorted.referencename).toBe("linktesttargets");
    });

    it("still treats a full-list field with no populated sortids as an inert list reference (no regression)", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 999 }),
      });
      const context = { referenceMapper, assetMapper: makeAssetMapper() };
      const fields = { sharedGridPlain: { referencename: "linktesttargets", sortids: "", fulllist: true } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.sharedGridPlain).toEqual({ referencename: "linktesttargets", sortids: "", fulllist: true });
    });
  });

  // ─── schema-driven linked-content dropdown companion remap (PROD-2431/PROD-2435) ───────────
  // The companion field that actually carries the raw content ID(s) for a linked-content dropdown
  // is named by that field's own model setting, LinkeContentDropdownValueField — not by any fixed
  // suffix convention (confirmed against the target instance's own schema: only 4 of 14 dropdown
  // fields use "<field>_ValueField"; the rest, like PlayslipSection's "linkedContentId" or
  // HotAndColdNumbersSection's "LinkedContentValue", don't). So the mapper reads it off context.model.
  describe("linked-content dropdown companion remap (schema-driven)", () => {
    function makeModel(fields: Array<{ name: string; valueField?: string }>) {
      return {
        fields: fields.map((f) => ({
          name: f.name,
          settings: f.valueField ? { LinkeContentDropdownValueField: f.valueField } : {},
        })),
      };
    }

    it("PROD-2431: remaps a checkbox/multi-select field's companion (suffix-named) alongside sortids", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          const map: Record<number, number> = { 12689: 14, 12690: 18, 12691: 17, 12693: 16 };
          return map[id] ? { targetContentID: map[id] } : null;
        }),
      });
      const model = makeModel([{ name: "levelConfig", valueField: "levelConfig_ValueField" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = {
        levelConfig: { referencename: "loyaltyassets", sortids: "18,17,16,14", fulllist: false },
        levelConfig_ValueField: "12689,12690,12691,12693",
      };
      const result = mapper.mapContentFields(fields, context);
      // sortids is already target-side order and passes through the existing content-reference path
      expect(result.mappedFields.levelConfig.sortids).toBe("18,17,16,14");
      // the previously-untouched companion now carries the remapped target IDs, not the source IDs
      expect(result.mappedFields.levelConfig_ValueField).toBe("14,18,17,16");
      expect(result.validationErrors).toBe(0);
    });

    it("PROD-2435: remaps a single-select dropdown's arbitrarily-named companion field", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          return id === 11875 ? { targetContentID: 1034 } : null;
        }),
      });
      const model = makeModel([{ name: "linkedDrawGameAsset", valueField: "linkedContentId" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = {
        // main field already correctly scalarized by the existing PROD-2341 single-item path
        linkedDrawGameAsset: "1034",
        // companion is plain text in the schema — previously invisible to the mapper entirely
        linkedContentId: "11875",
        gameCode: "euro-jackpot",
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.linkedContentId).toBe("1034");
      expect(result.validationErrors).toBe(0);
    });

    it("matches the companion field name case-insensitively (schema casing vs. payload casing)", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 1034 }),
      });
      const model = makeModel([{ name: "linkedDrawGameAsset", valueField: "LinkedContentValue" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = { linkedDrawGameAsset: "1034", linkedContentValue: "11875" };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.linkedContentValue).toBe("1034");
    });

    it("leaves an unresolved ID in place in the companion string and adds a warning", () => {
      const referenceMapper = makeReferenceMapper({ getContentItemMappingByContentID: jest.fn().mockReturnValue(null) });
      const model = makeModel([{ name: "featureListConfig", valueField: "featureListConfig_ValueField" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = {
        featureListConfig: { referencename: "features", sortids: "1,2", fulllist: false },
        featureListConfig_ValueField: "13113,13114",
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.featureListConfig_ValueField).toBe("13113,13114");
      expect(result.validationWarnings).toBeGreaterThan(0);
    });

    it("does not double-process a self-pointing setting (e.g. GameBanner's field naming itself)", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockReturnValue({ targetContentID: 999 }),
      });
      const model = makeModel([{ name: "drawGame", valueField: "drawGame" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = { drawGame: { contentid: 11868, fulllist: false } };
      const result = mapper.mapContentFields(fields, context);
      // handled once, by the ordinary single-item-selection path — scalarized, not left as an object
      expect(result.mappedFields.drawGame).toBe("999");
    });

    it("tolerates a sentinel setting that names no real field (e.g. PostsListing's 'CREATENEW')", () => {
      const referenceMapper = makeReferenceMapper();
      const model = makeModel([{ name: "posts", valueField: "CREATENEW" }]);
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = { posts: { referencename: "posts-list", fulllist: true } };
      expect(() => mapper.mapContentFields(fields, context)).not.toThrow();
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.posts).toEqual({ referencename: "posts-list", fulllist: true });
    });

    it("is a no-op when no model is supplied in context (back-compat)", () => {
      const context = { referenceMapper: makeReferenceMapper(), assetMapper: makeAssetMapper() };
      const fields = { list: { sortids: "5,6" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields).toEqual({ list: { sortids: "5,6" } });
    });

    it("is a no-op when the model has no field settings for LinkeContentDropdownValueField", () => {
      const model = makeModel([{ name: "list" }]);
      const context = { referenceMapper: makeReferenceMapper(), assetMapper: makeAssetMapper(), model };
      const fields = { list: { sortids: "5,6" } };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields).toEqual({ list: { sortids: "5,6" } });
    });

    // PROD-2442: a "grid" (full-list) Linked Content field's companion selection column is named by
    // SortIDFieldName instead of LinkeContentDropdownValueField — same per-field, no-fixed-convention
    // naming problem PROD-2431/2435 solved for dropdown/checkbox, just under a different setting.
    it("PROD-2442: remaps a grid field's SortIDFieldName companion alongside its own sortids", () => {
      const referenceMapper = makeReferenceMapper({
        getContentItemMappingByContentID: jest.fn().mockImplementation((id: number) => {
          const map: Record<number, number> = { 13084: 14084, 13085: 14085, 13086: 14086, 13087: 14087, 13088: 14088 };
          return map[id] ? { targetContentID: map[id] } : null;
        }),
      });
      const model = {
        fields: [{ name: "sharedGridSorted", settings: { SortIDFieldName: "sharedGridSorted_SortField" } }],
      };
      const context = { referenceMapper, assetMapper: makeAssetMapper(), model };
      const fields = {
        sharedGridSorted: {
          referencename: "linktesttargets",
          containerID: 1667,
          sortids: "13088,13087,13086,13085,13084",
          fulllist: true,
        },
        sharedGridSorted_SortField: "13088,13087,13086,13085,13084",
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.sharedGridSorted.sortids).toBe("14088,14087,14086,14085,14084");
      expect(result.mappedFields.sharedGridSorted_SortField).toBe("14088,14087,14086,14085,14084");
    });
  });

  describe("cdn URL string fields", () => {
    it("increments validationErrors for a cdn.aglty.io string field when no context is given (mapAssetUrl throws)", () => {
      // mapAssetUrl unconditionally accesses context.assetMapper, so passing no context throws,
      // which the outer catch in mapContentFields turns into an error increment.
      const fields = { heroUrl: "https://cdn.aglty.io/guid/assets/img.jpg" };
      const result = mapper.mapContentFields(fields);
      expect(result.validationErrors).toBeGreaterThan(0);
    });

    it("maps a top-level cdn.aglty.io string field using assetMapper container remapping", () => {
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest.fn().mockReturnValue({ sourceUrl: "mismatch", targetUrl: "x" }),
        remapUrlByContainer: jest.fn().mockReturnValue("https://cdn.aglty.io/tgt/assets/img.jpg"),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = { heroUrl: "https://cdn.aglty.io/src/assets/img.jpg" };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.heroUrl).toBe("https://cdn.aglty.io/tgt/assets/img.jpg");
    });

    it("detects a regional .aglty.io subdomain (cdn-usa2.aglty.io) as an asset URL", () => {
      // Regression check: the old `includes("cdn.aglty.io")` check missed cdn-usa2.aglty.io.
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest.fn().mockReturnValue({ sourceUrl: "different", targetUrl: "x" }),
        remapUrlByContainer: jest.fn().mockReturnValue("https://cdn-usa2.aglty.io/tgt/file.json"),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = { config: "https://cdn-usa2.aglty.io/src/mobile/config.json" };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.config).toBe("https://cdn-usa2.aglty.io/tgt/file.json");
    });

    it("detects a *.agilitycms.com subdomain as an asset URL", () => {
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest.fn().mockReturnValue({ sourceUrl: "different", targetUrl: "x" }),
        remapUrlByContainer: jest.fn().mockReturnValue("https://cdndev.agilitycms.com/tgt/file.jpg"),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = { hero: "https://cdndev.agilitycms.com/src/folder/photo.jpg" };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.hero).toBe("https://cdndev.agilitycms.com/tgt/file.jpg");
    });

    it("detects a custom CDN URL via assetMapper.isKnownAssetUrl()", () => {
      // Customer using a custom CDN host (cdn.ilotteryservices.com). The string
      // does NOT include .aglty.io/.agilitycms.com, so detection falls through
      // to the asset mapper, which recognizes it from its loaded container URLs.
      const assetMapper = makeAssetMapper({
        isKnownAssetUrl: jest.fn().mockReturnValue(true),
        getAssetMappingByMediaUrl: jest.fn().mockReturnValue({ sourceUrl: "different", targetUrl: "x" }),
        remapUrlByContainer: jest.fn().mockReturnValue("https://cdn.ilotteryservices.com/0e9b1234/mobile/file.json"),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = { config: "https://cdn.ilotteryservices.com/8f5ad099/mobile/file.json" };
      const result = mapper.mapContentFields(fields, context);
      expect(assetMapper.isKnownAssetUrl).toHaveBeenCalledWith(fields.config);
      expect(result.mappedFields.config).toBe("https://cdn.ilotteryservices.com/0e9b1234/mobile/file.json");
    });

    it("leaves an unrecognized string field unchanged", () => {
      const assetMapper = makeAssetMapper(); // isKnownAssetUrl returns false by default
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = { description: "Just a regular text value, not a URL" };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.description).toBe("Just a regular text value, not a URL");
      // Non-asset string should not trigger the asset-URL mapping path
      expect(assetMapper.getAssetMappingByMediaUrl).not.toHaveBeenCalled();
    });
  });

  describe("PROD-3497: asset URLs inside rich text / HTML", () => {
    const SRC = "https://cdn.example-custom.com/src-container";
    const TGT = "https://cdn-usa2.aglty.io/tgt-container";

    // Maps exactly the files listed; anything else on the source container is "known but unmapped".
    function contextFor(files: Record<string, string>) {
      const assetMapper = makeAssetMapper({
        isKnownAssetUrl: jest.fn((url: string) => url.startsWith(SRC) || url.startsWith(TGT)),
        findSourceFileMapping: jest.fn((url: string) =>
          files[url] ? { sourceUrl: url, targetUrl: files[url] } : null
        ),
        isSourceContainerUrl: jest.fn((url: string) => url.startsWith(SRC + "/")),
      });
      return { referenceMapper: makeReferenceMapper(), assetMapper };
    }

    it("rewrites a mapped <img src> inside a RichTextArea", () => {
      const context = contextFor({ [`${SRC}/banner.png`]: `${TGT}/banner.png` });
      const html = `<p style="text-align: center;"><img src="${SRC}/banner.png" width="432" alt="Banner"></p>`;
      const result = mapper.mapContentFields({ textblob: html }, context);
      expect(result.mappedFields.textblob).toBe(
        `<p style="text-align: center;"><img src="${TGT}/banner.png" width="432" alt="Banner"></p>`
      );
      expect(result.validationWarnings).toBe(0);
    });

    it("rewrites every mapped URL in the field, including nested object string fields", () => {
      const context = contextFor({
        [`${SRC}/account/empty-state.png`]: `${TGT}/account/empty-state.png`,
        [`${SRC}/b.png`]: `${TGT}/b.png`,
      });
      const fields = {
        rich: `<img src="${SRC}/account/empty-state.png"><br><img src='${SRC}/b.png'>`,
        nested: { inner: `<a href="${SRC}/b.png">b</a>` },
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.rich).toBe(`<img src="${TGT}/account/empty-state.png"><br><img src='${TGT}/b.png'>`);
      expect(result.mappedFields.nested.inner).toBe(`<a href="${TGT}/b.png">b</a>`);
    });

    it("keeps the query string and trailing sentence punctuation", () => {
      const context = contextFor({ [`${SRC}/a.png`]: `${TGT}/a.png` });
      const result = mapper.mapContentFields(
        { html: `<img src="${SRC}/a.png?w=400&amp;h=300">`, text: `See ${SRC}/a.png.` },
        context
      );
      expect(result.mappedFields.html).toBe(`<img src="${TGT}/a.png?w=400&amp;h=300">`);
      expect(result.mappedFields.text).toBe(`See ${TGT}/a.png.`);
    });

    it("rewrites srcset entries", () => {
      const context = contextFor({ [`${SRC}/a.png`]: `${TGT}/a.png`, [`${SRC}/a2x.png`]: `${TGT}/a2x.png` });
      const result = mapper.mapContentFields(
        { html: `<img srcset="${SRC}/a.png 1x, ${SRC}/a2x.png 2x">` },
        context
      );
      expect(result.mappedFields.html).toBe(`<img srcset="${TGT}/a.png 1x, ${TGT}/a2x.png 2x">`);
    });

    it("writes a raw space in the mapped target URL as %20", () => {
      const context = contextFor({ [`${SRC}/photo%201.jpg`]: `${TGT}/photo 1.jpg` });
      const result = mapper.mapContentFields(
        { html: `<img srcset="${SRC}/photo%201.jpg 2x">` },
        context
      );
      expect(result.mappedFields.html).toBe(`<img srcset="${TGT}/photo%201.jpg 2x">`);
    });

    it("keeps a protocol-relative URL protocol-relative", () => {
      const src = SRC.replace("https:", "");
      const context = contextFor({ [`${SRC}/a.png`]: `${TGT}/a.png` });
      const result = mapper.mapContentFields({ html: `<img src="${src}/a.png">` }, context);
      expect(result.mappedFields.html).toBe(`<img src="${TGT.replace("https:", "")}/a.png">`);
    });

    it("leaves an unmapped source file pointing at the source and warns (no container guess)", () => {
      const context = contextFor({});
      const html = `<img src="${SRC}/never-uploaded.png">`;
      const result = mapper.mapContentFields({ html }, context);
      expect(result.mappedFields.html).toBe(html);
      expect(result.validationWarnings).toBe(1);
    });

    it("reads a quoted src whole: unencoded space and parens in the file name", () => {
      const context = contextFor({
        [`${SRC}/photo 1.jpg`]: `${TGT}/photo 1.jpg`,
        [`${SRC}/Screenshot%20(3).png`]: `${TGT}/Screenshot%20(3).png`,
      });
      const result = mapper.mapContentFields(
        { html: `<img src="${SRC}/photo 1.jpg"><img src='${SRC}/Screenshot%20(3).png'>` },
        context
      );
      expect(result.mappedFields.html).toBe(`<img src="${TGT}/photo%201.jpg"><img src='${TGT}/Screenshot%20(3).png'>`);
      expect(result.validationWarnings).toBe(0);
    });

    it("trims a glued HTML entity and an unbalanced closing paren off a bare URL", () => {
      const context = contextFor({ [`${SRC}/a.png`]: `${TGT}/a.png`, [`${SRC}/b_(1).png`]: `${TGT}/b_(1).png` });
      const result = mapper.mapContentFields(
        { text: `see ${SRC}/a.png&nbsp;now (or ${SRC}/a.png). Also ${SRC}/b_(1).png` },
        context
      );
      expect(result.mappedFields.text).toBe(`see ${TGT}/a.png&nbsp;now (or ${TGT}/a.png). Also ${TGT}/b_(1).png`);
    });

    it("counts an unmapped quoted URL once, not once per pass", () => {
      const context = contextFor({});
      const result = mapper.mapContentFields({ html: `<img src="${SRC}/missing.png">` }, context);
      expect(result.validationWarnings).toBe(1);
    });

    it("maps a single URL value that has surrounding whitespace, keeping the whitespace", () => {
      const context = contextFor({});
      context.assetMapper.getAssetMappingByMediaUrl.mockReturnValue({ sourceUrl: `${SRC}/a.png`, targetUrl: `${TGT}/a.png` });
      const result = mapper.mapContentFields({ heroUrl: ` ${SRC}/a.png\n` }, context);
      expect(result.mappedFields.heroUrl).toBe(` ${TGT}/a.png\n`);
    });

    it("leaves non-asset links alone without warnings", () => {
      const context = contextFor({});
      const html = `<a href="https://www.example.com/promotions">Promotions</a>`;
      const result = mapper.mapContentFields({ html }, context);
      expect(result.mappedFields.html).toBe(html);
      expect(result.validationWarnings).toBe(0);
    });

    it("never rewrites a non-asset host, even if its path matches a mapped file", () => {
      const context = contextFor({});
      context.assetMapper.findSourceFileMapping.mockReturnValue({ sourceUrl: `${SRC}/a.png`, targetUrl: `${TGT}/a.png` });
      const html = `<a href="https://www.example.com/src-container/a.png">x</a>`;
      const result = mapper.mapContentFields({ html }, context);
      expect(result.mappedFields.html).toBe(html);
    });

    it("still sends a single URL value through the existing whole-URL path", () => {
      const context = contextFor({});
      context.assetMapper.getAssetMappingByMediaUrl.mockReturnValue({ sourceUrl: `${SRC}/a.png`, targetUrl: `${TGT}/a.png` });
      const result = mapper.mapContentFields({ heroUrl: `${SRC}/a.png` }, context);
      expect(result.mappedFields.heroUrl).toBe(`${TGT}/a.png`);
      expect(context.assetMapper.findSourceFileMapping).not.toHaveBeenCalled();
    });
  });

  describe("URL link object fields (href/target/text)", () => {
    it("remaps the href of an Agility URL field that points at a source asset URL", () => {
      // Agility's "URL" field type produces an object of shape { href, target, text }.
      // It does NOT have a `.url` key, so it is not caught by isAssetAttachmentField.
      // The href value pointing at a source CDN should be remapped to the target CDN.
      const assetMapper = makeAssetMapper({
        getAssetMappingByMediaUrl: jest
          .fn()
          .mockReturnValue({
            sourceUrl: "https://cdn-eu.aglty.io/jules-eu-a/pikachu.png",
            targetUrl: "https://cdn-aus.aglty.io/jules-aus-a/pikachu.png",
          }),
      });
      const context = { referenceMapper: makeReferenceMapper(), assetMapper };
      const fields = {
        url: {
          href: "https://cdn-eu.aglty.io/jules-eu-a/pikachu.png",
          target: "",
          text: "",
        },
      };
      const result = mapper.mapContentFields(fields, context);
      expect(result.mappedFields.url.href).toBe("https://cdn-aus.aglty.io/jules-aus-a/pikachu.png");
      expect(result.mappedFields.url.target).toBe("");
      expect(result.mappedFields.url.text).toBe("");
    });
  });

  describe("nested object fields", () => {
    it("recursively processes nested plain objects", () => {
      const fields = {
        section: {
          title: "Section Title",
          count: 3,
        },
      };
      const result = mapper.mapContentFields(fields);
      expect(result.mappedFields.section.title).toBe("Section Title");
      expect(result.mappedFields.section.count).toBe(3);
      expect(result.validationErrors).toBe(0);
    });

    it("recursively processes nested arrays of primitives", () => {
      const fields = { tags: ["a", "b", "c"] };
      const result = mapper.mapContentFields(fields);
      expect(result.mappedFields.tags).toEqual(["a", "b", "c"]);
    });
  });

  describe("error handling", () => {
    it("increments validationErrors and keeps original value when a field mapping throws", () => {
      const badMapper = makeMapper();
      // Make the internal mapSingleField throw by feeding a context whose assetMapper throws
      const context = {
        referenceMapper: makeReferenceMapper(),
        assetMapper: {
          getAssetMappingByMediaUrl: jest.fn().mockImplementation(() => {
            throw new Error("boom");
          }),
          remapUrlByContainer: jest.fn(),
        } as any,
      };
      const fields = { heroUrl: "https://cdn.aglty.io/guid/assets/img.jpg" };
      const result = badMapper.mapContentFields(fields, context);
      expect(result.validationErrors).toBeGreaterThan(0);
      expect(result.mappedFields.heroUrl).toBe(fields.heroUrl);
    });
  });
});
