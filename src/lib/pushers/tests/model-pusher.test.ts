import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resetState, setState, state, initializeGuidLogger } from "core/state";
import * as stateModule from "core/state";

let tmpDir: string;

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agility-model-"));
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetState();
  setState({ rootPath: tmpDir, sourceGuid: "src-model-u", targetGuid: "tgt-model-u", token: "test-token" });
  // Mapping files are stored centrally at <rootPath>/mappings and would otherwise ACCUMULATE across
  // tests (shared tmpDir + fixed guids), leaking one test's seeded mappings into the next. Clear them
  // so each test starts from an empty mapping — required now that pushModels validates the whole
  // mapping for duplicate reference names (PROD-1492).
  fs.rmSync(path.join(tmpDir, "mappings"), { recursive: true, force: true });
  initializeGuidLogger("src-model-u", "push");
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── helpers ──────────────────────────────────────────────────────────────────

let modelCounter = 0;

function makeModel(overrides: Record<string, any> = {}): any {
  modelCounter++;
  return {
    id: modelCounter,
    referenceName: `model-${modelCounter}`,
    displayName: `Model ${modelCounter}`,
    lastModifiedDate: new Date(2020, 0, 1).toISOString(),
    fields: [],
    ...overrides,
  };
}

function makeApiClient(saveModelImpl?: jest.Mock, getContentModulesImpl?: jest.Mock): any {
  return {
    modelMethods: {
      saveModel: saveModelImpl ?? jest.fn().mockResolvedValue(makeModel({ id: 999 })),
      getContentModules: getContentModulesImpl ?? jest.fn().mockResolvedValue([]),
    },
  };
}

// ─── pushModels — empty sourceData guard ──────────────────────────────────────

describe("pushModels — empty sourceData guard", () => {
  it("returns success with zeros when sourceData is empty", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());

    const { pushModels } = await import("../model-pusher");
    const result = await pushModels([], []);

    expect(result.status).toBe("success");
    expect(result.successful).toBe(0);
    expect(result.failed).toBe(0);
    expect(result.skipped).toBe(0);
  });

  it("returns success with zeros when sourceData is null", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());

    const { pushModels } = await import("../model-pusher");
    const result = await pushModels(null as any, []);

    expect(result.status).toBe("success");
    expect(result.successful).toBe(0);
  });
});

// ─── pushModels — result shape ────────────────────────────────────────────────

describe("pushModels — result shape", () => {
  it("result has status, successful, failed, skipped fields", async () => {
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());

    const { pushModels } = await import("../model-pusher");
    const result = await pushModels([], []);

    expect(result).toHaveProperty("status");
    expect(result).toHaveProperty("successful");
    expect(result).toHaveProperty("failed");
    expect(result).toHaveProperty("skipped");
  });
});

// ─── pushModels — existsInTargetWithoutMapping ────────────────────────────────

describe("pushModels — model exists in target but no mapping and is default", () => {
  it("skips model that already exists in target by referenceName but has no mapping", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const now = new Date().toISOString();
    const sourceModel = makeModel({ referenceName: "agilitycodetemplate", lastModifiedDate: now });
    const targetModel = makeModel({ id: 42, referenceName: "agilitycodetemplate", lastModifiedDate: now });

    const result = await pushModels([sourceModel], [targetModel]);

    // Should skip because it already exists in target
    expect(result.successful).toBe(0);
    expect(saveModel).not.toHaveBeenCalled();
  });
});

// ─── pushModels — shouldCreateStub path ───────────────────────────────────────

describe("pushModels — create stub path", () => {
  it("calls saveModel to create a stub when model has no mapping and does not exist in target", async () => {
    const createdStub = makeModel({ id: 777 });
    const saveModel = jest.fn().mockResolvedValue(createdStub);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ referenceName: "brand-new-model" });

    const result = await pushModels([sourceModel], []);

    // saveModel called once for the stub, then once more for updateExistingModel
    expect(saveModel).toHaveBeenCalledTimes(2);
    expect(result.successful).toBe(1);
    expect(result.failed).toBe(0);
  });

  it("counts model as failed when saveModel throws during stub creation", async () => {
    const saveModel = jest.fn().mockRejectedValue(new Error("API error"));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ referenceName: "failing-model" });

    const result = await pushModels([sourceModel], []);

    expect(result.failed).toBe(1);
    expect(result.successful).toBe(0);
  });
});

// ─── pushModels — source-side rename orphans a mapping and halts the sync (PROD-1439) ──────

describe("pushModels — source-side rename orphans a mapping and halts the sync (PROD-1439)", () => {
  it('throws "Model validation failed" (and writes nothing) when a renamed model loses its mapping to a reused-name sibling', async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");

    // Seed the mapping exactly as it looked BEFORE the rename:
    //   source model 248 ("ContactUsSendMessageForm") -> target model 118.
    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    seeder.addMapping(
      {
        id: 248,
        referenceName: "ContactUsSendMessageForm",
        lastModifiedDate: new Date(2025, 0, 1).toISOString(),
      } as any,
      {
        id: 118,
        referenceName: "ContactUsSendMessageForm",
        lastModifiedDate: new Date(2025, 0, 1).toISOString(),
      } as any
    );

    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    // On the source: model 248 was renamed to "...Legacy", and a NEW model 254 reused the old name.
    const renamedModel = makeModel({
      id: 248,
      referenceName: "ContactUsSendMessageFormLegacy",
      lastModifiedDate: new Date(2025, 11, 4).toISOString(),
    });
    const reusedNameModel = makeModel({
      id: 254,
      referenceName: "ContactUsSendMessageForm",
      lastModifiedDate: new Date(2025, 11, 4).toISOString(),
    });
    // Target still only has the original "ContactUsSendMessageForm" (id 118), no "...Legacy".
    const targetModel = makeModel({
      id: 118,
      referenceName: "ContactUsSendMessageForm",
      lastModifiedDate: new Date(2025, 0, 1).toISOString(),
    });

    // 248 is classified for update; processing the reused-name sibling reassigns (steals) the
    // shared target-118 mapping, leaving 248 with no mapping. The integrity gate must detect this
    // and stop the whole sync with a "Model validation failed" error — before any model is written.
    await expect(pushModels([renamedModel, reusedNameModel], [targetModel])).rejects.toThrow(/Model validation failed/);

    expect(saveModel).not.toHaveBeenCalled();
  });
});

