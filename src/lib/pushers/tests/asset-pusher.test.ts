import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resetState, setState, state, initializeGuidLogger } from "core/state";
import * as stateModule from "core/state";
import { fileOperations } from "core/fileOperations";
import { AssetMapper } from "lib/mappers/asset-mapper";
import { preflightReport } from "lib/preflight/preflight-report";

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agility-asset-"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetState();
  setState({ rootPath: tmpDir, sourceGuid: "src-guid-u", targetGuid: "tgt-guid-u", token: "test-token" });
  initializeGuidLogger("src-guid-u", "push");
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── helpers ──────────────────────────────────────────────────────────────────

function makeMedia(overrides: Record<string, any> = {}): any {
  return {
    mediaID: 1,
    fileName: "test.jpg",
    originUrl: "https://example.com/assets/test.jpg",
    originKey: "/assets/test.jpg",
    mediaGroupingID: 0,
    mediaGroupingName: null,
    ...overrides,
  };
}

function makeMockApiClient(overrides: Record<string, any> = {}): any {
  return {
    assetMethods: {
      getDefaultContainer: jest.fn().mockResolvedValue({ containerID: 1, name: "default" }),
      getGalleryByName: jest.fn().mockResolvedValue(null),
      ...overrides,
    },
  };
}

// ─── pushAssets — empty sourceData guard ─────────────────────────────────────

describe("pushAssets — empty sourceData guard", () => {
  it("returns success with zeros when sourceData is empty array", async () => {
    const { pushAssets } = await import("../asset-pusher");
    const result = await pushAssets([], []);

    expect(result.status).toBe("success");
    expect(result.successful).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.skipped).toBe(0);
  });

  it("returns success with zeros when sourceData is null/undefined coerced to empty", async () => {
    const { pushAssets } = await import("../asset-pusher");
    const result = await pushAssets(null as any, []);

    expect(result.status).toBe("success");
    expect(result.successful).toBe(0);
  });

  it('logs "No assets found" when sourceData is empty', async () => {
    const consoleSpy = jest.spyOn(console, "log");
    const { pushAssets } = await import("../asset-pusher");
    await pushAssets([], []);

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("No assets"));
  });
});

// ─── pushAssets — API error fetching default container ───────────────────────

describe("pushAssets — API error on getDefaultContainer", () => {
  it("returns error status when getDefaultContainer throws", async () => {
    const mockApiClient = makeMockApiClient({
      getDefaultContainer: jest.fn().mockRejectedValue(new Error("Network error")),
    });
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(mockApiClient);

    const { pushAssets } = await import("../asset-pusher");
    const media = makeMedia();

    const result = await pushAssets([media], []);

    expect(result.status).toBe("error");
    expect(result.successful).toBe(0);
  });

  it("calls console.error when getDefaultContainer throws", async () => {
    const consoleSpy = jest.spyOn(console, "error");
    const mockApiClient = makeMockApiClient({
      getDefaultContainer: jest.fn().mockRejectedValue(new Error("timeout")),
    });
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(mockApiClient);

    const { pushAssets } = await import("../asset-pusher");
    await pushAssets([makeMedia()], []);

    expect(consoleSpy).toHaveBeenCalledWith(
      expect.stringContaining("Error fetching default asset container"),
      expect.any(String)
    );
  });
});

// ─── pushAssets — skip when asset exists in target by originKey ───────────────

describe("pushAssets — skip when asset exists in target by originKey", () => {
  it("skips asset that matches target by originKey (no mapping exists)", async () => {
    const mockApiClient = makeMockApiClient();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(mockApiClient);

    const { pushAssets } = await import("../asset-pusher");

    const originKey = "/assets/shared.jpg";
    const sourceAsset = makeMedia({ originKey, mediaID: 10 });
    const targetAsset = makeMedia({ originKey, mediaID: 20 });

    const result = await pushAssets([sourceAsset], [targetAsset]);

    expect(result.skipped).toBe(1);
    expect(result.successful).toBe(0);
    expect(result.failed).toBe(0);
  });
});

// ─── pushAssets — failure details (PROD-2629) ─────────────────────────────────

