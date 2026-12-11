import {
  state,
  setState,
  resetState,
  getState,
  validateLocaleFormat,
  validateLocales,
  getUIMode,
  getCmsAppUrl,
  getPageCmsLink,
  getContentCmsLink,
  getApiKeysForGuid,
  getAllApiKeys,
  registerFailedContent,
  getFailedContent,
  clearFailedContentRegistry,
  recordSavedTarget,
  getSavedTarget,
  getSavedTargetBySourceReferenceName,
  clearSavedTargets,
  initializeLogger,
  initializeGuidLogger,
  getLoggerForGuid,
} from "../state";

beforeEach(() => {
  resetState();
});

// ─── setState ────────────────────────────────────────────────────────────────

describe("setState – GUID parsing", () => {
  it("sets a single sourceGuid", () => {
    setState({ sourceGuid: "abc123u" });
    expect(getState().sourceGuid).toBe("abc123u");
  });

  it("throws when sourceGuid contains a comma", () => {
    expect(() => setState({ sourceGuid: "guid1u,guid2u, guid3u" })).toThrow();
  });

  it("sets a single targetGuid", () => {
    setState({ targetGuid: "xyz789u" });
    expect(getState().targetGuid).toBe("xyz789u");
  });

  it("throws when targetGuid contains a comma", () => {
    expect(() => setState({ targetGuid: "a1u,b2u" })).toThrow();
  });
});

describe("setState – locale parsing (--locales)", () => {
  it("sets a single locale", () => {
    setState({ locales: "en-us" });
    expect(getState().locale).toEqual(["en-us"]);
  });

  it("splits comma-separated locales", () => {
    setState({ locales: "en-us,fr-ca" });
    expect(getState().locale).toEqual(["en-us", "fr-ca"]);
  });

  it("splits space-separated locales", () => {
    setState({ locales: "en-us fr-ca" });
    expect(getState().locale).toEqual(["en-us", "fr-ca"]);
  });

  it("sets empty array for blank locale string", () => {
    setState({ locales: "  " });
    expect(getState().locale).toEqual([]);
  });
});

describe("setState – explicit ID parsing", () => {
  it("parses comma-separated contentIDs into numbers", () => {
    setState({ contentIDs: "1,2,3" });
    expect(getState().explicitContentIDs).toEqual([1, 2, 3]);
  });

  it("parses comma-separated pageIDs into numbers", () => {
    setState({ pageIDs: "10, 20, 30" });
    expect(getState().explicitPageIDs).toEqual([10, 20, 30]);
  });

  it("filters out NaN and non-positive IDs", () => {
    setState({ contentIDs: "1,abc,-5,0,99" });
    expect(getState().explicitContentIDs).toEqual([1, 99]);
  });

  it("accepts direct array assignment for explicitContentIDs", () => {
    setState({ explicitContentIDs: [5, 10, 15] });
    expect(getState().explicitContentIDs).toEqual([5, 10, 15]);
  });

  it("accepts direct array assignment for explicitPageIDs", () => {
    setState({ explicitPageIDs: [100, 200] });
    expect(getState().explicitPageIDs).toEqual([100, 200]);
  });
});

describe("setState – boolean and string flags", () => {
  it("sets headless flag", () => {
    setState({ headless: true });
    expect(getState().headless).toBe(true);
  });

  it("sets verbose flag", () => {
    setState({ verbose: true });
    expect(getState().verbose).toBe(true);
  });

  it("sets overwrite flag", () => {
    setState({ overwrite: true });
    expect(getState().overwrite).toBe(true);
  });

  it("sets autoPublish value", () => {
    setState({ autoPublish: "both" });
    expect(getState().autoPublish).toBe("both");
  });

  it("sets operationType", () => {
    setState({ operationType: "publish" });
    expect(getState().operationType).toBe("publish");
  });

  it("sets token", () => {
    setState({ token: "my-pat-token" });
    expect(getState().token).toBe("my-pat-token");
  });

  it("ignores undefined values (does not overwrite existing state)", () => {
    setState({ headless: true });
    setState({ verbose: true }); // headless should still be true
    expect(getState().headless).toBe(true);
  });
});

// ─── resetState ──────────────────────────────────────────────────────────────