// ─── pushModels — duplicate reference-name mapping halts the sync (PROD-1492) ──────

describe("pushModels — deleted-and-recreated model leaves a duplicate mapping (PROD-1492, PROD-3449 #4)", () => {
  // Seed the mapping exactly as it looks after a deleted-and-recreated source model (the PROD-1492
  // case): dead source 46 -> target 138  and  live source 48 -> target 139, same name.
  async function seedDeletedAndRecreated() {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    seeder.addMapping(
      { id: 46, referenceName: "Banner", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 138, referenceName: "Banner", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    seeder.addMapping(
      { id: 48, referenceName: "Banner", lastModifiedDate: new Date(2025, 5, 1).toISOString() } as any,
      { id: 139, referenceName: "Banner", lastModifiedDate: new Date(2025, 5, 1).toISOString() } as any
    );
    // The live model (48) still exists on the source; the dead record (46) is the stale duplicate.
    const liveModel = makeModel({ id: 48, referenceName: "Banner", lastModifiedDate: new Date(2025, 5, 1).toISOString() });
    const targetModel = makeModel({ id: 139, referenceName: "Banner", lastModifiedDate: new Date(2025, 5, 1).toISOString() });
    return { liveModel, targetModel };
  }

  async function mappedSourceIDs(): Promise<number[]> {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    return new ModelMapper(state.sourceGuid, state.targetGuid)
      .loadMapping()
      .map((m: any) => m.sourceID)
      .sort((a: number, b: number) => a - b);
  }

  it("PROD-3449 #4: an unscoped run removes the dead record and continues", async () => {
    const { liveModel, targetModel } = await seedDeletedAndRecreated();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());
    const { pushModels } = await import("../model-pusher");

    await expect(pushModels([liveModel], [targetModel])).resolves.toEqual(expect.objectContaining({ status: "success" }));
    expect(await mappedSourceIDs()).toEqual([48]);
  });

  it('a scoped run (--models) still throws "Model validation failed" and writes nothing', async () => {
    const { liveModel, targetModel } = await seedDeletedAndRecreated();
    setState({ models: "Banner" } as any);
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    // Out of scope looks the same as deleted, so the gate can't prune and must stop the sync.
    await expect(pushModels([liveModel], [targetModel])).rejects.toThrow(/Model validation failed/);
    expect(saveModel).not.toHaveBeenCalled();
    expect(await mappedSourceIDs()).toEqual([46, 48]);
  });

  it("preflight reports the removal but leaves the mapping file alone", async () => {
    const { liveModel, targetModel } = await seedDeletedAndRecreated();
    setState({ preflight: true } as any);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());
    const { pushModels } = await import("../model-pusher");

    await expect(pushModels([liveModel], [targetModel])).resolves.toEqual(expect.objectContaining({ status: "success" }));
    expect(await mappedSourceIDs()).toEqual([46, 48]);
  });

  it("does NOT halt when both duplicate records are for a model deleted outright (neither source ID is live)", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");

    // Real 63b1dc5d-us2 -> 95bfb840-us2 shape: two case-only "changelog" records, BOTH stale —
    //   ChangeLog source 110 -> target 18  and  Changelog source 117 -> target 24.
    // Neither source model exists in the current pull anymore (the model was fully deleted), so this
    // is stale mapping residue, not a delete-and-recreate. The gate must NOT halt the sync over it.
    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    seeder.addMapping(
      { id: 110, referenceName: "ChangeLog", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 18, referenceName: "ChangeLog", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    seeder.addMapping(
      { id: 117, referenceName: "Changelog", lastModifiedDate: new Date(2025, 1, 1).toISOString() } as any,
      { id: 24, referenceName: "Changelog", lastModifiedDate: new Date(2025, 1, 1).toISOString() } as any
    );

    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    // The push carries only a live, unrelated model — neither 110 nor 117 is present.
    const liveModel = makeModel({
      id: 55,
      referenceName: "FooterLinks",
      lastModifiedDate: new Date(2025, 5, 1).toISOString(),
    });

    // Must resolve (not throw): the dead-duplicate is logged and ignored, sync continues.
    await expect(pushModels([liveModel], [])).resolves.toEqual(
      expect.objectContaining({ status: "success" })
    );
  });
});

// ─── PROD-2211: honest failure reporting ──────────────────────────────────────

describe("pushModels — failed update is reported as failed, not success (PROD-2211)", () => {
  it("counts a model whose field-update genuinely fails as failed", async () => {
    // Stub create succeeds; the follow-up field update is rejected (e.g. 404). Must be a failure.
    const saveModel = jest
      .fn()
      .mockResolvedValueOnce(makeModel({ id: 55, referenceName: "FooterLinks" }))
      .mockRejectedValue(new Error("Unable to save the model."));
    // Re-query returns the stub (0 fields) — does NOT match the source field count, so no recovery.
    const getContentModules = jest
      .fn()
      .mockResolvedValue([makeModel({ id: 55, referenceName: "FooterLinks", fields: [] })]);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel, getContentModules));

    const { pushModels } = await import("../model-pusher");
    const sourceModel = makeModel({
      id: 410,
      referenceName: "FooterLinks",
      contentDefinitionTypeID: 1,
      fields: [{ name: "a" }, { name: "b" }],
    });

    const result = await pushModels([sourceModel], []);

    expect(result.failed).toBe(1);
    expect(result.successful).toBe(0);
    expect(result.failureDetails?.some((f) => f.name === "FooterLinks")).toBe(true);
  });
});

// ─── PROD-2211: false-negative create recovery ────────────────────────────────