describe("pushAssets — failure details", () => {
  it("returns a failure detail with name, type, mediaID and guid when an asset fails", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeMockApiClient());

    const { pushAssets } = await import("../asset-pusher");

    // New asset whose local file was never downloaded -> createAsset throws "Local asset file not found"
    const sourceAsset = makeMedia({
      mediaID: 1718,
      fileName: "NASPL_KENO.html",
      originUrl: "https://example.com/assets/keno/NASPL_KENO.html",
      originKey: "keno/NASPL_KENO.html",
    });

    const result = await pushAssets([sourceAsset], []);

    expect(result.failed).toBe(1);
    expect(result.status).toBe("error");
    expect(result.failureDetails).toEqual([
      {
        name: "NASPL_KENO.html",
        error: expect.stringContaining("Local asset file not found"),
        type: "asset",
        mediaID: 1718,
        guid: "src-guid-u",
      },
    ]);
  });

  it("doesn't hold content back for a local file problem, which would fail every run (PROD-3449)", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeMockApiClient());
    const { failedAssets } = await import("../../assets/failed-assets");
    failedAssets.reset();
    const { pushAssets } = await import("../asset-pusher");

    // No local file was downloaded -> "Local asset file not found", not an upload failure.
    const sourceAsset = makeMedia({
      mediaID: 1719,
      fileName: "banner-01.png",
      edgeUrl: "https://cdn.example.com/src/banner-01.png",
      originUrl: "https://example.com/assets/banner-01.png",
      originKey: "banner-01.png",
    });
    const result = await pushAssets([sourceAsset], []);

    expect(result.failed).toBe(1);
    expect(failedAssets.find("https://cdn.example.com/src/banner-01.png")).toBeUndefined();
  });

  it("returns an empty failureDetails list when nothing fails", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeMockApiClient());
    const { pushAssets } = await import("../asset-pusher");

    const originKey = "/assets/ok.jpg";
    const result = await pushAssets([makeMedia({ originKey, mediaID: 5 })], [makeMedia({ originKey, mediaID: 6 })]);

    expect(result.failed).toBe(0);
    expect(result.failureDetails).toEqual([]);
  });
});

// ─── pushAssets — path outside the assets folder (PROD-3807) ──────────────────