describe("resetState", () => {
  it("clears sourceGuid and targetGuid", () => {
    setState({ sourceGuid: "abc", targetGuid: "xyz" });
    resetState();
    expect(getState().sourceGuid).toBe("");
    expect(getState().targetGuid).toBe("");
  });

  it("resets boolean flags to defaults", () => {
    setState({ headless: true, verbose: true, overwrite: true });
    resetState();
    const s = getState();
    expect(s.headless).toBe(false);
    expect(s.verbose).toBe(false);
    expect(s.overwrite).toBe(false);
  });

  it("resets rootPath to agility-files", () => {
    resetState();
    expect(getState().rootPath).toBe("agility-files");
  });

  it("resets token to null", () => {
    setState({ token: "abc" });
    resetState();
    expect(getState().token).toBeNull();
  });

  it("resets explicitContentIDs and explicitPageIDs to empty arrays", () => {
    setState({ contentIDs: "1,2,3", pageIDs: "10" });
    resetState();
    expect(getState().explicitContentIDs).toEqual([]);
    expect(getState().explicitPageIDs).toEqual([]);
  });

  it("resets autoPublish to empty string", () => {
    setState({ autoPublish: "both" });
    resetState();
    expect(getState().autoPublish).toBe("");
  });
});

// ─── validateLocaleFormat ─────────────────────────────────────────────────────

describe("validateLocaleFormat", () => {
  it.each([["en-us"], ["fr-ca"], ["es-es"], ["EN-US"], ["Zh-CN"]])("accepts valid locale %s", (locale) => {
    expect(validateLocaleFormat(locale)).toBe(true);
  });

  it.each([["english"], ["en"], ["en-USA"], ["en_us"], ["e-us"], ["123-456"], [""], ["en-u"]])(
    "rejects invalid locale %s",
    (locale) => {
      expect(validateLocaleFormat(locale)).toBe(false);
    }
  );
});

// ─── validateLocales ──────────────────────────────────────────────────────────

describe("validateLocales", () => {
  it("separates valid from invalid locales", () => {
    const result = validateLocales(["en-us", "invalid", "fr-ca", "bad"]);
    expect(result.valid).toEqual(["en-us", "fr-ca"]);
    expect(result.invalid).toEqual(["invalid", "bad"]);
  });

  it("returns all valid when all locales are correct", () => {
    const result = validateLocales(["en-us", "fr-ca"]);
    expect(result.valid).toEqual(["en-us", "fr-ca"]);
    expect(result.invalid).toEqual([]);
  });

  it("returns all invalid when all locales are wrong", () => {
    const result = validateLocales(["bad", "nope"]);
    expect(result.valid).toEqual([]);
    expect(result.invalid).toEqual(["bad", "nope"]);
  });

  it("handles empty array", () => {
    const result = validateLocales([]);
    expect(result.valid).toEqual([]);
    expect(result.invalid).toEqual([]);
  });
});

// ─── getUIMode ────────────────────────────────────────────────────────────────

describe("getUIMode", () => {
  it("returns useHeadless=false, useVerbose=false by default", () => {
    expect(getUIMode()).toEqual({ useHeadless: false, useVerbose: false });
  });

  it("returns useHeadless=true when headless is set", () => {
    setState({ headless: true });
    expect(getUIMode()).toEqual({ useHeadless: true, useVerbose: false });
  });

  it("returns useVerbose=true when verbose is set and not headless", () => {
    setState({ verbose: true });
    expect(getUIMode()).toEqual({ useHeadless: false, useVerbose: true });
  });

  it("headless takes priority over verbose", () => {
    setState({ headless: true, verbose: true });
    expect(getUIMode()).toEqual({ useHeadless: true, useVerbose: false });
  });
});

// ─── getCmsAppUrl ─────────────────────────────────────────────────────────────

describe("getCmsAppUrl", () => {
  it("returns prod URL by default", () => {
    expect(getCmsAppUrl()).toBe("https://app.agilitycms.com");
  });

  it("returns QA URL when dev=true", () => {
    setState({ dev: true });
    expect(getCmsAppUrl()).toBe("https://app-qa.publishwithagility.com");
  });
});

// ─── getPageCmsLink / getContentCmsLink ──────────────────────────────────────

describe("getPageCmsLink", () => {
  it("builds the correct prod page URL", () => {
    const url = getPageCmsLink("my-guid", "en-us", 42);
    expect(url).toBe("https://app.agilitycms.com/instance/my-guid/en-us/pages/page-42");
  });

  it("builds the QA page URL in dev mode", () => {
    setState({ dev: true });
    const url = getPageCmsLink("my-guid", "en-us", 42);
    expect(url).toBe("https://app-qa.publishwithagility.com/instance/my-guid/en-us/pages/page-42");
  });
});