describe("pushModels — false-negative create recovery (PROD-2211)", () => {
  it("recovers as success + writes a mapping when the create throws but the model exists on target", async () => {
    const sourceModel = makeModel({ id: 700, referenceName: "RetailerLocatorSearchPanel", contentDefinitionTypeID: 1 });
    // Stub create rejects (false-negative); the follow-up update then succeeds normally.
    const saveModel = jest
      .fn()
      .mockRejectedValueOnce(new Error("socket hang up"))
      .mockResolvedValue(makeModel({ id: 8, referenceName: "RetailerLocatorSearchPanel" }));
    const getContentModules = jest
      .fn()
      .mockResolvedValue([
        makeModel({ id: 8, referenceName: "RetailerLocatorSearchPanel", contentDefinitionTypeID: 1 }),
      ]);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel, getContentModules));

    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const { pushModels } = await import("../model-pusher");

    const result = await pushModels([sourceModel], []);

    expect(getContentModules).toHaveBeenCalled();
    expect(result.failed).toBe(0);
    expect(result.successful).toBe(1);
    const mapper = new ModelMapper(state.sourceGuid, state.targetGuid);
    expect(mapper.getModelMappingByID(700, "source")?.targetID).toBe(8);
  });

  it("stays failed when the create throws and only a different-typed same-name model exists", async () => {
    const sourceModule = makeModel({ id: 800, referenceName: "PromoBanner", contentDefinitionTypeID: 2 });
    const saveModel = jest.fn().mockRejectedValue(new Error("Unable to save the model."));
    // Only a same-name Content List (type 1) exists — not a match for the Module (type 2).
    const getContentModules = jest
      .fn()
      .mockResolvedValue([makeModel({ id: 9, referenceName: "PromoBanner", contentDefinitionTypeID: 1 })]);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel, getContentModules));

    const { pushModels } = await import("../model-pusher");
    const result = await pushModels([sourceModule], []);

    expect(result.failed).toBe(1);
    expect(result.successful).toBe(0);
  });

  it("recovers a failed UPDATE when the saved field set matches the source", async () => {
    // Mapping exists (model already on target); the update throws but the fields were persisted.
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    seeder.addMapping(
      { id: 300, referenceName: "Header", lastModifiedDate: new Date(2024, 0, 1).toISOString() } as any,
      { id: 30, referenceName: "Header", lastModifiedDate: new Date(2024, 0, 1).toISOString() } as any
    );

    const saveModel = jest.fn().mockRejectedValue(new Error("Unable to save the model."));
    // Re-query shows the target now has the same field count as the source → recovered.
    const getContentModules = jest
      .fn()
      .mockResolvedValue([makeModel({ id: 30, referenceName: "Header", fields: [{ name: "x" }, { name: "y" }] })]);
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel, getContentModules));

    const { pushModels } = await import("../model-pusher");
    const sourceModel = makeModel({
      id: 300,
      referenceName: "Header",
      lastModifiedDate: new Date(2025, 0, 1).toISOString(), // newer than mapping → triggers update
      fields: [{ name: "x" }, { name: "y" }],
    });

    const targetModel = makeModel({
      id: 30,
      referenceName: "Header",
      lastModifiedDate: new Date(2024, 0, 1).toISOString(),
    });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(result.successful).toBe(1);
    expect(result.failed).toBe(0);
  });
});

// ─── PROD-2211: adopt existing target model without a mapping ─────────────────

describe("pushModels — exists in target without mapping, non-default (PROD-2211)", () => {
  it("writes a mapping row and skips instead of silently dropping the model", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ id: 501, referenceName: "Header", contentDefinitionTypeID: 1 });
    const targetModel = makeModel({ id: 10, referenceName: "Header", contentDefinitionTypeID: 1 });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);

    const mapper = new ModelMapper(state.sourceGuid, state.targetGuid);
    expect(mapper.getModelMappingByID(501, "source")?.targetID).toBe(10);
  });

  it("does NOT adopt a same-name target model of a different type; flags it as a cross-kind collision (type-blind lookup + PROD-2315)", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ id: 600, referenceName: "PromoBanner", contentDefinitionTypeID: 2 });
    const targetContentList = makeModel({ id: 9, referenceName: "PromoBanner", contentDefinitionTypeID: 1 });

    const result = await pushModels([sourceModel], [targetContentList]);

    // Not adopted (types differ), and — PROD-2315 — no longer blindly created: recognized as a
    // forbidden cross-kind reference-name collision and failed with an actionable message rather
    // than attempting a create that is guaranteed to 409.
    expect(saveModel).not.toHaveBeenCalled();
    expect(result.failed).toBe(1);
    expect(result.skipped).toBe(0);
  });
});

// ─── PROD-2250: mapped-before-unmapped model processing order ────────────────