describe("pushAssets — asset whose path leaves the assets folder", () => {
  const escaping = () =>
    makeMedia({
      mediaID: 30,
      fileName: "canary.txt",
      originUrl: "https://example.com/assets/..%2Fcanary.txt",
      originKey: "canary.txt",
      dateModified: "2026-02-01T00:00:00Z",
    });
  const REFUSED = "Refused: the asset's path is not inside the assets folder";
  // Mapped at an older version, so the source reads as changed
  const mappedTarget = (originUrl: string) => {
    const target = { ...escaping(), originUrl, mediaID: 40, dateModified: "2026-01-01T00:00:00Z" };
    new AssetMapper("src-guid-u", "tgt-guid-u").addMapping(
      { ...escaping(), dateModified: "2026-01-01T00:00:00Z" },
      target
    );
    return target;
  };
  let postSpy: jest.SpyInstance;

  beforeEach(() => {
    const instancePath = new fileOperations("src-guid-u").getDataFolderPath();
    fs.rmSync(path.join(tmpDir, "mappings"), { recursive: true, force: true });
    fs.mkdirSync(path.join(instancePath, "assets"), { recursive: true });
    fs.writeFileSync(path.join(instancePath, "canary.txt"), "outside");
    fs.writeFileSync(path.join(instancePath, "assets", "safe.jpg"), "inside");
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeMockApiClient());
    postSpy = jest
      .spyOn(require("axios"), "post")
      .mockResolvedValue({ data: [{ mediaID: 900, fileName: "safe.jpg", originUrl: "/tgt/safe.jpg" }] });
  });

  it("is reported as failed and not uploaded, and the next asset still uploads", async () => {
    const { pushAssets } = await import("../asset-pusher");
    const safe = makeMedia({
      mediaID: 31,
      fileName: "safe.jpg",
      originUrl: "https://example.com/assets/safe.jpg",
      originKey: "safe.jpg",
    });

    const result = await pushAssets([escaping(), safe], []);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ status: "error", successful: 1, failed: 1 });
    expect(result.failureDetails).toEqual([expect.objectContaining({ mediaID: 30, error: REFUSED })]);
  });

  it.each([
    ["the same path", "https://example.com/assets/..%2Fcanary.txt", false],
    ["a normal path, with --overwrite", "https://example.com/assets/folder/a.txt", true],
    // the same file name in another folder: the move branch, which would call moveFile
    ["the same name in another folder, with --overwrite", "https://example.com/assets/folder/canary.txt", true],
  ])("is refused when a changed asset would be uploaded, mapped to %s", async (_label, targetUrl, overwrite) => {
    const apiClient = makeMockApiClient({ moveFile: jest.fn() });
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(apiClient);
    const { pushAssets } = await import("../asset-pusher");
    const source = { ...escaping(), mediaGroupingID: 5, mediaGroupingName: "Gallery" };
    const target = mappedTarget(targetUrl);
    state.overwrite = overwrite;

    const result = await pushAssets([source], [target]);

    expect(result).toMatchObject({ status: "error", successful: 0, failed: 1, skipped: 0 });
    expect(result.failureDetails).toEqual([expect.objectContaining({ mediaID: 30, error: REFUSED })]);
    expect(apiClient.assetMethods.getGalleryByName).not.toHaveBeenCalled();
    expect(apiClient.assetMethods.moveFile).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["mapped to a normal path", () => [mappedTarget("https://example.com/assets/folder/a.txt")]],
    [
      "changed on the source and deleted on the target",
      () => {
        mappedTarget("https://example.com/assets/..%2Fcanary.txt");
        return [];
      },
    ],
  ])("is a conflict that doesn't suggest --overwrite when %s", async (_label, makeTargets) => {
    const apiClient = makeMockApiClient({ moveFile: jest.fn() });
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(apiClient);
    const { pushAssets } = await import("../asset-pusher");
    const targets = makeTargets();
    state.preflight = true;
    preflightReport.reset();

    const result = await pushAssets([escaping()], targets);

    expect(result).toMatchObject({ status: "success", successful: 0, failed: 0, skipped: 1 });
    expect(preflightReport.getEntries()).toEqual([
      expect.objectContaining({
        action: "conflict",
        detail:
          "the source asset's path is not inside the assets folder, so it can't be pushed; the target was left as it is",
      }),
    ]);
    expect(apiClient.assetMethods.moveFile).not.toHaveBeenCalled();
    expect(postSpy).not.toHaveBeenCalled();
  });

  // None of these reads the local file, so they are skipped as in 2.0.1 and the run does not fail.
  it.each([
    ["at the same path, not yet mapped", () => [{ ...escaping(), mediaID: 40 }]],
    [
      "mapped and unchanged on both sides",
      () => {
        const target = { ...escaping(), mediaID: 40 };
        new AssetMapper("src-guid-u", "tgt-guid-u").addMapping(escaping(), target);
        return [target];
      },
    ],
    [
      "mapped, then deleted on the target, and unchanged on the source",
      () => {
        new AssetMapper("src-guid-u", "tgt-guid-u").addMapping(escaping(), { ...escaping(), mediaID: 40 });
        return [];
      },
    ],
  ])("is skipped, not failed, when nothing would be uploaded (%s)", async (_label, makeTargets) => {
    const { pushAssets } = await import("../asset-pusher");

    const result = await pushAssets([escaping()], makeTargets());

    expect(postSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "success", successful: 0, failed: 0, skipped: 1 });
    expect(result.failureDetails).toEqual([]);
  });

  it("records the mapping when the target already has it at the same path", async () => {
    const { pushAssets } = await import("../asset-pusher");
    const mapper = () => new AssetMapper("src-guid-u", "tgt-guid-u");
    expect(mapper().getAssetMapping(escaping(), "source")).toBeFalsy();

    await pushAssets([escaping()], [{ ...escaping(), mediaID: 40 }]);

    expect(mapper().getAssetMapping(escaping(), "source")).toMatchObject({ targetMediaID: 40 });
  });

  describe("a safe asset whose mapped target copy has an unsafe path", () => {
    const safe = () =>
      makeMedia({
        mediaID: 31,
        fileName: "safe.jpg",
        originUrl: "https://example.com/assets/safe.jpg",
        originKey: "safe.jpg",
      });
    const unsafeTarget = () => {
      const target = { ...safe(), mediaID: 41, originUrl: "https://example.com/assets/..%2Fsafe.jpg" };
      new AssetMapper("src-guid-u", "tgt-guid-u").addMapping(safe(), target);
      return target;
    };
    let apiClient: any;

    beforeEach(() => {
      apiClient = makeMockApiClient({ moveFile: jest.fn() });
      jest.spyOn(stateModule, "getApiClient").mockReturnValue(apiClient);
    });

    it("is reported as moved on the target, as before, and nothing is moved or uploaded", async () => {
      const { pushAssets } = await import("../asset-pusher");
      const target = unsafeTarget();
      state.preflight = true;
      preflightReport.reset();

      const result = await pushAssets([safe()], [target]);

      expect(result).toMatchObject({ status: "success", successful: 0, failed: 0, skipped: 1 });
      expect(preflightReport.getEntries()).toEqual([
        expect.objectContaining({
          action: "conflict",
          name: "safe.jpg",
          detail: expect.stringContaining("(moved on the target)"),
        }),
      ]);
      expect(apiClient.assetMethods.moveFile).not.toHaveBeenCalled();
      expect(postSpy).not.toHaveBeenCalled();
    });

    it("is moved into place and updated with --overwrite, as before, not uploaded as a second copy", async () => {
      const { pushAssets } = await import("../asset-pusher");
      const target = unsafeTarget();
      state.overwrite = true;

      const result = await pushAssets([safe()], [target]);

      expect(result).toMatchObject({ status: "success", successful: 1, failed: 0, skipped: 0 });
      expect(apiClient.assetMethods.moveFile).toHaveBeenCalledWith(41, "/", "tgt-guid-u");
      expect(postSpy).toHaveBeenCalledTimes(1);
      expect(new AssetMapper("src-guid-u", "tgt-guid-u").getAssetMapping(safe(), "source")).toMatchObject({
        targetMediaID: 900,
      });
    });
  });

  it.each([
    ["new", () => []],
    ["mapped and changed", () => [mappedTarget("https://example.com/assets/..%2Fcanary.txt")]],
  ])("fails in preflight too, and is not planned as a write (%s)", async (_label, makeTargets) => {
    const { pushAssets } = await import("../asset-pusher");
    const targets = makeTargets();
    state.preflight = true;
    preflightReport.reset();

    const result = await pushAssets([escaping()], targets);

    expect(preflightReport.getEntries()).toEqual([]);
    expect(result).toMatchObject({ status: "error", successful: 0, failed: 1, skipped: 0 });
    expect(result.failureDetails).toEqual([expect.objectContaining({ mediaID: 30, error: REFUSED })]);
  });

  it.each([
    ["created", () => []],
    ["updated", () => [mappedTarget("")]],
  ])("reports the missing local file when an asset with no originUrl would be %s", async (_label, makeTargets) => {
    const { pushAssets } = await import("../asset-pusher");

    const result = await pushAssets([{ ...escaping(), originUrl: "" }], makeTargets());

    expect(postSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "error", failed: 1 });
    expect(result.failureDetails).toEqual([
      expect.objectContaining({ error: expect.stringMatching(/^Local asset file not found: .*unknown-asset$/) }),
    ]);
  });

  it("leaves an asset with no originUrl skipped when the target already has it", async () => {
    const { pushAssets } = await import("../asset-pusher");

    const result = await pushAssets([{ ...escaping(), originUrl: "" }], [{ ...escaping(), mediaID: 40 }]);

    expect(result).toMatchObject({ status: "success", failed: 0, skipped: 1 });
  });
});

