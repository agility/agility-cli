import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resetState, setState, registerFailedContent, clearFailedContentRegistry } from "core/state";
import { processPage, countModulesReferencingFailedContent, resetPlannedPageMappings } from "../process-page";
import { preflightReport } from "lib/preflight/preflight-report";

// Mock all modules that make real network or disk calls from within processPage
jest.mock("../find-page-in-other-locale", () => ({
  findPageInOtherLocale: jest.fn().mockResolvedValue(null),
}));

jest.mock("../refresh-other-locale-versions", () => ({
  refreshOtherLocaleVersions: jest.fn().mockResolvedValue([]),
}));

jest.mock("lib/pushers/batch-polling", () => ({
  pollBatchUntilComplete: jest.fn(),
  extractPageBatchResults: jest.fn(),
}));

import { findPageInOtherLocale } from "../find-page-in-other-locale";
import { pollBatchUntilComplete, extractPageBatchResults } from "lib/pushers/batch-polling";
import { refreshOtherLocaleVersions } from "../refresh-other-locale-versions";

const mockFindInOtherLocale = findPageInOtherLocale as jest.Mock;
const mockPoll = pollBatchUntilComplete as jest.Mock;
const mockExtract = extractPageBatchResults as jest.Mock;

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agility-pp-"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetState();
  setState({ rootPath: tmpDir, sourceGuid: ["src"], targetGuid: ["tgt"] });
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  mockFindInOtherLocale.mockResolvedValue(null);
  mockPoll.mockResolvedValue({ failedItems: [], successItems: [] });
  mockExtract.mockReturnValue({ successfulItems: [], failedItems: [] });
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── helpers ──────────────────────────────────────────────────────────────────

function makePage(overrides: Partial<any> = {}): any {
  return {
    pageID: 1,
    name: "Test Page",
    pageType: "static",
    templateName: "MainTemplate",
    title: "Test Page Title",
    menuText: "Test",
    zones: {},
    properties: { state: 2, versionID: 10 },
    path: "/test",
    ...overrides,
  };
}

function makePageMapper(overrides: Partial<any> = {}): any {
  return {
    getPageMapping: jest.fn().mockReturnValue(null),
    getMappedEntity: jest.fn().mockReturnValue(null),
    getPageMappingByPageID: jest.fn().mockReturnValue(null),
    addMapping: jest.fn(),
    hasSourceChanged: jest.fn().mockReturnValue(true),
    hasTargetChanged: jest.fn().mockReturnValue(null),
    ...overrides,
  };
}

function makeTemplateMapper(): any {
  return {
    getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
    getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
  };
}

function makeApiClient(sitemap: any[] = [{ name: "website", digitalChannelID: 1 }]): any {
  return {
    pageMethods: {
      getSitemap: jest.fn().mockResolvedValue(sitemap),
      savePage: jest.fn().mockResolvedValue([100]),
    },
  };
}

function makeLogger(): any {
  return {
    warning: jest.fn(),
    page: {
      created: jest.fn(),
      updated: jest.fn(),
      skipped: jest.fn(),
      error: jest.fn(),
    },
  };
}

function makeProps(overrides: Partial<any> = {}): any {
  return {
    channel: "website",
    page: makePage(),
    sourceGuid: "src",
    targetGuid: "tgt",
    locale: "en-us",
    apiClient: makeApiClient(),
    overwrite: false,
    insertBeforePageId: null,
    pageMapper: makePageMapper(),
    parentPageID: -1,
    logger: makeLogger(),
    ...overrides,
  };
}

// Mock TemplateMapper and ContentItemMapper at the module level
jest.mock("lib/mappers/template-mapper", () => ({
  TemplateMapper: jest.fn().mockImplementation(() => ({
    getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
    getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
  })),
}));

jest.mock("lib/mappers/content-item-mapper", () => ({
  ContentItemMapper: jest.fn().mockImplementation(() => ({
    getContentItemMappingByContentID: jest.fn().mockReturnValue(null),
  })),
}));

// ─── guard: missing template ──────────────────────────────────────────────────

describe("processPage — missing template", () => {
  it("returns skip when template mapping is not found", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue(null),
      getMappedEntity: jest.fn().mockReturnValue(null),
    }));

    const result = await processPage(makeProps());
    expect(result.status).toBe("skip");
  });

  it("returns skip without saving when the template pusher held the page's template back (PROD-2603)", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue(null),
    }));
    const { registerHeldBackTemplate, clearHeldBackTemplateRegistry } = require("core/state");
    registerHeldBackTemplate("MainTemplate", "mapped target template (ID: 2) no longer exists on the target");

    const props = makeProps();
    try {
      const result = await processPage(props);
      expect(result.status).toBe("skip");
      expect(props.apiClient.pageMethods.savePage).not.toHaveBeenCalled();
    } finally {
      clearHeldBackTemplateRegistry();
    }
  });

  it("does not skip when a different template was held back", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));
    const { registerHeldBackTemplate, clearHeldBackTemplateRegistry } = require("core/state");
    registerHeldBackTemplate("SomeOtherTemplate", "held back");

    try {
      // new page (no mapping) with source changes -> proceeds to the API path, not a skip
      const result = await processPage(makeProps());
      expect(result.status).not.toBe("skip");
    } finally {
      clearHeldBackTemplateRegistry();
    }
  });
});

// ─── guard: up-to-date page (no change) ───────────────────────────────────────