describe("pushModels — mapped-before-unmapped ordering (PROD-2250)", () => {
  // Spies on ModelMapper#getModelMappingByID so we can observe the ORDER source
  // models are walked through the main categorization loop, without depending
  // on which downstream branch (create/update/skip) each model takes.
  function spyOnSourceMappingLookupOrder(ModelMapperClass: any): number[] {
    const callOrder: number[] = [];
    const original = ModelMapperClass.prototype.getModelMappingByID;
    jest.spyOn(ModelMapperClass.prototype, "getModelMappingByID").mockImplementation(function (
      this: any,
      id: number,
      type: "source" | "target"
    ) {
      if (type === "source") callOrder.push(id);
      return original.call(this, id, type);
    });
    return callOrder;
  }

  // Unique target IDs per saveModel call avoid mapping-row collisions — both
  // within a single run and across the tests in this describe block, since the
  // mapping file persists on disk for the shared source/target GUID pair until
  // afterAll removes tmpDir. Counter is shared (not reset per test) on purpose.
  let uniqueTargetIdCounter = 90000;
  function makeUniqueSaveModel() {
    return jest
      .fn()
      .mockImplementation(async (payload: any) =>
        makeModel({ id: ++uniqueTargetIdCounter, referenceName: payload.referenceName })
      );
  }

  it("processes already-mapped source models before brand-new unmapped ones", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");

    const fixedDateB = new Date(2024, 0, 1).toISOString();
    const fixedDateD = new Date(2024, 5, 1).toISOString();

    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    const sourceB = makeModel({ id: 102, referenceName: "ModelB-Mapped", lastModifiedDate: fixedDateB });
    const targetB = makeModel({ id: 1020, referenceName: "ModelB-Mapped", lastModifiedDate: fixedDateB });
    seeder.addMapping(sourceB, targetB);
    const sourceD = makeModel({ id: 104, referenceName: "ModelD-Mapped", lastModifiedDate: fixedDateD });
    const targetD = makeModel({ id: 1040, referenceName: "ModelD-Mapped", lastModifiedDate: fixedDateD });
    seeder.addMapping(sourceD, targetD);

    const modelA = makeModel({ id: 101, referenceName: "ModelA-Unmapped" });
    const modelC = makeModel({ id: 103, referenceName: "ModelC-Unmapped" });

    const saveModel = makeUniqueSaveModel();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const callOrder = spyOnSourceMappingLookupOrder(ModelMapper);

    const { pushModels } = await import("../model-pusher");
    // Interleaved input: unmapped, mapped, unmapped, mapped.
    await pushModels([modelA, sourceB, modelC, sourceD], [targetB, targetD]);

    // The first 4 calls are the partition pass (walks input order); the last 4
    // are the main categorization loop, which walks the reordered list —
    // already-mapped models first, then the unmapped ones.
    expect(callOrder).toHaveLength(8);
    expect(callOrder.slice(0, 4)).toEqual([101, 102, 103, 104]);
    expect(callOrder.slice(-4)).toEqual([102, 104, 101, 103]);
  });

  it("preserves each group's original relative order when multiple models share mapped/unmapped status", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");

    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    // Intentionally descending / non-sorted IDs so preserved order can't be mistaken for a sort.
    const mappedSources = [402, 401, 400].map((id) =>
      makeModel({ id, referenceName: `Mapped-${id}`, lastModifiedDate: new Date(2024, 0, 1).toISOString() })
    );
    const mappedTargets = mappedSources.map((s) =>
      makeModel({ id: s.id * 10, referenceName: s.referenceName, lastModifiedDate: s.lastModifiedDate })
    );
    mappedSources.forEach((s, i) => seeder.addMapping(s, mappedTargets[i]));

    const unmappedSources = [301, 305, 309].map((id) => makeModel({ id, referenceName: `Unmapped-${id}` }));

    const sourceData = [
      unmappedSources[0],
      mappedSources[0],
      unmappedSources[1],
      mappedSources[1],
      unmappedSources[2],
      mappedSources[2],
    ];

    const saveModel = makeUniqueSaveModel();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const callOrder = spyOnSourceMappingLookupOrder(ModelMapper);

    const { pushModels } = await import("../model-pusher");
    await pushModels(sourceData, mappedTargets);

    expect(callOrder.slice(-6)).toEqual([402, 401, 400, 301, 305, 309]);
  });

  it("leaves processing order unchanged on a clean run with no existing mappings", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");

    const sourceData = [11, 12, 13, 14].map((id) => makeModel({ id, referenceName: `Clean-${id}` }));

    const saveModel = makeUniqueSaveModel();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const callOrder = spyOnSourceMappingLookupOrder(ModelMapper);

    const { pushModels } = await import("../model-pusher");
    const result = await pushModels(sourceData, []);

    // No existingMappedModels group; ordering and outcome match a plain input-order run.
    expect(callOrder.slice(-4)).toEqual([11, 12, 13, 14]);
    expect(result.failed).toBe(0);
    expect(result.skipped).toBe(0);
    expect(result.successful).toBe(4);
  });
});

// ─── pushModels — cross-kind reference-name collision (PROD-2315) ──────────────