describe("getContentCmsLink", () => {
  it("builds the correct prod content URL", () => {
    const url = getContentCmsLink("my-guid", "en-us", 99);
    expect(url).toBe("https://app.agilitycms.com/instance/my-guid/en-us/content/item-0/listitem-99");
  });
});

// ─── API keys ────────────────────────────────────────────────────────────────

describe("getApiKeysForGuid / getAllApiKeys", () => {
  beforeEach(() => {
    setState({ sourceGuid: "guid-a", targetGuid: "guid-b" });
    getState().sourceApiKeys = { previewKey: "prev-a", fetchKey: "fetch-a" };
    getState().targetApiKeys = { previewKey: "prev-b", fetchKey: "fetch-b" };
  });

  it("returns keys for a known GUID", () => {
    expect(getApiKeysForGuid("guid-a")).toEqual({ previewKey: "prev-a", fetchKey: "fetch-a" });
  });

  it("returns null for an unknown GUID", () => {
    expect(getApiKeysForGuid("unknown")).toBeNull();
  });

  it("getAllApiKeys returns all entries", () => {
    expect(getAllApiKeys()).toHaveLength(2);
  });
});

// ─── Failed content registry ─────────────────────────────────────────────────

describe("failed content registry", () => {
  it("registers and retrieves a failed content item", () => {
    registerFailedContent(123, "my-ref", "some error", "en-us");
    const result = getFailedContent(123, "en-us");
    expect(result).toEqual({ referenceName: "my-ref", error: "some error", locale: "en-us" });
  });

  it("returns undefined for unknown content ID", () => {
    expect(getFailedContent(999, "en-us")).toBeUndefined();
  });

  it("clears the registry", () => {
    registerFailedContent(1, "ref", "err", "en-us");
    clearFailedContentRegistry();
    expect(getFailedContent(1, "en-us")).toBeUndefined();
  });

  // PROD-2542: the same source contentID failing in es-us must not label the en-us item.
  it("scopes failures by locale", () => {
    registerFailedContent(42, "ref-es", "es error", "es-us");
    expect(getFailedContent(42, "en-us")).toBeUndefined();
    expect(getFailedContent(42, "es-us")).toEqual({ referenceName: "ref-es", error: "es error", locale: "es-us" });
    registerFailedContent(42, "ref-en", "en error", "en-us");
    expect(getFailedContent(42, "en-us")?.error).toBe("en error");
    expect(getFailedContent(42, "es-us")?.error).toBe("es error");
  });

  it("matches locale case-insensitively", () => {
    registerFailedContent(7, "ref", "err", "en-US");
    expect(getFailedContent(7, "en-us")).toBeDefined();
  });
});

describe("saved target entities", () => {
  it("looks up by kind and source ID", () => {
    const template = { pageTemplateID: 70, contentSectionDefinitions: [] };
    recordSavedTarget("template", 7, template, "Home");
    expect(getSavedTarget("template", 7)).toBe(template);
    expect(getSavedTarget("template", 8)).toBeUndefined();
    expect(getSavedTarget("container", 7)).toBeUndefined();
  });

  it("replaces an earlier save of the same source entity", () => {
    const first = { id: 10, fields: [] };
    const second = { id: 10, fields: [{ name: "Title" }] };
    recordSavedTarget("model", 1, first, "Post");
    recordSavedTarget("model", 1, second, "Post");
    expect(getSavedTarget("model", 1)).toBe(second);
  });

  it("looks up by source referenceName, case-insensitively (PROD-2542)", () => {
    const model = { referenceName: "PromoBanner", fields: [] };
    recordSavedTarget("model", 3, model, "PromoBanner");
    expect(getSavedTargetBySourceReferenceName("model", "promobanner")).toBe(model);
    expect(getSavedTargetBySourceReferenceName("container", "promobanner")).toBeUndefined();
  });

  it("is cleared by clearSavedTargets and resetState", () => {
    recordSavedTarget("model", 1, { fields: [] }, "A");
    clearSavedTargets();
    expect(getSavedTarget("model", 1)).toBeUndefined();
    recordSavedTarget("model", 2, { fields: [] }, "B");
    resetState();
    expect(getSavedTargetBySourceReferenceName("model", "B")).toBeUndefined();
  });
});

// ─── Logger factory functions ─────────────────────────────────────────────────