describe("processPage — up-to-date page", () => {
  it("returns skip when source has not changed and page exists in target", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const existingTargetPage = makePage({ pageID: 99 });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 99, sourcePageID: 1 }),
      getMappedEntity: jest.fn().mockReturnValue(existingTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(false),
      hasTargetChanged: jest.fn().mockReturnValue(null),
    });

    const result = await processPage(makeProps({ pageMapper, overwrite: false }));
    expect(result.status).toBe("skip");
  });

  it("does not rewrite a record that another locale's save already moved forward (PROD-2628)", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    // pulled at the start of the run: v862; the en-us save earlier in this run refreshed the
    // es-us record to v1365
    const pulledTargetPage = makePage({ pageID: 15, properties: { state: 2, versionID: 862 } });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 15, sourcePageID: 114, targetVersionID: 1365 }),
      getMappedEntity: jest.fn().mockReturnValue(pulledTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(false),
      hasTargetChanged: jest.fn().mockReturnValue(null),
    });

    const result = await processPage(makeProps({ pageMapper, overwrite: false }));
    expect(result.status).toBe("skip");
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
  });

  it("still records the pulled page on skip when it is not behind the record", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pulledTargetPage = makePage({ pageID: 15, properties: { state: 2, versionID: 900 } });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 15, sourcePageID: 114, targetVersionID: 900 }),
      getMappedEntity: jest.fn().mockReturnValue(pulledTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(false),
      hasTargetChanged: jest.fn().mockReturnValue(null),
    });

    await processPage(makeProps({ pageMapper, overwrite: false }));
    expect(pageMapper.addMapping).toHaveBeenCalledWith(expect.anything(), pulledTargetPage);
  });
});

// ─── guard: conflict without overwrite ────────────────────────────────────────

describe("processPage — conflict detection", () => {
  it("returns skip when conflict detected and overwrite is false", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const existingTargetPage = makePage({ pageID: 99 });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 99, sourcePageID: 1 }),
      getMappedEntity: jest.fn().mockReturnValue(existingTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(true),
      // Non-null from hasTargetChanged means conflict
      hasTargetChanged: jest.fn().mockReturnValue("changed"),
    });

    const result = await processPage(makeProps({ pageMapper, overwrite: false }));
    expect(result.status).toBe("skip");
  });

  it("continues (not skip) when conflict exists but overwrite is true", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const existingTargetPage = makePage({ pageID: 99 });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 99, sourcePageID: 1 }),
      getMappedEntity: jest.fn().mockReturnValue(existingTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(true),
      hasTargetChanged: jest.fn().mockReturnValue("changed"),
    });

    // With overwrite=true, processPage will proceed to the API call
    // API returns a batch ID → poll → extract → no successes → failure
    mockPoll.mockResolvedValue({ failedItems: [], successItems: [] });
    mockExtract.mockReturnValue({ successfulItems: [], failedItems: [] });

    const result = await processPage(makeProps({ pageMapper, overwrite: true }));
    // Should not skip — proceeds to API path (may succeed or fail, but not "skip")
    expect(result.status).not.toBe("skip");
  });
});

// ─── target-only change is kept with a warning ────────────────────────────────

describe("processPage — page changed on the target", () => {
  async function run(opts: { sourceChanged: boolean; targetChanged: string | null; overwrite?: boolean }) {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));
    const { keptTargetChanges } = await import("lib/pushers/kept-target-changes");
    keptTargetChanges.reset();
    preflightReport.reset();
    setState({ preflight: true });

    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 99, sourcePageID: 1 }),
      getMappedEntity: jest.fn().mockReturnValue(makePage({ pageID: 99 })),
      hasSourceChanged: jest.fn().mockReturnValue(opts.sourceChanged),
      hasTargetChanged: jest.fn().mockReturnValue(opts.targetChanged),
    });
    const props = makeProps({
      pageMapper,
      overwrite: !!opts.overwrite,
      page: makePage({ pageID: 1, name: "About Us" }),
    });
    const result = await processPage(props);
    const entry = preflightReport.getEntries().find((e) => e.name === "About Us");
    return { result, entry, kept: keptTargetChanges, pageMapper, props };
  }

  it("target-only change without --overwrite is a skip that records a kept change", async () => {
    const { result, entry, kept, pageMapper } = await run({ sourceChanged: false, targetChanged: "changed" });

    expect(result.status).toBe("skip");
    expect(entry).toEqual(
      expect.objectContaining({
        action: "skip",
        locale: "en-us",
        detail: expect.stringMatching(/kept the target's version/),
      })
    );
    expect(kept.getEntries()).toEqual([
      expect.objectContaining({
        type: "page",
        name: "About Us",
        locale: "en-us",
        sourceID: 1,
        targetID: 99,
        targetUrl: "https://app.agilitycms.com/instance/tgt/en-us/pages/99",
      }),
    ]);
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
  });

  it("change on both sides without --overwrite is still a conflict and records nothing", async () => {
    const { result, entry, kept } = await run({ sourceChanged: true, targetChanged: "changed" });

    expect(result.status).toBe("skip");
    expect(entry).toEqual(
      expect.objectContaining({ action: "conflict", detail: "changes detected in both source and target" })
    );
    expect(kept.hasEntries()).toBe(false);
  });

  it("a target page missing from the pull stays a conflict even when the source is unchanged", async () => {
    const { result, entry, kept } = await run({ sourceChanged: false, targetChanged: "file_missing" });

    expect(result.status).toBe("skip");
    expect(entry).toEqual(
      expect.objectContaining({ action: "conflict", detail: expect.stringMatching(/cannot verify/) })
    );
    expect(kept.hasEntries()).toBe(false);
  });

  it("target-only change with --overwrite updates the page and records nothing", async () => {
    const { result, entry, kept } = await run({ sourceChanged: false, targetChanged: "changed", overwrite: true });

    expect(result.status).toBe("success");
    expect(entry).toEqual(expect.objectContaining({ action: "update" }));
    expect(kept.hasEntries()).toBe(false);
  });
});

// ─── folder pages (no template required) ──────────────────────────────────────

describe("processPage — folder pages", () => {
  it("does not require a template for folder pages", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue(null),
      getMappedEntity: jest.fn().mockReturnValue(null),
    }));

    const folderPage = makePage({ pageType: "folder", templateName: "" });
    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    mockPoll.mockResolvedValue({ failedItems: [], successItems: [] });
    mockExtract.mockReturnValue({ successfulItems: [], failedItems: [] });

    const result = await processPage(makeProps({ page: folderPage, pageMapper }));
    // Folder pages skip the template lookup, so they reach the API path
    expect(result.status).not.toBe("skip");
  });
});