// ─── pushAssets — onProgress callback ────────────────────────────────────────

describe("pushAssets — onProgress callback", () => {
  it("calls onProgress once per asset processed", async () => {
    // Asset will fail (no local file), but onProgress still fires
    const mockApiClient = makeMockApiClient();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(mockApiClient);

    const { pushAssets } = await import("../asset-pusher");

    const onProgress = jest.fn();
    const media = makeMedia({
      originUrl: "https://example.com/nonexistent-file.jpg",
      originKey: "/nonexistent-file.jpg",
    });

    await pushAssets([media], [], onProgress);

    expect(onProgress).toHaveBeenCalledTimes(1);
    expect(onProgress).toHaveBeenCalledWith(1, 1, expect.any(String));
  });

  it("calls onProgress with correct total count for multiple assets", async () => {
    const mockApiClient = makeMockApiClient();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(mockApiClient);

    const { pushAssets } = await import("../asset-pusher");

    const onProgress = jest.fn();
    const originKey1 = "/a1.jpg";
    const originKey2 = "/a2.jpg";
    const src1 = makeMedia({ mediaID: 1, originKey: originKey1, originUrl: "https://example.com/a1.jpg" });
    const src2 = makeMedia({ mediaID: 2, originKey: originKey2, originUrl: "https://example.com/a2.jpg" });

    // Put matching assets in target so they get skipped
    const tgt1 = makeMedia({ mediaID: 11, originKey: originKey1 });
    const tgt2 = makeMedia({ mediaID: 12, originKey: originKey2 });

    await pushAssets([src1, src2], [tgt1, tgt2], onProgress);

    expect(onProgress).toHaveBeenCalledTimes(2);
    // Second call should have total = 2
    expect(onProgress).toHaveBeenNthCalledWith(2, 2, 2, expect.any(String));
  });
});