describe("pushModels — cross-kind reference-name collision (PROD-2315)", () => {
  it("fails a same-name model of a different kind with an actionable message instead of creating it", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    // Source LinkCard is a component (type 2); target LinkCard is a content model (type 1).
    const sourceModel = makeModel({ referenceName: "LinkCard", contentDefinitionTypeID: 2 });
    const targetModel = makeModel({ id: 500, referenceName: "LinkCard", contentDefinitionTypeID: 1 });

    const result = await pushModels([sourceModel], [targetModel]);

    // Guaranteed-409 create is never attempted…
    expect(saveModel).not.toHaveBeenCalled();
    // …and it is reported as a failure with an actionable message.
    expect(result.failed).toBe(1);
    expect(result.successful).toBe(0);
    expect(result.failureDetails).toHaveLength(1);
    expect(result.failureDetails![0].name).toBe("LinkCard");
    expect(result.failureDetails![0].error).toMatch(/component model on the source/);
    expect(result.failureDetails![0].error).toMatch(/content model with that reference name already exists/);
  });

  it("PROD-3449 #3: says to run the sync again when the target model in the way is being renamed by this run", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    // Source content model 103 was renamed LinkCard -> LinkCardLegacy; target 500 still has the old
    // name. The source now has a new component model called LinkCard.
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 103, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 500, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());
    const { pushModels } = await import("../model-pusher");

    const renamed = makeModel({ id: 103, referenceName: "LinkCardLegacy", contentDefinitionTypeID: 1, lastModifiedDate: new Date(2026, 0, 1).toISOString() });
    const newComponent = makeModel({ id: 292, referenceName: "LinkCard", contentDefinitionTypeID: 2 });
    const target = makeModel({ id: 500, referenceName: "LinkCard", contentDefinitionTypeID: 1 });

    const result = await pushModels([renamed, newComponent], [target]);

    const detail = result.failureDetails!.find((f) => f.name === "LinkCard");
    expect(detail!.error).toBe(
      'Model "LinkCard" can\'t be created yet: the target\'s content model with that reference name is mapped to ' +
        'source model "LinkCardLegacy", which this run renamed. Run the sync again to create it.'
    );
  });

  it("PROD-3449 #3: keeps the rename-or-remove advice when the blocking model's rename failed", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 103, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 500, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    const saveModel = jest.fn().mockRejectedValue(new Error("Unable to save the model."));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const renamed = makeModel({ id: 103, referenceName: "LinkCardLegacy", contentDefinitionTypeID: 1, lastModifiedDate: new Date(2026, 0, 1).toISOString() });
    const newComponent = makeModel({ id: 292, referenceName: "LinkCard", contentDefinitionTypeID: 2 });
    const target = makeModel({ id: 500, referenceName: "LinkCard", contentDefinitionTypeID: 1 });

    const result = await pushModels([renamed, newComponent], [target]);

    const detail = result.failureDetails!.find((f) => f.name === "LinkCard");
    expect(detail!.error).toMatch(/rename one of them \(or remove the target model\), then re-sync/);
    expect(detail!.error).not.toMatch(/Run the sync again/);
  });

  it("PROD-3449 #3: keeps the old advice when the blocking model isn't renamed this run (unchanged source)", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 103, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 500, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());
    const { pushModels } = await import("../model-pusher");

    // Source date older than the mapping: the sync sees no source change and doesn't rename target 500.
    const result = await pushModels(
      [
        makeModel({ id: 103, referenceName: "LinkCardLegacy", contentDefinitionTypeID: 1, lastModifiedDate: new Date(2020, 0, 1).toISOString() }),
        makeModel({ id: 292, referenceName: "LinkCard", contentDefinitionTypeID: 2 }),
      ],
      [makeModel({ id: 500, referenceName: "LinkCard", contentDefinitionTypeID: 1 })]
    );

    const detail = result.failureDetails!.find((f) => f.name === "LinkCard");
    expect(detail!.error).toMatch(/rename one of them \(or remove the target model\), then re-sync/);
  });

  it("PROD-3449 #3: in preflight, says a real sync renames it", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 103, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 500, referenceName: "LinkCard", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    setState({ preflight: true } as any);
    const { preflightReport } = await import("lib/preflight/preflight-report");
    preflightReport.reset();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient());
    const { pushModels } = await import("../model-pusher");

    await pushModels(
      [
        makeModel({ id: 103, referenceName: "LinkCardLegacy", contentDefinitionTypeID: 1, lastModifiedDate: new Date(2026, 0, 1).toISOString() }),
        makeModel({ id: 292, referenceName: "LinkCard", contentDefinitionTypeID: 2 }),
      ],
      [makeModel({ id: 500, referenceName: "LinkCard", contentDefinitionTypeID: 1 })]
    );

    expect(preflightReport.renderTable()).toContain('"LinkCardLegacy", which a real sync renames. Run the sync again');
  });

  it("labels a List-type (contentDefinitionTypeID 0) collision as \"content\", not \"type 0\" (PROD-2315 wording)", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    // Source LinkCard is a List-backed content model (type 0) — the common case for real
    // container-backed models — colliding with a component (type 2) on the target.
    const sourceModel = makeModel({ referenceName: "LinkCard", contentDefinitionTypeID: 0 });
    const targetModel = makeModel({ id: 504, referenceName: "LinkCard", contentDefinitionTypeID: 2 });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(result.failureDetails).toHaveLength(1);
    expect(result.failureDetails![0].error).toMatch(/is a content model on the source/);
    expect(result.failureDetails![0].error).not.toMatch(/type 0/);
  });

  it("does NOT flag a same-name model when the kinds are unknown (falls back to adopt-by-reference)", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    // Neither side has contentDefinitionTypeID → modelTypeMatches() is true → adopt, not a collision.
    const now = new Date().toISOString();
    const sourceModel = makeModel({ referenceName: "AmbiguousKind", lastModifiedDate: now });
    const targetModel = makeModel({ id: 501, referenceName: "AmbiguousKind", lastModifiedDate: now });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(saveModel).not.toHaveBeenCalled(); // adopted, not created
    expect(result.failed).toBe(0);
  });

  it("does NOT flag a same-name same-kind model (still adopts by reference, PROD-2211)", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const now = new Date().toISOString();
    const sourceModel = makeModel({ referenceName: "SameKind", contentDefinitionTypeID: 1, lastModifiedDate: now });
    const targetModel = makeModel({ id: 502, referenceName: "SameKind", contentDefinitionTypeID: 1, lastModifiedDate: now });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.failed).toBe(0);
  });

  it("previews the collision as a conflict under --preflight without calling saveModel", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    state.preflight = true;

    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ referenceName: "LinkCard", contentDefinitionTypeID: 2 });
    const targetModel = makeModel({ id: 503, referenceName: "LinkCard", contentDefinitionTypeID: 1 });

    const result = await pushModels([sourceModel], [targetModel]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.status).toBe("success"); // preflight is a dry run
  });
});

// ─── pushModels — create failure surfaces the server error (PROD-2315) ─────────

describe("pushModels — create failure surfaces the server error (PROD-2315)", () => {
  it("includes the server error message in failureDetails when a create fails", async () => {
    const saveModel = jest
      .fn()
      .mockRejectedValue(new Error("A content model with the reference name 'Foo' already exists."));
    // getContentModules returns [] (default) so findTargetModelAfterSave finds no recovery.
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");

    const sourceModel = makeModel({ referenceName: "Foo" });

    const result = await pushModels([sourceModel], []);

    expect(result.failed).toBe(1);
    expect(result.failureDetails).toHaveLength(1);
    expect(result.failureDetails![0].error).toMatch(/A content model with the reference name 'Foo' already exists\./);
  });
});

// ─── PROD-2603: mapping points at a target model that no longer exists ─────────