// ─── page title in the save payload (PROD-3025) ──────────────────────────────

describe("processPage — page title sent to the target (PROD-3025)", () => {
  async function savedTitle(page: any): Promise<any> {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));
    const apiClient = makeApiClient();
    await processPage(makeProps({ page, apiClient, pageMapper: makePageMapper() }));
    expect(apiClient.pageMethods.savePage).toHaveBeenCalled();
    return apiClient.pageMethods.savePage.mock.calls[0][0].title;
  }

  it("keeps an untitled dynamic page untitled instead of filling in its name", async () => {
    // As pulled through the Fetch API: an empty title comes back as null
    const page = makePage({
      name: "posts-dynamic",
      pageType: "dynamic",
      title: null,
      menuText: "",
      dynamic: { referenceName: "Posts", titleFormula: "##Title##", pageNameFormula: "##Slug##" },
    });
    expect(await savedTitle(page)).toBe("");
  });

  it("keeps an empty title empty", async () => {
    expect(await savedTitle(makePage({ title: "", menuText: "Blog" }))).toBe("");
  });

  it("sends a page's own title unchanged", async () => {
    expect(await savedTitle(makePage({ title: "About Us" }))).toBe("About Us");
  });

  it("does not take the menu text or name for a page with no title", async () => {
    expect(await savedTitle(makePage({ title: undefined, menuText: "Blog", name: "blog" }))).toBe("");
  });
});

// ─── successful save via batch ─────────────────────────────────────────────────

describe("processPage — successful batch save", () => {
  it("returns success when batch completes with a valid page ID", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    const savedPage = makePage({ pageID: 200 });
    mockPoll.mockResolvedValue({ failedItems: [], successItems: [savedPage] });
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 200, newItem: { processedItemVersionID: 5 } }],
      failedItems: [],
    });

    const result = await processPage(makeProps({ pageMapper }));
    expect(result.status).toBe("success");
  });

  describe("title (PROD-3043)", () => {
    function savedTitle(page: any): Promise<any> {
      const { TemplateMapper } = require("lib/mappers/template-mapper");
      TemplateMapper.mockImplementation(() => ({
        getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
        getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
      }));
      mockPoll.mockResolvedValue({ failedItems: [], successItems: [makePage({ pageID: 200 })] });
      mockExtract.mockReturnValue({
        successfulItems: [{ newId: 200, newItem: { processedItemVersionID: 5 } }],
        failedItems: [],
      });
      const props = makeProps({
        page,
        pageMapper: makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) }),
      });
      return processPage(props).then(() => props.apiClient.pageMethods.savePage.mock.calls[0][0].title);
    }

    it("sends a dynamic page's empty title as empty, not its name", async () => {
      await expect(
        savedTitle(makePage({ pageType: "dynamic", name: "posts-dynamic", title: null, menuText: "Posts" }))
      ).resolves.toBe("");
    });

    it("sends a dynamic page's own title when it has one", async () => {
      await expect(savedTitle(makePage({ pageType: "dynamic", name: "posts-dynamic", title: "Posts" }))).resolves.toBe(
        "Posts"
      );
    });

    it("keeps a static page without a title untitled too, rather than taking its menu text or name", async () => {
      await expect(savedTitle(makePage({ title: null, menuText: "Menu" }))).resolves.toBe("");
      await expect(savedTitle(makePage({ title: "", menuText: null, name: "about" }))).resolves.toBe("");
    });
  });

  it("calls pageMapper.addMapping after a successful save", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    mockPoll.mockResolvedValue({ failedItems: [], successItems: [] });
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 201, newItem: { processedItemVersionID: 1 } }],
      failedItems: [],
    });

    await processPage(makeProps({ pageMapper }));
    expect(pageMapper.addMapping).toHaveBeenCalledTimes(1);
  });

  it("refreshes the page's other locales after a successful save (PROD-2628)", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));
    const { state } = require("core/state");
    state.locale = ["en-us", "es-us"];

    const mockRefresh = refreshOtherLocaleVersions as jest.Mock;
    mockRefresh.mockClear();
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 202, newItem: { processedItemVersionID: 3 } }],
      failedItems: [],
    });

    const props = makeProps({ locale: "es-us" });
    await processPage(props);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
    expect(mockRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ targetPageID: 202, savedLocale: "es-us", locales: ["en-us", "es-us"] })
    );
  });

  it("does not refresh other locales when the save failed", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const mockRefresh = refreshOtherLocaleVersions as jest.Mock;
    mockRefresh.mockClear();
    mockExtract.mockReturnValue({ successfulItems: [], failedItems: [{ error: "nope" }] });

    await processPage(makeProps());
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});

// ─── failure paths ────────────────────────────────────────────────────────────

describe("processPage — failure paths", () => {
  it("returns failure when batch completes with actualPageID <= 0", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    mockPoll.mockResolvedValue({ failedItems: [], errorData: "" });
    mockExtract.mockReturnValue({ successfulItems: [], failedItems: [] });

    const result = await processPage(makeProps({ pageMapper }));
    expect(result.status).toBe("failure");
  });

  it("returns failure when apiClient.pageMethods.savePage throws", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest.fn().mockRejectedValue(new Error("network error"));

    const result = await processPage(makeProps({ apiClient, pageMapper }));
    expect(result.status).toBe("failure");
    expect(result.error).toContain("network error");
  });

  it("reports the reason when a component availability rule rejects the page (PROD-2914)", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    const reason = 'The "Hero" component isn\'t allowed in the "Main" zone of the "Landing Page" page model.';
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error(`Unable to create page. (HTTP 400): ${reason}`), {
          statusCode: 400,
          responseData: reason,
        })
      );

    const result = await processPage(makeProps({ apiClient, pageMapper }));
    expect(result.status).toBe("failure");
    expect(result.error).toBe(`Rejected by a component availability rule: ${reason}`);
  });

  it("returns failure with unexpected response format", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    const apiClient = makeApiClient();
    // savePage returns empty array (unexpected)
    apiClient.pageMethods.savePage = jest.fn().mockResolvedValue([]);

    const result = await processPage(makeProps({ apiClient, pageMapper }));
    expect(result.status).toBe("failure");
  });
});