// ─── pushAssets — result shape ────────────────────────────────────────────────

describe("pushAssets — result shape", () => {
  it("returns status, successful, failed, skipped fields", async () => {
    const { pushAssets } = await import("../asset-pusher");
    const result = await pushAssets([], []);

    expect(result).toHaveProperty("status");
    expect(result).toHaveProperty("successful");
    expect(result).toHaveProperty("failed");
    expect(result).toHaveProperty("skipped");
  });
});

// ─── buildFocalPointQuery ─────────────────────────────────────────────────────

describe("buildFocalPointQuery", () => {
  // Writes the per-asset JSON that download persists, so the query builder can read it back.
  function writeAssetJson(mediaID: number, data: Record<string, any>) {
    const dir = path.join(tmpDir, "src-guid-u", "assets");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${mediaID}.json`), JSON.stringify(data));
  }

  it("builds a query string with both focal axes when present", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");
    writeAssetJson(1, { mediaID: 1, focalX: "0.25", focalY: "0.75" });

    const query = buildFocalPointQuery(makeMedia({ mediaID: 1 }), "src-guid-u");
    expect(query).toBe("&focalX=0.25&focalY=0.75");
  });

  it("includes only the axis that is present", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");
    writeAssetJson(2, { mediaID: 2, focalX: "0.4" });

    const query = buildFocalPointQuery(makeMedia({ mediaID: 2 }), "src-guid-u");
    expect(query).toBe("&focalX=0.4");
  });

  it("returns an empty string when the asset has no focal point", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");
    writeAssetJson(3, { mediaID: 3 });

    const query = buildFocalPointQuery(makeMedia({ mediaID: 3 }), "src-guid-u");
    expect(query).toBe("");
  });

  it("ignores blank / whitespace-only focal values", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");
    writeAssetJson(4, { mediaID: 4, focalX: "  ", focalY: "" });

    const query = buildFocalPointQuery(makeMedia({ mediaID: 4 }), "src-guid-u");
    expect(query).toBe("");
  });

  it("returns an empty string when the per-asset JSON does not exist", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");

    const query = buildFocalPointQuery(makeMedia({ mediaID: 999 }), "src-guid-u");
    expect(query).toBe("");
  });

  it("url-encodes focal values", async () => {
    const { buildFocalPointQuery } = await import("../asset-pusher");
    writeAssetJson(5, { mediaID: 5, focalX: "0.5 ", focalY: "0,6" });

    const query = buildFocalPointQuery(makeMedia({ mediaID: 5 }), "src-guid-u");
    // "0.5" after trim needs no encoding; "0,6" has an encoded comma
    expect(query).toBe("&focalX=0.5&focalY=0%2C6");
  });
});