describe("pushModels — stale mapping to a deleted target model (PROD-2603)", () => {
  async function seedStaleMapping() {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const seeder = new ModelMapper(state.sourceGuid, state.targetGuid);
    seeder.addMapping(
      { id: 37, referenceName: "checkYourTicket", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any,
      { id: 133, referenceName: "checkYourTicket", lastModifiedDate: new Date(2025, 0, 1).toISOString() } as any
    );
    return makeModel({
      id: 37,
      referenceName: "checkYourTicket",
      lastModifiedDate: new Date(2025, 6, 1).toISOString(),
      fields: [{ name: "a" }],
    });
  }

  it("skips with a conflict-style warning and does not call saveModel when overwrite is off", async () => {
    const sourceModel = await seedStaleMapping();
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 999 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    // target data does not contain model 133 any more
    const result = await pushModels([sourceModel], []);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(result.successful).toBe(0);
    expect(result.failed).toBe(0);
  });

  it("reports it as a conflict under --preflight", async () => {
    const sourceModel = await seedStaleMapping();
    setState({ preflight: true });
    const { preflightReport } = await import("lib/preflight/preflight-report");
    preflightReport.reset();
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    await pushModels([sourceModel], []);

    expect(saveModel).not.toHaveBeenCalled();
    expect(preflightReport.hasConflicts()).toBe(true);
    const entry = preflightReport.getEntries().find((e) => e.name === "checkYourTicket");
    expect(entry?.action).toBe("conflict");
    expect(entry?.detail).toMatch(/no longer exists on the target/);
  });

  it("recreates the model and repoints the mapping when overwrite is on", async () => {
    const sourceModel = await seedStaleMapping();
    setState({ overwrite: true });
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 500, referenceName: "checkYourTicket" }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const result = await pushModels([sourceModel], []);

    // first call is the stub create (id: 0), not an update against the dead ID 133
    expect(saveModel).toHaveBeenCalled();
    expect(saveModel.mock.calls[0][0].id).toBe(0);
    expect(saveModel.mock.calls.some((c) => c[0].id === 133)).toBe(false);
    expect(result.successful).toBe(1);
    expect(result.failed).toBe(0);

    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const mapper = new ModelMapper(state.sourceGuid, state.targetGuid);
    const record = mapper.getModelMappingByID(37, "source")!;
    expect(record.targetID).toBe(500);
    expect(mapper.getModelMappingByID(133, "target")).toBeNull();
  });
});

// ─── PROD-2604: source-change detection and structural guard ──────────────────

describe("modelStructureMatches (PROD-2604)", () => {
  function field(overrides: Record<string, any> = {}): any {
    return {
      name: "Title",
      label: "Title",
      type: "Text",
      labelHelpDescription: "",
      itemOrder: 0,
      designerOnly: false,
      isDataField: true,
      editable: true,
      hiddenField: false,
      fieldID: "aaaa-1111",
      description: "",
      settings: { Required: "True", Length: "100", Unique: "False" },
      ...overrides,
    };
  }

  it("ignores per-instance ids, fieldIDs and dates", async () => {
    const { modelStructureMatches } = await import("../model-pusher");
    const src = makeModel({ id: 151, referenceName: "SocialLinks", lastModifiedDate: "2026-09-22T16:45:25.413", fields: [field()] });
    const tgt = makeModel({ id: 56, referenceName: "SocialLinks", displayName: src.displayName, lastModifiedDate: "2026-06-17T09:49:47.407", fields: [field({ fieldID: "bbbb-2222" })] });
    expect(modelStructureMatches(src, tgt)).toBe(true);
  });

  it("treats null, undefined and empty-string descriptions as equal", async () => {
    const { modelStructureMatches } = await import("../model-pusher");
    const src = makeModel({ referenceName: "M", description: null, fields: [field({ description: undefined })] });
    const tgt = makeModel({ referenceName: "M", displayName: src.displayName, description: "", fields: [field({ description: "" })] });
    expect(modelStructureMatches(src, tgt)).toBe(true);
  });

  it("detects a changed field label, a changed setting, a changed field count and a renamed model", async () => {
    const { modelStructureMatches } = await import("../model-pusher");
    const base = () => makeModel({ referenceName: "M", displayName: "M", fields: [field()] });
    expect(modelStructureMatches(base(), { ...base(), fields: [field({ label: "Headline" })] })).toBe(false);
    expect(modelStructureMatches(base(), { ...base(), fields: [field({ settings: { Required: "False", Length: "100", Unique: "False" } })] })).toBe(false);
    expect(modelStructureMatches(base(), { ...base(), fields: [field(), field({ name: "Extra" })] })).toBe(false);
    expect(modelStructureMatches(base(), { ...base(), referenceName: "Renamed" })).toBe(false);
  });

  it("ignores the per-instance PhotoGalleryID setting", async () => {
    const { modelStructureMatches } = await import("../model-pusher");
    const src = makeModel({ referenceName: "G", displayName: "G", fields: [field({ type: "PhotoGallery", settings: { PhotoGalleryID: "12" } })] });
    const tgt = makeModel({ referenceName: "G", displayName: "G", fields: [field({ type: "PhotoGallery", settings: { PhotoGalleryID: "99" } })] });
    expect(modelStructureMatches(src, tgt)).toBe(true);
  });
});