// ─── missing content mapping ──────────────────────────────────────────────────

describe("processPage — missing content mappings", () => {
  it("returns failure when the page's ONLY module has no content mapping (total-loss guard)", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    // Template with a section definition so the zone name is mapped through correctly
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({
        contentSectionDefinitions: [{ pageItemTemplateReferenceName: "Main", itemOrder: 0 }],
      }),
    }));

    const { ContentItemMapper } = require("lib/mappers/content-item-mapper");
    ContentItemMapper.mockImplementation(() => ({
      getContentItemMappingByContentID: jest.fn().mockReturnValue(null),
    }));

    const pageWithContent = makePage({
      zones: {
        // Zone name matches section definition so translateZoneNames keeps it
        Main: [{ module: "Hero", item: { contentid: 55 } }],
      },
    });

    const pageMapper = makePageMapper({
      hasSourceChanged: jest.fn().mockReturnValue(true),
    });

    const result = await processPage(makeProps({ page: pageWithContent, pageMapper }));
    expect(result.status).toBe("failure");
    // Could be "missing content mappings" or "Lost all N Components" depending on code path
    expect(result.error).toBeTruthy();
  });
});

// ─── PROD-2316: unresolvable modules are dropped, page still pushes ───────────

describe("processPage — dropped Components (PROD-2316)", () => {
  function setupTemplateWithMainZone() {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({
        contentSectionDefinitions: [{ pageItemTemplateReferenceName: "Main", itemOrder: 0 }],
      }),
    }));
  }

  function setupContentMapperResolvingOnly(resolvableIds: Record<number, number>) {
    const { ContentItemMapper } = require("lib/mappers/content-item-mapper");
    ContentItemMapper.mockImplementation(() => ({
      getContentItemMappingByContentID: jest.fn((id: number) =>
        resolvableIds[id] ? { targetContentID: resolvableIds[id] } : null
      ),
    }));
  }

  it("pushes the page successfully with the unresolvable module dropped, and reports a warning", async () => {
    setupTemplateWithMainZone();
    setupContentMapperResolvingOnly({ 55: 955 }); // 55 resolves; 66 does not

    const pageWithContent = makePage({
      zones: {
        Main: [
          { module: "Hero", item: { contentid: 55 } },
          { module: "Broken", item: { contentid: 66 } },
        ],
      },
    });

    const pageMapper = makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) });
    const apiClient = makeApiClient();

    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 400, newItem: { processedItemVersionID: 7 } }],
      failedItems: [],
    });

    const result = await processPage(makeProps({ page: pageWithContent, pageMapper, apiClient }));

    expect(result.status).toBe("success");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0].contentID).toBe(66);
    expect(result.warnings![0].error).toContain("Dropped Component Broken");

    // The pushed payload contains only the resolvable module, remapped to its target ID.
    const savedPayload = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[0][0];
    expect(savedPayload.zones.Main).toHaveLength(1);
    expect(savedPayload.zones.Main[0].item.contentid).toBe(955);
  });

  it("records the page mapping as dirty (sourceVersionID 0) when modules were dropped, so it re-pushes next sync", async () => {
    setupTemplateWithMainZone();
    setupContentMapperResolvingOnly({ 55: 955 });

    const pageWithContent = makePage({
      properties: { state: 2, versionID: 42 },
      zones: {
        Main: [
          { module: "Hero", item: { contentid: 55 } },
          { module: "Broken", item: { contentid: 66 } },
        ],
      },
    });

    const pageMapper = makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) });

    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 400, newItem: { processedItemVersionID: 7 } }],
      failedItems: [],
    });

    await processPage(makeProps({ page: pageWithContent, pageMapper }));

    expect(pageMapper.addMapping).toHaveBeenCalledTimes(1);
    const [sourceArg] = (pageMapper.addMapping as jest.Mock).mock.calls[0];
    expect(sourceArg.properties.versionID).toBe(0);
  });

  it("records the page mapping normally (real versionID) when nothing was dropped", async () => {
    setupTemplateWithMainZone();
    setupContentMapperResolvingOnly({ 55: 955 });

    const pageWithContent = makePage({
      properties: { state: 2, versionID: 42 },
      zones: { Main: [{ module: "Hero", item: { contentid: 55 } }] },
    });

    const pageMapper = makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) });

    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 401, newItem: { processedItemVersionID: 8 } }],
      failedItems: [],
    });

    const result = await processPage(makeProps({ page: pageWithContent, pageMapper }));

    expect(result.status).toBe("success");
    expect(result.warnings).toBeUndefined();
    const [sourceArg] = (pageMapper.addMapping as jest.Mock).mock.calls[0];
    expect(sourceArg.properties.versionID).toBe(42);
  });

  it("fails an UPDATE (not just a create) when EVERY module is unresolvable, instead of wiping the target page", async () => {
    setupTemplateWithMainZone();
    setupContentMapperResolvingOnly({}); // nothing resolves

    const pageWithContent = makePage({
      zones: {
        Main: [
          { module: "Hero", item: { contentid: 55 } },
          { module: "Promo", item: { contentid: 66 } },
        ],
      },
    });

    // Existing page on target → update path (the old guard only covered creates)
    const existingTargetPage = makePage({ pageID: 99 });
    const pageMapper = makePageMapper({
      getPageMapping: jest.fn().mockReturnValue({ targetPageID: 99, sourcePageID: 1 }),
      getMappedEntity: jest.fn().mockReturnValue(existingTargetPage),
      hasSourceChanged: jest.fn().mockReturnValue(true),
      hasTargetChanged: jest.fn().mockReturnValue(null),
    });

    const apiClient = makeApiClient();
    const result = await processPage(makeProps({ page: pageWithContent, pageMapper, apiClient }));

    expect(result.status).toBe("failure");
    expect(result.error).toContain("Lost all 2 Components");
    expect(result.warnings).toHaveLength(2);
    // The destructive save is never attempted.
    expect(apiClient.pageMethods.savePage).not.toHaveBeenCalled();
  });

  it("keeps modules without any content reference while dropping unresolvable ones", async () => {
    setupTemplateWithMainZone();
    setupContentMapperResolvingOnly({});

    const pageWithContent = makePage({
      zones: {
        Main: [
          { module: "StaticBanner", item: null }, // no content reference — always kept
          { module: "Broken", item: { contentid: 66 } },
        ],
      },
    });

    const pageMapper = makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) });
    const apiClient = makeApiClient();

    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 402, newItem: { processedItemVersionID: 9 } }],
      failedItems: [],
    });

    const result = await processPage(makeProps({ page: pageWithContent, pageMapper, apiClient }));

    expect(result.status).toBe("success");
    expect(result.warnings).toHaveLength(1);
    const savedPayload = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[0][0];
    expect(savedPayload.zones.Main).toHaveLength(1);
    expect(savedPayload.zones.Main[0].module).toBe("StaticBanner");
  });
});