describe("initializeLogger", () => {
  it("creates and stores a logger on state", () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    const logger = initializeLogger("pull");
    expect(logger).toBeDefined();
    expect(getState().logger).toBe(logger);
    (console.log as jest.Mock).mockRestore();
  });
});

describe("initializeGuidLogger / getLoggerForGuid", () => {
  it("creates a logger for a specific GUID and retrieves it", () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    const logger = initializeGuidLogger("test-guid", "push", "content");
    const retrieved = getLoggerForGuid("test-guid");
    expect(retrieved).toBe(logger);
    expect(retrieved?.getGuid()).toBe("test-guid");
    (console.log as jest.Mock).mockRestore();
  });

  it("returns null for unknown GUID", () => {
    expect(getLoggerForGuid("does-not-exist")).toBeNull();
  });
});

// ─── --jsonSummary reaches state ─────────────────────────────────────────────

describe("setState — jsonSummary", () => {
  it("defaults to empty (disabled)", () => {
    resetState();
    expect(state.jsonSummary).toBe("");
  });

  it("takes the path from argv", () => {
    resetState();
    setState({ jsonSummary: "reports/run.json" } as any);
    expect(state.jsonSummary).toBe("reports/run.json");
  });

  it("is cleared by resetState, so one command cannot leak a path into the next", () => {
    setState({ jsonSummary: "reports/run.json" } as any);
    resetState();
    expect(state.jsonSummary).toBe("");
  });
});

// ─── --events reaches state (PROD-3590) ──────────────────────────────────────

describe("setState — events", () => {
  it("defaults to empty (disabled)", () => {
    resetState();
    expect(state.events).toBe("");
  });

  it("takes the path from argv and is cleared by resetState", () => {
    setState({ events: "run/events.ndjson" } as any);
    expect(state.events).toBe("run/events.ndjson");
    resetState();
    expect(state.events).toBe("");
  });
});

// ─── selective page sync (PROD-2546) ─────────────────────────────────────

describe("setState — --pages", () => {
  it("defaults to an empty selector list", () => {
    resetState();
    expect(getState().pages).toBe("");
  });

  it("stores the raw --pages value", () => {
    resetState();
    setState({ pages: "/my-lottery,/promos" });
    expect(getState().pages).toBe("/my-lottery,/promos");
  });

  it("leaves the existing value alone when --pages is not supplied", () => {
    resetState();
    setState({ pages: "/my-lottery" });
    setState({ locales: "en-us" });
    expect(getState().pages).toBe("/my-lottery");
  });

  it("clears both the selectors and the resolved scope on reset", () => {
    setState({ pages: "/my-lottery" });
    getState().pageScope = { selectors: [], byLocale: new Map(), allPageIDs: new Set(), sitemapsByLocale: {} };
    resetState();
    expect(getState().pages).toBe("");
    expect(getState().pageScope).toBeUndefined();
  });

  it("clears modelsWithDeps on reset so a scope does not leak between commands", () => {
    setState({ modelsWithDeps: "BlogPost" });
    resetState();
    expect(getState().modelsWithDeps).toBe("");
  });
});

// ─── selective container sync (PROD-2547) ────────────────────────────────

describe("setState — --containers", () => {
  it("defaults to an empty selector list", () => {
    resetState();
    expect(getState().containers).toBe("");
  });

  it("stores the raw --containers value", () => {
    resetState();
    setState({ containers: "AONHomeLinks,Games" });
    expect(getState().containers).toBe("AONHomeLinks,Games");
  });

  it("leaves the existing value alone when --containers is not supplied", () => {
    resetState();
    setState({ containers: "AONHomeLinks" });
    setState({ locales: "en-us" });
    expect(getState().containers).toBe("AONHomeLinks");
  });

  it("clears the selectors on reset, so a scope does not leak between commands", () => {
    setState({ containers: "AONHomeLinks" });
    resetState();
    expect(getState().containers).toBe("");
  });
});

// ─── full content re-pull (PROD-2614) ─────────────────────────────────────────

describe("setState — --fullPull", () => {
  it("defaults to off", () => {
    resetState();
    expect(getState().fullPull).toBe(false);
  });

  it("takes the flag from argv and clears it on reset", () => {
    resetState();
    setState({ fullPull: true } as any);
    expect(getState().fullPull).toBe(true);
    resetState();
    expect(getState().fullPull).toBe(false);
  });
});