describe("pushModels — alternating-direction ping-pong (PROD-2604)", () => {
  const JAN = new Date(2025, 0, 1).toISOString();
  const JUN = new Date(2025, 5, 1).toISOString();
  const SEP = new Date(2025, 8, 1).toISOString();

  function fields(label = "Title") {
    return [{ name: "Title", label, type: "Text", itemOrder: 0, settings: { Required: "True" } }];
  }

  async function seed(sourceDate: string, targetDate: string) {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 1, referenceName: "Article", lastModifiedDate: sourceDate } as any,
      { id: 10, referenceName: "Article", lastModifiedDate: targetDate } as any
    );
  }

  it("skips an unchanged source model even though the target was stamped newer by the previous sync", async () => {
    // After a forward sync the written side carries the newer date, and the mapping recorded both
    // dates as they stand. Seen from the other direction (mapping transposed) the source is the
    // newer side: the old code read "source newer than target" as a change and rewrote every model.
    await seed(JUN, JAN);
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: JUN, fields: fields() });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: JAN, fields: fields("Headline") });
    // structure deliberately differs so only the date logic decides
    const result = await pushModels([source], [target]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(result.successful).toBe(0);
  });

  it("still updates when the source really changed since the mapping was written", async () => {
    await seed(JAN, JAN);
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 10, referenceName: "Article", lastModifiedDate: SEP }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: JUN, fields: fields("Headline") });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: JAN, fields: fields() });
    const result = await pushModels([source], [target]);

    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(saveModel.mock.calls[0][0].id).toBe(10);
    expect(result.successful).toBe(1);
  });

  it("falls back to the old source-vs-target comparison for a mapping record without sourceLastModifiedDate", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const mapper = new ModelMapper(state.sourceGuid, state.targetGuid);
    mapper.addMapping(
      { id: 1, referenceName: "Article", lastModifiedDate: JAN } as any,
      { id: 10, referenceName: "Article", lastModifiedDate: JAN } as any
    );
    // simulate a record written by an older CLI: no source date column
    const record = mapper.getModelMappingByID(1, "source")!;
    delete (record as any).sourceLastModifiedDate;
    mapper.saveMapping();

    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 10, referenceName: "Article", lastModifiedDate: SEP }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: JUN, fields: fields("Headline") });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: JAN, fields: fields() });
    const result = await pushModels([source], [target]);

    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(result.successful).toBe(1);
  });

  it("skips a structurally identical model whatever the dates say, and refreshes the mapping dates", async () => {
    // dates say: source newer than recorded AND target newer than recorded -> used to be a conflict
    await seed(JAN, JAN);
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: JUN, fields: fields() });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: SEP, fields: fields() });
    const result = await pushModels([source], [target]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(result.failed).toBe(0);

    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const record = new ModelMapper(state.sourceGuid, state.targetGuid).getModelMappingByID(1, "source")!;
    expect(record.sourceLastModifiedDate).toBe(JUN);
    expect(record.targetLastModifiedDate).toBe(SEP);
  });

  it("reports the identical-structure case as a skip (not a conflict) under --preflight and writes nothing", async () => {
    await seed(JAN, JAN);
    setState({ preflight: true });
    const { preflightReport } = await import("lib/preflight/preflight-report");
    preflightReport.reset();
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: JUN, fields: fields() });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: SEP, fields: fields() });
    await pushModels([source], [target]);

    expect(saveModel).not.toHaveBeenCalled();
    const entry = preflightReport.getEntries().find((e) => e.name === "Article");
    expect(entry?.action).toBe("skip");
    expect(preflightReport.hasConflicts()).toBe(false);
    // mapping dates untouched in preflight
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const record = new ModelMapper(state.sourceGuid, state.targetGuid).getModelMappingByID(1, "source")!;
    expect(record.sourceLastModifiedDate).toBe(JAN);
  });
});

// ─── target-only model change is kept with a warning ──────────────────────────

describe("pushModels — mapped model changed on the target", () => {
  const JAN = new Date(2025, 0, 1).toISOString();
  const JUN = new Date(2025, 5, 1).toISOString();
  const SEP = new Date(2025, 8, 1).toISOString();

  function fields(label: string) {
    return [{ name: "Title", label, type: "Text", itemOrder: 0, settings: { Required: "True" } }];
  }

  async function run(sourceDate: string, opts: { overwrite?: boolean; preflight?: boolean } = {}) {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 1, referenceName: "Article", lastModifiedDate: JAN } as any,
      { id: 10, referenceName: "Article", lastModifiedDate: JAN } as any
    );
    setState({ overwrite: !!opts.overwrite, preflight: !!opts.preflight });
    const { keptTargetChanges } = await import("../kept-target-changes");
    const { preflightReport } = await import("lib/preflight/preflight-report");
    keptTargetChanges.reset();
    preflightReport.reset();
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 10, referenceName: "Article", lastModifiedDate: SEP }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Article", displayName: "Article", lastModifiedDate: sourceDate, fields: fields("Headline") });
    const target = makeModel({ id: 10, referenceName: "Article", displayName: "Article", lastModifiedDate: SEP, fields: fields("Title") });
    const result = await pushModels([source], [target]);
    const entry = preflightReport.getEntries().find((e) => e.name === "Article");
    return { result, saveModel, kept: keptTargetChanges, entry };
  }

  it("target-only change without --overwrite is a skip that records a kept change", async () => {
    const { result, saveModel, kept, entry } = await run(JAN, { preflight: true });

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
    expect(entry).toEqual(
      expect.objectContaining({ action: "skip", detail: expect.stringMatching(/kept the target's version/) })
    );
    expect(kept.getEntries()).toEqual([
      expect.objectContaining({ type: "model", name: "Article", sourceID: 1, targetID: 10 }),
    ]);
  });

  it("target-only change without --overwrite does not refresh the mapping", async () => {
    await run(JAN);

    const { ModelMapper } = await import("lib/mappers/model-mapper");
    const record = new ModelMapper(state.sourceGuid, state.targetGuid).getModelMappingByID(1, "source")!;
    expect(record.targetLastModifiedDate).toBe(JAN);
  });

  it("change on both sides without --overwrite is still a conflict and records nothing", async () => {
    const { saveModel, kept, entry } = await run(JUN, { preflight: true });

    expect(saveModel).not.toHaveBeenCalled();
    expect(entry?.action).toBe("conflict");
    expect(kept.hasEntries()).toBe(false);
  });

  it("target-only change with --overwrite updates the target and records nothing", async () => {
    const { result, saveModel, kept } = await run(JAN, { overwrite: true });

    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(saveModel.mock.calls[0][0].id).toBe(10);
    expect(result.successful).toBe(1);
    expect(kept.hasEntries()).toBe(false);
  });
});

// ─── PROD-2542: effective target model registry ───────────────────────────────

describe("pushModels — effective target model registry (PROD-2542)", () => {
  const requiredTitle = [{ name: "Title", type: "Text", settings: { Required: "True" } }];

  it("registers the saved model after a create + field update", async () => {
    const saved = makeModel({ id: 88, referenceName: "PromoBanner", fields: requiredTitle });
    const saveModel = jest
      .fn()
      .mockResolvedValueOnce(makeModel({ id: 88, referenceName: "PromoBanner", fields: [] })) // stub
      .mockResolvedValueOnce(saved); // field update
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");
    await pushModels([makeModel({ referenceName: "PromoBanner", fields: requiredTitle })], []);

    expect(stateModule.getSavedTargetBySourceReferenceName("model", "promobanner")).toBe(saved);
  });

  it("registers the sent payload when the save response carries no fields", async () => {
    const saveModel = jest.fn().mockResolvedValue({ id: 89, referenceName: "NoFields" });
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");
    await pushModels([makeModel({ referenceName: "NoFields", fields: requiredTitle })], []);

    const registered = stateModule.getSavedTargetBySourceReferenceName("model", "NoFields");
    expect(registered.fields).toEqual(requiredTitle);
    expect(registered.id).toBe(89);
  });

  it("registers nothing when the save fails", async () => {
    const saveModel = jest.fn().mockRejectedValue(new Error("API error"));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");
    await pushModels([makeModel({ referenceName: "Broken", fields: requiredTitle })], []);

    expect(stateModule.getSavedTargetBySourceReferenceName("model", "Broken")).toBeUndefined();
  });

  it("registers the source model for a planned create under --preflight (no saveModel)", async () => {
    setState({ preflight: true });
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));

    const { pushModels } = await import("../model-pusher");
    const source = makeModel({ referenceName: "Planned", fields: requiredTitle });
    await pushModels([source], []);

    expect(saveModel).not.toHaveBeenCalled();
    expect(stateModule.getSavedTargetBySourceReferenceName("model", "Planned")).toBe(source);
  });
});