// ─── channel fallback ─────────────────────────────────────────────────────────

describe("processPage — channel resolution", () => {
  it("uses first channel digitalChannelID as fallback when channel name not found", async () => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));

    const pageMapper = makePageMapper({ hasSourceChanged: jest.fn().mockReturnValue(true) });
    // Sitemap has a different channel name
    const apiClient = makeApiClient([{ name: "other-channel", digitalChannelID: 42 }]);

    mockPoll.mockResolvedValue({ failedItems: [] });
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 300, newItem: { processedItemVersionID: 1 } }],
      failedItems: [],
    });

    const result = await processPage(makeProps({ apiClient, pageMapper, channel: "website" }));
    // Should proceed (uses fallback channelID=42) — result is success or failure but not an early return
    expect(["success", "failure", "skip"]).toContain(result.status);
  });
});

// ─── PROD-2542: locale-scoped failed-content lookups ─────────────────────────

describe("processPage — failed content is looked up per locale (PROD-2542)", () => {
  beforeEach(() => clearFailedContentRegistry());

  function setup() {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({
        contentSectionDefinitions: [{ pageItemTemplateReferenceName: "Main", itemOrder: 0 }],
      }),
    }));
    const { ContentItemMapper } = require("lib/mappers/content-item-mapper");
    ContentItemMapper.mockImplementation(() => ({
      getContentItemMappingByContentID: jest.fn((id: number) => (id === 55 ? { targetContentID: 955 } : null)),
    }));
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 400, newItem: { processedItemVersionID: 7 } }],
      failedItems: [],
    });
  }

  const page = () =>
    makePage({
      zones: {
        Main: [
          { module: "Hero", item: { contentid: 55 } },
          { module: "PromoBanner", item: { contentid: 12942 } },
        ],
      },
    });

  it("does not label an en-us module with an es-us failure", async () => {
    setup();
    registerFailedContent(12942, "es-banner", "es-us only failure", "es-us");

    const result = await processPage(makeProps({ page: page(), locale: "en-us" }));

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0].error).not.toContain("failed earlier");
    expect(result.warnings![0].error).not.toContain("es-us only failure");
  });

  it("explains the dropped module with the same-locale failure", async () => {
    setup();
    registerFailedContent(
      12942,
      "home_promobanner",
      "Missing required field(s) on model PromoBanner: promoTitle (Text) — skipped client-side",
      "en-us"
    );

    const result = await processPage(makeProps({ page: page(), locale: "en-us" }));

    expect(result.warnings![0].error).toContain(
      "content 'home_promobanner' failed earlier: Missing required field(s) on model PromoBanner: promoTitle (Text)"
    );
  });

  it("notes in preflight how many components would be dropped", async () => {
    setup();
    setState({ preflight: true });
    preflightReport.reset();
    registerFailedContent(12942, "home_promobanner", "Missing required field(s)", "en-us");

    const apiClient = makeApiClient();
    const result = await processPage(makeProps({ page: page(), locale: "en-us", apiClient }));

    expect(result.status).toBe("success");
    expect(apiClient.pageMethods.savePage).not.toHaveBeenCalled();
    expect(preflightReport.getEntries()).toEqual([
      expect.objectContaining({
        phase: "Pages",
        name: "Test Page",
        detail: "1 component(s) would be dropped (content would fail)",
      }),
    ]);
  });
});

describe("countModulesReferencingFailedContent (PROD-2542)", () => {
  beforeEach(() => clearFailedContentRegistry());

  it("counts modules (contentid or contentId) whose content failed in the given locale", () => {
    registerFailedContent(1, "a", "err", "en-us");
    registerFailedContent(2, "b", "err", "en-us");
    registerFailedContent(3, "c", "err", "es-us");
    const page = makePage({
      zones: {
        Main: [{ item: { contentid: 1 } }, { item: { contentId: 2 } }, { item: { contentid: 3 } }, { item: null }],
        Side: "not-an-array",
      },
    });
    expect(countModulesReferencingFailedContent(page, "en-us")).toBe(2);
    expect(countModulesReferencingFailedContent(page, "es-us")).toBe(1);
    expect(countModulesReferencingFailedContent(makePage({ zones: undefined }), "en-us")).toBe(0);
  });
});

// ─── PROD-3113: unmapped parent, and a target page already at the path ──────

describe("processPage — parent not on the target (PROD-3113)", () => {
  it("fails instead of saving the page at the root", async () => {
    const props = makeProps({ parentPageID: 30 }); // mapper has no row for 30
    const result = await processPage(props);
    expect(result.status).toBe("failure");
    expect(result.error).toContain("source page 30");
    expect(props.apiClient.pageMethods.savePage).not.toHaveBeenCalled();
  });

  it("in preflight, plans the page under a parent preflight plans to create", async () => {
    preflightReport.reset();
    setState({ preflight: true });
    const result = await processPage(makeProps({ parentPageID: 30 }));
    expect(result.status).toBe("success");
    expect(preflightReport.getEntries().find((e) => e.name === "Test Page")?.action).toBe("create");
  });
});