// ─── PROD-2914: isVisible (a disabled component) belongs to the target ───────

describe("pushModels — isVisible ownership (PROD-2914)", () => {
  const JAN = new Date(2025, 0, 1).toISOString();
  const JUN = new Date(2025, 5, 1).toISOString();
  const fields = (label = "Title") => [{ name: "Title", label, type: "Text", itemOrder: 0, settings: {} }];

  /** A client whose target has model/{id}/visibility (true) or not (false). */
  function clientWithVisibility(saveModel: jest.Mock, supported: boolean) {
    const client: any = makeApiClient(saveModel);
    const probe = supported
      ? Object.assign(new Error("not found"), { statusCode: 404, responseData: "The model with ID 0 could not be located." })
      : Object.assign(new Error("not found"), { statusCode: 404, responseData: "" });
    client.modelMethods.saveModelVisibility = jest.fn().mockRejectedValue(probe);
    return client;
  }

  beforeEach(() => require("../pending-model-disables").resetVisibilitySupport());

  it("creates a disabled source model enabled, and defers disabling it until after the pages", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 777 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(clientWithVisibility(saveModel, true));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 42, referenceName: "hidden-component", isVisible: false });
    await pushModels([source], []);

    // Neither the stub nor the field update carries it (left out, the API defaults a new model to
    // enabled), so this run's page saves can place it. The availability phase disables it later.
    expect("isVisible" in saveModel.mock.calls[0][0]).toBe(false);
    expect("isVisible" in saveModel.mock.calls[1][0]).toBe(false);
    expect(stateModule.getDeferredModelDisables()).toEqual([42]);
  });

  it("creates it disabled, as before, on a target that can't change a model's visibility later", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 778 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(clientWithVisibility(saveModel, false));
    const { pushModels } = await import("../model-pusher");

    await pushModels([makeModel({ id: 45, referenceName: "hidden-on-old-api", isVisible: false })], []);

    expect(saveModel.mock.calls[0][0].isVisible).toBe(false);
    expect(stateModule.getDeferredModelDisables()).toEqual([]);
  });

  it("defers nothing for a created model that's enabled on the source", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 779 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    await pushModels([makeModel({ id: 43, referenceName: "shown-component", isVisible: true })], []);

    expect(stateModule.getDeferredModelDisables()).toEqual([]);
  });

  it("in preflight, records the deferred disable of a model it would create, and writes nothing", async () => {
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    setState({ preflight: true });
    const { pushModels } = await import("../model-pusher");

    await pushModels([makeModel({ id: 44, referenceName: "planned-hidden", isVisible: false })], []);

    expect(saveModel).not.toHaveBeenCalled();
    expect(stateModule.getDeferredModelDisables()).toEqual([44]);
  });

  it("never sends isVisible when it updates an existing model, so the target keeps its own", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 1, referenceName: "Hero", lastModifiedDate: JAN } as any,
      { id: 10, referenceName: "Hero", lastModifiedDate: JAN } as any
    );
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 10, referenceName: "Hero", lastModifiedDate: JUN }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Hero", lastModifiedDate: JUN, fields: fields("Headline"), isVisible: true });
    const target = makeModel({ id: 10, referenceName: "Hero", lastModifiedDate: JAN, fields: fields(), isVisible: false });
    const result = await pushModels([source], [target]);

    expect(result.successful).toBe(1);
    expect(saveModel).toHaveBeenCalledTimes(1);
    expect(saveModel.mock.calls[0][0].id).toBe(10);
    expect("isVisible" in saveModel.mock.calls[0][0]).toBe(false);
  });

  it("doesn't treat an isVisible difference alone as a change to push", async () => {
    const { ModelMapper } = await import("lib/mappers/model-mapper");
    new ModelMapper(state.sourceGuid, state.targetGuid).addMapping(
      { id: 1, referenceName: "Hero", lastModifiedDate: JAN } as any,
      { id: 10, referenceName: "Hero", lastModifiedDate: JAN } as any
    );
    const saveModel = jest.fn();
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const source = makeModel({ id: 1, referenceName: "Hero", displayName: "Hero", lastModifiedDate: JUN, fields: fields(), isVisible: true });
    const target = makeModel({ id: 10, referenceName: "Hero", displayName: "Hero", lastModifiedDate: JAN, fields: fields(), isVisible: false });
    const result = await pushModels([source], [target]);

    expect(saveModel).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
  });

  it("works unchanged with models pulled from an API that doesn't return isVisible", async () => {
    const saveModel = jest.fn().mockResolvedValue(makeModel({ id: 778 }));
    jest.spyOn(stateModule, "getApiClient").mockReturnValue(makeApiClient(saveModel));
    const { pushModels } = await import("../model-pusher");

    const result = await pushModels([makeModel({ referenceName: "older-api-model" })], []);

    expect(result.successful).toBe(1);
    expect("isVisible" in saveModel.mock.calls[0][0]).toBe(false);
  });
});