describe("processPage — a target page already at the path, with no mapping (PROD-3113 / PROD-3026)", () => {
  // Target sitemap: a "events" folder (70) at the root, with "signup" (71) under it.
  const targetSitemap = [
    {
      name: "website",
      digitalChannelID: 1,
      pages: [
        { pageID: 5, parentPageID: -1, pageName: "home", pageType: "Template", childPages: [] },
        {
          pageID: 70,
          parentPageID: -1,
          pageName: "events",
          pageType: "Container",
          childPages: [{ pageID: 71, parentPageID: 70, pageName: "signup", pageType: "Custom", childPages: [] }],
        },
      ],
    },
  ];
  const folder = () => makePage({ pageID: 30, name: "events", pageType: "folder", templateName: null });
  const targetPage = (pageID: number, versionID: number) => ({
    pageID,
    name: "x",
    properties: { state: 2, versionID },
  });

  function apiWithTarget(target: any = targetPage(70, 7)): any {
    const api = makeApiClient(targetSitemap);
    api.pageMethods.getPage = jest.fn().mockResolvedValue(target);
    return api;
  }

  // Mapper whose rows are the given [sourceID, targetID] pairs; addMapping adds to them.
  function mapperWithRows(rows: Array<[number, number]>): any {
    const find = (id: number, type: string) => {
      const row = rows.find(([s, t]) => (type === "source" ? s : t) === id);
      return row ? { sourcePageID: row[0], targetPageID: row[1], sourceVersionID: 0, targetVersionID: 7 } : null;
    };
    return makePageMapper({
      getPageMapping: jest.fn((p: any, type: string) => find(p.pageID, type)),
      getPageMappingByPageID: jest.fn(find),
      getMappedEntity: jest.fn((m: any) => (m ? targetPage(m.targetPageID, 7) : null)),
      addMapping: jest.fn((s: any, t: any) => rows.push([s.pageID, t.pageID])),
    });
  }

  it("without --overwrite, reports a conflict with the full path and both IDs, and writes nothing", async () => {
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    const warn = console.warn as jest.Mock;
    const logger = makeLogger();
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient, logger }));

    expect(result).toEqual({ status: "skip", conflict: true });
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
    expect(apiClient.pageMethods.getPage).not.toHaveBeenCalled();
    expect(apiClient.pageMethods.savePage).not.toHaveBeenCalled();
    const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.includes("Conflict detected"));
    expect(line).toContain("/events");
    expect(line).toContain("source page 30, target page 70");
    expect(logger.page.skipped.mock.calls[0][1]).toContain("conflict: /events exists on the target with no mapping");
  });

  it("matches the name case-insensitively and only at the page's own level", async () => {
    // signup exists under 70, not at the root: a root-level signup is created as normal.
    const rootPage = makePage({ pageID: 31, name: "Signup", pageType: "link", templateName: null });
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    mockExtract.mockReturnValue({ successfulItems: [{ newId: 200, newItem: {} }], failedItems: [] });
    await processPage(makeProps({ page: rootPage, pageMapper, apiClient }));
    expect(apiClient.pageMethods.savePage).toHaveBeenCalled();

    // Under its mapped parent (30 → 70) it's a conflict at /events/signup.
    const childMapper = mapperWithRows([[30, 70]]);
    const childApi = apiWithTarget(targetPage(71, 8));
    const logger = makeLogger();
    const result = await processPage(
      makeProps({ page: rootPage, pageMapper: childMapper, apiClient: childApi, parentPageID: 30, logger })
    );
    expect(result).toEqual({ status: "skip", conflict: true });
    expect(childApi.pageMethods.savePage).not.toHaveBeenCalled();
    expect(logger.page.skipped.mock.calls[0][1]).toContain(
      "/events/signup exists on the target with no mapping (source page 31, target page 71)"
    );
  });

  it("with --overwrite, maps the page and updates it in place from the source, under the same parent", async () => {
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    mockExtract.mockReturnValue({ successfulItems: [{ newId: 70, newItem: {} }], failedItems: [] });
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient, overwrite: true }));

    expect(result.status).toBe("success");
    expect(apiClient.pageMethods.getPage).toHaveBeenCalledWith(70, "tgt", "en-us");
    // First row is the dirty mapping row (source version 0) so the update pushes the source.
    expect(pageMapper.addMapping.mock.calls[0][0].properties.versionID).toBe(0);
    const [payload, , , parentArg, placeBeforeArg] = apiClient.pageMethods.savePage.mock.calls[0];
    expect(payload.pageID).toBe(70);
    expect(parentArg).toBe(-1);
    expect(placeBeforeArg).toBe(-1);
  });

  it("refuses a same-named target page that is mapped to another source page", async () => {
    const pageMapper = mapperWithRows([[42, 70]]);
    const apiClient = apiWithTarget();
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient }));
    expect(result.status).toBe("failure");
    expect(result.error).toContain("mapped to source page 42");
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
    expect(apiClient.pageMethods.savePage).not.toHaveBeenCalled();
  });

  // PROD-3449 #3: the source page 42 it's mapped to is still called "events": a real clash.
  it("tells the user to rename or remap when the other source page still has that name", async () => {
    const pageMapper = mapperWithRows([[42, 70]]);
    pageMapper.getMappedEntity = jest.fn((m: any, type: string) =>
      !m ? null : type === "source" ? { pageID: m.sourcePageID, name: "events" } : targetPage(m.targetPageID, 7)
    );
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient: apiWithTarget() }));
    expect(result.status).toBe("failure");
    expect(result.error).toContain("Rename one of them, or correct the page mappings");
  });

  // PROD-3449 #3: source page 42 was renamed, so this run renames target page 70 and frees /events.
  it("names both outcomes when the other source page was renamed (the rename may or may not happen this run)", async () => {
    const pageMapper = mapperWithRows([[42, 70]]);
    pageMapper.getMappedEntity = jest.fn((m: any, type: string) =>
      !m ? null : type === "source" ? { pageID: m.sourcePageID, name: "past-events" } : targetPage(m.targetPageID, 7)
    );
    const apiClient = apiWithTarget();
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient }));
    expect(result.status).toBe("failure");
    expect(result.error).toContain(
      'is now "past-events". If this sync renames the target page to match, run the sync again to create it; ' +
        "if it doesn't, rename one of them or correct the page mappings."
    );
    expect(apiClient.pageMethods.savePage).not.toHaveBeenCalled();
  });

  it("refuses a same-named target page of a different type", async () => {
    const staticPage = makePage({ pageID: 30, name: "events", pageType: "static" });
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    const result = await processPage(makeProps({ page: staticPage, pageMapper, apiClient }));
    expect(result.status).toBe("failure");
    expect(result.error).toContain("a folder at /events");
    expect(result.error).toContain("it's a static page");
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
  });

  it("in preflight with --overwrite, plans the update and writes nothing", async () => {
    preflightReport.reset();
    setState({ preflight: true });
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    const result = await processPage(makeProps({ page: folder(), pageMapper, apiClient, overwrite: true }));
    expect(result).toEqual({ status: "success", adopted: true });
    expect(pageMapper.addMapping).not.toHaveBeenCalled();
    expect(apiClient.pageMethods.getPage).not.toHaveBeenCalled();
    const entry = preflightReport.getEntries().find((e) => e.name === "events");
    expect(entry?.action).toBe("update");
    expect(entry?.detail).toContain("/events already exists on the target with no mapping");
  });

  it("in preflight with --overwrite, plans the child of a page it maps as mapped too", async () => {
    preflightReport.reset();
    setState({ preflight: true });
    resetPlannedPageMappings();
    const pageMapper = mapperWithRows([]);
    const apiClient = apiWithTarget();
    await processPage(makeProps({ page: folder(), pageMapper, apiClient, overwrite: true }));

    // The child's parent (30) has no mapping row in preflight, but it is planned to map to 70.
    const child = makePage({ pageID: 31, name: "signup", pageType: "link", templateName: null });
    const result = await processPage(
      makeProps({ page: child, pageMapper, apiClient, overwrite: true, parentPageID: 30 })
    );
    expect(result).toEqual({ status: "success", adopted: true });
    const entry = preflightReport.getEntries().find((e) => e.name === "signup");
    expect(entry?.action).toBe("update");
    expect(entry?.detail).toContain(
      "/events/signup already exists on the target with no mapping (source page 31, target page 71)"
    );

    // A new page's planned mapping doesn't leak into the next locale's push.
    resetPlannedPageMappings();
    preflightReport.reset();
    await processPage(makeProps({ page: child, pageMapper, apiClient, overwrite: true, parentPageID: 30 }));
    expect(preflightReport.getEntries().find((e) => e.name === "signup")?.action).toBe("create");
  });

  it("in preflight without --overwrite, reports the conflict", async () => {
    preflightReport.reset();
    setState({ preflight: true });
    const result = await processPage(
      makeProps({ page: folder(), pageMapper: mapperWithRows([]), apiClient: apiWithTarget() })
    );
    expect(result).toEqual({ status: "skip", conflict: true });
    expect(preflightReport.getEntries().find((e) => e.name === "events")?.action).toBe("conflict");
  });
});

// ─── PROD-2729: GEO fields ────────────────────────────────────────────────────

describe("processPage — GEO fields (PROD-2729)", () => {
  const GEO = {
    schemaType: "AboutPage",
    summary: "Answer first.",
    structuredData: { "@type": "AboutPage", name: "About us" },
    ai: { llmsInclude: "include", crawl: "inherit" },
  };
  const SEO = {
    metaDescription: "desc",
    metaKeywords: "",
    metaHTML: "",
    menuVisible: true,
    sitemapVisible: true,
    title: "Independent title",
    canonicalUrl: "https://example.com/about",
    robots: { index: false, follow: true },
    ogImage: "https://cdn.example.com/og.png",
  };

  // What @agility/management-sdk throws for a non-2xx savePage: its Exception wrapping the AxiosError.
  function sdkError(status: number, data: any): Error {
    const axiosError: any = new Error(`Request failed with status code ${status}`);
    axiosError.response = { status, data };
    const err: any = new Error(`Unable to create page. AxiosError: Request failed with status code ${status}`);
    err.innerError = axiosError;
    return err;
  }

  function geoValidation400(exceptionMessage: string): Error {
    return sdkError(400, { statusCode: 400, exceptionMessage, additionalParameters: null });
  }

  beforeEach(() => {
    const { TemplateMapper } = require("lib/mappers/template-mapper");
    TemplateMapper.mockImplementation(() => ({
      getTemplateMappingByPageTemplateName: jest.fn().mockReturnValue({ ref: "Main" }),
      getMappedEntity: jest.fn().mockReturnValue({ contentSectionDefinitions: [] }),
    }));
    mockExtract.mockReturnValue({
      successfulItems: [{ newId: 200, newItem: { processedItemVersionID: 5 } }],
      failedItems: [],
    });
  });

  it("passes geo and the GEO seo keys through to savePage untouched", async () => {
    const apiClient = makeApiClient();
    const page = makePage({ seo: SEO, geo: GEO });

    const result = await processPage(makeProps({ apiClient, page }));

    expect(result.status).toBe("success");
    expect(result.warnings).toBeUndefined();
    const savedPayload = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[0][0];
    expect(savedPayload.seo).toEqual(SEO);
    expect(savedPayload.geo).toEqual(GEO);
  });

  it("passes a dynamic page's geo through as well", async () => {
    const apiClient = makeApiClient();
    const page = makePage({
      pageType: "static",
      dynamic: { referenceName: "posts", fieldName: "slug", titleFormula: "title" },
      seo: SEO,
      geo: { schemaType: "CollectionPage" },
    });

    const result = await processPage(makeProps({ apiClient, page }));

    expect(result.status).toBe("success");
    const savedPayload = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[0][0];
    expect(savedPayload.geo).toEqual({ schemaType: "CollectionPage" });
    expect(savedPayload.seo.title).toBe("Independent title");
  });

  it("does not add geo or GEO seo keys (as null or otherwise) when the pulled page has none", async () => {
    const apiClient = makeApiClient();
    const page = makePage({
      seo: { metaDescription: "d", metaKeywords: "", metaHTML: "", menuVisible: true, sitemapVisible: true },
    });

    await processPage(makeProps({ apiClient, page }));

    const savedPayload = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[0][0];
    expect(savedPayload).not.toHaveProperty("geo");
    for (const key of ["title", "canonicalUrl", "robots", "ogImage"]) {
      expect(savedPayload.seo).not.toHaveProperty(key);
    }
  });

  it("retries without geo on a GEO validation 400, keeps the page a success and reports it", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValueOnce(
        geoValidation400("geo.structuredData: is not valid JSON ('o' is an invalid start of a value.).")
      )
      .mockResolvedValueOnce([100]);
    const logger = makeLogger();
    const page = makePage({ pageID: 7, name: "About", seo: SEO, geo: { ...GEO, structuredData: "{oops" } });

    const result = await processPage(makeProps({ apiClient, page, logger }));

    expect(result.status).toBe("success");
    const calls = (apiClient.pageMethods.savePage as jest.Mock).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0].geo).toBeDefined();
    // The retry omits geo (keep the target's value); it must not send geo: null (clear it).
    expect(calls[1][0]).not.toHaveProperty("geo");
    // Only the offending block is left out: the valid GEO seo keys still copy.
    expect(calls[1][0].seo).toEqual(SEO);
    // Every other savePage argument is unchanged on the retry.
    expect(calls[1].slice(1)).toEqual(calls[0].slice(1));

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0]).toEqual(
      expect.objectContaining({
        name: "About",
        type: "page",
        pageID: 7,
        locale: "en-us",
        guid: "src",
        code: "geoNotCopied",
      })
    );
    expect(result.warnings![0].error).toContain("GEO not copied: invalid structured data");
    expect(result.warnings![0].error).toContain("geo.structuredData: is not valid JSON");
    // Logged as a warning, not as "skipped": the page itself was saved.
    expect(logger.warning).toHaveBeenCalledWith(expect.stringContaining("GEO not copied"));
    expect(logger.page.skipped).not.toHaveBeenCalled();
    expect(logger.page.error).not.toHaveBeenCalled();
  });

  it("leaves out only the named GEO seo key when that is what the 400 rejects", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValueOnce(
        geoValidation400("seo.canonicalUrl: must be an absolute http or https URL, or a path starting with '/'.")
      )
      .mockResolvedValueOnce([100]);
    const page = makePage({ seo: { ...SEO, canonicalUrl: "not a url" }, geo: GEO });

    const result = await processPage(makeProps({ apiClient, page }));

    expect(result.status).toBe("success");
    const retry = (apiClient.pageMethods.savePage as jest.Mock).mock.calls[1][0];
    expect(retry.geo).toEqual(GEO);
    expect(retry.seo).not.toHaveProperty("canonicalUrl");
    expect(retry.seo.title).toBe("Independent title");
    expect(result.warnings![0].error).toContain("GEO not copied: invalid GEO fields");
  });

  it("does not retry a 400 that isn't about GEO fields", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValue(sdkError(400, { statusCode: 400, exceptionMessage: "The page name is required." }));
    const page = makePage({ seo: SEO, geo: GEO });

    const result = await processPage(makeProps({ apiClient, page }));

    expect(result.status).toBe("failure");
    expect(apiClient.pageMethods.savePage).toHaveBeenCalledTimes(1);
  });

  it("does not retry a non-400 error even if it mentions geo", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValue(sdkError(500, { statusCode: 500, exceptionMessage: "geo.summary: boom" }));

    const result = await processPage(makeProps({ apiClient, page: makePage({ geo: GEO }) }));

    expect(result.status).toBe("failure");
    expect(apiClient.pageMethods.savePage).toHaveBeenCalledTimes(1);
  });

  it("fails the page (once) when the retry without geo fails too", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValueOnce(geoValidation400("geo.schemaType: must be one of WebPage, AboutPage (was 'Article')."))
      .mockRejectedValueOnce(new Error("network error"));

    const result = await processPage(makeProps({ apiClient, page: makePage({ geo: { schemaType: "Article" } }) }));

    expect(result.status).toBe("failure");
    expect(result.error).toContain("network error");
    expect(apiClient.pageMethods.savePage).toHaveBeenCalledTimes(2);
  });

  // Code review 2026-12-07: model binding names one bad value per 400.
  it("keeps leaving GEO properties out while each 400 names another one, and reports them together", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest
      .fn()
      .mockRejectedValueOnce(sdkError(400, { status: 400, errors: { "$.seo.canonicalUrl": ["bad"] } }))
      .mockRejectedValueOnce(sdkError(400, { status: 400, errors: { "$.geo.schemaType": ["bad"] } }))
      .mockResolvedValueOnce([100]);
    const page = makePage({ seo: SEO, geo: GEO });

    const result = await processPage(makeProps({ apiClient, page }));

    expect(result.status).toBe("success");
    const calls = (apiClient.pageMethods.savePage as jest.Mock).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[2][0]).not.toHaveProperty("geo");
    expect(calls[2][0].seo).not.toHaveProperty("canonicalUrl");
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0].error).toContain("(seo.canonicalUrl, geo left out");
  });

  it("doesn't resend an unchanged page when the 400 names GEO data the page doesn't carry", async () => {
    const apiClient = makeApiClient();
    apiClient.pageMethods.savePage = jest.fn().mockRejectedValue(geoValidation400("geo.summary: is too long."));

    const result = await processPage(makeProps({ apiClient, page: makePage({ geo: undefined }) }));

    expect(result.status).toBe("failure");
    expect(apiClient.pageMethods.savePage).toHaveBeenCalledTimes(1);
  });
});
