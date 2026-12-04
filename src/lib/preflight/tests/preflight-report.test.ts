import { preflightReport, PreflightEntry } from "../preflight-report";
import { resetState, setState } from "core/state";

beforeEach(() => {
  resetState();
  preflightReport.reset();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── isEnabled ────────────────────────────────────────────────────────────────

describe("isEnabled", () => {
  it("returns false when state.preflight is false (default)", () => {
    expect(preflightReport.isEnabled()).toBe(false);
  });

  it("returns true when state.preflight is true", () => {
    setState({ preflight: true });
    expect(preflightReport.isEnabled()).toBe(true);
  });
});

// ─── record / getEntries ──────────────────────────────────────────────────────

describe("record", () => {
  it("is a no-op when preflight is disabled", () => {
    preflightReport.record({ phase: "Models", action: "create", name: "my-model" });
    expect(preflightReport.getEntries()).toHaveLength(0);
  });

  it("records an entry when preflight is enabled", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "my-model" });
    expect(preflightReport.getEntries()).toHaveLength(1);
  });

  it("records multiple entries in order", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "model-1" });
    preflightReport.record({ phase: "Models", action: "update", name: "model-2" });
    preflightReport.record({ phase: "Content", action: "skip", name: "content-1", locale: "en-us" });

    const entries = preflightReport.getEntries();
    expect(entries).toHaveLength(3);
    expect(entries[0].name).toBe("model-1");
    expect(entries[1].name).toBe("model-2");
    expect(entries[2].name).toBe("content-1");
  });

  it("stores all optional fields on the entry", () => {
    setState({ preflight: true });
    const entry: PreflightEntry = {
      phase: "Content",
      action: "conflict",
      name: "my-item",
      locale: "fr-ca",
      detail: "target is newer",
    };
    preflightReport.record(entry);
    const recorded = preflightReport.getEntries()[0];
    expect(recorded).toEqual(entry);
  });

  it("remains no-op across multiple calls when preflight is disabled", () => {
    for (let i = 0; i < 5; i++) {
      preflightReport.record({ phase: "Models", action: "create", name: `item-${i}` });
    }
    expect(preflightReport.getEntries()).toHaveLength(0);
  });
});

// ─── reset ────────────────────────────────────────────────────────────────────

describe("reset", () => {
  it("clears all recorded entries", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Models", action: "update", name: "m2" });

    preflightReport.reset();
    expect(preflightReport.getEntries()).toHaveLength(0);
  });

  it("can be called on an empty report without error", () => {
    expect(() => preflightReport.reset()).not.toThrow();
  });
});

// ─── hasConflicts ─────────────────────────────────────────────────────────────

describe("hasConflicts", () => {
  it("returns false when there are no entries", () => {
    setState({ preflight: true });
    expect(preflightReport.hasConflicts()).toBe(false);
  });

  it("returns false when there are entries but none are conflicts", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Models", action: "update", name: "m2" });
    preflightReport.record({ phase: "Content", action: "skip", name: "c1" });
    expect(preflightReport.hasConflicts()).toBe(false);
  });

  it("returns true when at least one entry has action=conflict", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Content", action: "conflict", name: "bad-item" });
    expect(preflightReport.hasConflicts()).toBe(true);
  });
});

// ─── getTotals ────────────────────────────────────────────────────────────────

describe("getTotals", () => {
  it("returns all-zeros totals when there are no entries", () => {
    setState({ preflight: true });
    expect(preflightReport.getTotals()).toEqual({ create: 0, update: 0, delete: 0, skip: 0, conflict: 0, invalid: 0 });
  });

  it("correctly counts each action type", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Models", action: "create", name: "m2" });
    preflightReport.record({ phase: "Content", action: "update", name: "c1" });
    preflightReport.record({ phase: "Content", action: "skip", name: "c2" });
    preflightReport.record({ phase: "Content", action: "skip", name: "c3" });
    preflightReport.record({ phase: "Pages", action: "conflict", name: "p1" });

    expect(preflightReport.getTotals()).toEqual({ create: 2, update: 1, delete: 0, skip: 2, conflict: 1, invalid: 0 });
  });

  it("counts only the actions that appear", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "update", name: "m1" });

    expect(preflightReport.getTotals()).toEqual({ create: 0, update: 1, delete: 0, skip: 0, conflict: 0, invalid: 0 });
  });
});

// ─── getPhaseSummaries ────────────────────────────────────────────────────────

describe("getPhaseSummaries", () => {
  it("returns empty array when there are no entries", () => {
    setState({ preflight: true });
    expect(preflightReport.getPhaseSummaries()).toEqual([]);
  });

  it("groups entries by phase with correct per-action counts", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Models", action: "update", name: "m2" });
    preflightReport.record({ phase: "Models", action: "create", name: "m3" });
    preflightReport.record({ phase: "Content", action: "skip", name: "c1" });

    const summaries = preflightReport.getPhaseSummaries();
    expect(summaries).toHaveLength(2);

    const modelsSummary = summaries.find((s) => s.phase === "Models");
    expect(modelsSummary).toBeDefined();
    expect(modelsSummary!.create).toBe(2);
    expect(modelsSummary!.update).toBe(1);
    expect(modelsSummary!.skip).toBe(0);
    expect(modelsSummary!.conflict).toBe(0);
    expect(modelsSummary!.entries).toHaveLength(3);

    const contentSummary = summaries.find((s) => s.phase === "Content");
    expect(contentSummary).toBeDefined();
    expect(contentSummary!.skip).toBe(1);
  });

  it("preserves first-seen phase insertion order", () => {
    setState({ preflight: true });
    // Record in a deliberate, non-alphabetical order
    preflightReport.record({ phase: "Pages", action: "create", name: "p1" });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Containers", action: "update", name: "ct1" });

    const summaries = preflightReport.getPhaseSummaries();
    expect(summaries.map((s) => s.phase)).toEqual(["Pages", "Models", "Containers"]);
  });

  it("includes each entry in the phase entries array", () => {
    setState({ preflight: true });
    const e1: PreflightEntry = { phase: "Assets", action: "skip", name: "logo.png" };
    const e2: PreflightEntry = { phase: "Assets", action: "create", name: "hero.jpg" };
    preflightReport.record(e1);
    preflightReport.record(e2);

    const summary = preflightReport.getPhaseSummaries()[0];
    expect(summary.entries).toContainEqual(e1);
    expect(summary.entries).toContainEqual(e2);
  });
});

// ─── renderTable ──────────────────────────────────────────────────────────────

describe("renderTable", () => {
  it("always contains PREFLIGHT in the header", () => {
    setState({ preflight: true });
    const output = preflightReport.renderTable();
    expect(output).toContain("PREFLIGHT");
  });

  it("includes phase names when entries have been recorded", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Content", action: "update", name: "c1" });

    const output = preflightReport.renderTable();
    expect(output).toContain("Models");
    expect(output).toContain("Content");
  });

  it("includes item names in the output", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "unique-model-name" });

    const output = preflightReport.renderTable();
    expect(output).toContain("unique-model-name");
  });

  it("includes a conflict warning when conflicts exist", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Content", action: "conflict", name: "conflicted-item" });

    const output = preflightReport.renderTable();
    expect(output).toContain("Conflicts detected");
  });

  it("does NOT include conflict warning when there are no conflicts", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Content", action: "skip", name: "c1" });

    const output = preflightReport.renderTable();
    expect(output).not.toContain("Conflicts detected");
  });

  it("indicates nothing to do when there are no entries", () => {
    setState({ preflight: true });
    const output = preflightReport.renderTable();
    expect(output).toContain("Nothing to do");
  });

  it("includes count totals in the footer", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });
    preflightReport.record({ phase: "Models", action: "update", name: "m2" });

    const output = preflightReport.renderTable();
    expect(output).toContain("TOTAL");
  });
});

// ─── print ────────────────────────────────────────────────────────────────────

describe("print", () => {
  it("outputs the rendered table", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Models", action: "create", name: "m1" });

    preflightReport.print();

    const allOutput = (console.log as jest.Mock).mock.calls.flat().join("\n");
    expect(allOutput).toContain("PREFLIGHT");
    expect(allOutput).toContain("TOTAL");
  });
});

// ─── toJSON (--jsonSummary) ───────────────────────────────────────────────────

describe("toJSON", () => {
  function recordAll(entries: PreflightEntry[]) {
    setState({ preflight: true });
    entries.forEach((e) => preflightReport.record(e));
  }

  it("mirrors the totals the table renders", () => {
    recordAll([
      { phase: "Models", action: "create", name: "Hero" },
      { phase: "Models", action: "update", name: "Footer" },
      { phase: "Content", action: "skip", name: "Post 1" },
      { phase: "Content", action: "conflict", name: "Post 2" },
    ]);

    const json = preflightReport.toJSON();

    expect(json.totals).toEqual({ create: 1, update: 1, delete: 0, skip: 1, conflict: 1, invalid: 0 });
    expect(json.hasConflicts).toBe(true);
  });

  it("groups counts per phase, preserving first-seen order", () => {
    recordAll([
      { phase: "Models", action: "create", name: "A" },
      { phase: "Containers", action: "create", name: "B" },
      { phase: "Models", action: "create", name: "C" },
    ]);

    const json = preflightReport.toJSON();

    expect(json.phases.map((p) => p.phase)).toEqual(["Models", "Containers"]);
    expect(json.phases[0]).toEqual({ phase: "Models", create: 2, update: 0, delete: 0, skip: 0, conflict: 0, invalid: 0 });
  });

  it("carries every entry through, with locale and detail intact", () => {
    recordAll([
      { phase: "Content", action: "conflict", name: "Post", locale: "en-us", detail: "target changed" },
    ]);

    expect(preflightReport.toJSON().entries).toEqual([
      { phase: "Content", action: "conflict", name: "Post", locale: "en-us", detail: "target changed" },
    ]);
  });

  it("reports an empty plan rather than nothing when preflight ran and planned no actions", () => {
    // The caller writes `null` when preflight never ran, so an empty-but-present object is how
    // "predicted nothing" is distinguished from "never predicted".
    setState({ preflight: true });

    const json = preflightReport.toJSON();

    expect(json.totals).toEqual({ create: 0, update: 0, delete: 0, skip: 0, conflict: 0, invalid: 0 });
    expect(json.hasConflicts).toBe(false);
    expect(json.phases).toEqual([]);
    expect(json.entries).toEqual([]);
  });

  it("is JSON-serializable", () => {
    recordAll([{ phase: "Models", action: "create", name: "Hero" }]);
    const json = preflightReport.toJSON();
    expect(JSON.parse(JSON.stringify(json))).toEqual(json);
  });
});

// ─── page-scoped runs (PROD-2546) ──────────────────────────────────────────

describe("renderTable — --pages scope", () => {
  it("says which pages the run was scoped to", () => {
    setState({ preflight: true, pages: "/my-lottery,/promos" });
    expect(preflightReport.renderTable()).toContain("Scoped to --pages: /my-lottery,/promos");
  });

  it("says nothing about scope on an unscoped run", () => {
    setState({ preflight: true });
    expect(preflightReport.renderTable()).not.toContain("Scoped to --pages");
  });

  it("says nothing about scope when --pages is blank", () => {
    setState({ preflight: true, pages: "   " });
    expect(preflightReport.renderTable()).not.toContain("Scoped to --pages");
  });
});

// ─── container-scoped runs (PROD-2547) ─────────────────────────────────────

describe("renderTable — --containers scope", () => {
  it("says which containers the run was scoped to", () => {
    setState({ preflight: true, containers: "AONHomeLinks,Games" });
    expect(preflightReport.renderTable()).toContain("Scoped to --containers: AONHomeLinks,Games");
  });

  it("says nothing about scope on an unscoped run", () => {
    setState({ preflight: true });
    expect(preflightReport.renderTable()).not.toContain("Scoped to --containers");
  });

  it("says nothing about scope when --containers is blank", () => {
    setState({ preflight: true, containers: "   " });
    expect(preflightReport.renderTable()).not.toContain("Scoped to --containers");
  });
});

// ─── PROD-2542: invalid (would fail client-side validation) ──────────────────

describe("invalid action (PROD-2542)", () => {
  beforeEach(() => setState({ preflight: true }));

  it("is counted separately and does not count as a create/update or a conflict", () => {
    preflightReport.record({ phase: "Content", action: "create", name: "ok", locale: "en-us" });
    preflightReport.record({
      phase: "Content",
      action: "invalid",
      name: "banner",
      locale: "en-us",
      detail: "would create but Missing required field(s) on model PromoBanner: promoTitle (Text)",
    });

    expect(preflightReport.getTotals()).toEqual({ create: 1, update: 0, delete: 0, skip: 0, conflict: 0, invalid: 1 });
    expect(preflightReport.hasConflicts()).toBe(false);
    expect(preflightReport.toJSON().phases).toEqual([
      { phase: "Content", create: 1, update: 0, delete: 0, skip: 0, conflict: 0, invalid: 1 },
    ]);
  });

  it("renders the item with its reason and a warning footer, without the conflict exit-code notice", () => {
    preflightReport.record({
      phase: "Content",
      action: "invalid",
      name: "banner",
      locale: "en-us",
      detail: "would create but Missing required field(s) on model PromoBanner: promoTitle (Text)",
    });
    const table = preflightReport.renderTable();
    expect(table).toContain("1 invalid");
    expect(table).toContain("banner");
    expect(table).toContain("promoTitle (Text)");
    expect(table).toContain("would skip them and report them as failures");
    expect(table).not.toContain("exit code 1");
  });

  it("omits the invalid count from headers when there are none", () => {
    preflightReport.record({ phase: "Content", action: "create", name: "ok" });
    expect(preflightReport.renderTable()).not.toContain("invalid");
  });
});

// ─── warnings (PROD-2773) ─────────────────────────────────────────────────────

describe("recordWarning", () => {
  it("is a no-op when preflight is disabled", () => {
    preflightReport.recordWarning("Foreign CDN references: 1 URL in 1 item");
    expect(preflightReport.getWarnings()).toEqual([]);
  });

  it("renders a warnings section without changing counts, totals or the conflict signal", () => {
    setState({ preflight: true });
    preflightReport.record({ phase: "Content", action: "update", name: "banner", locale: "en-us" });
    const before = { totals: preflightReport.getTotals(), json: preflightReport.toJSON() };

    preflightReport.recordWarning("Foreign CDN references: 14 URLs in 11 items — see the list above");

    expect(preflightReport.getTotals()).toEqual(before.totals);
    expect(preflightReport.toJSON()).toEqual(before.json);
    expect(preflightReport.hasConflicts()).toBe(false);
    const table = preflightReport.renderTable();
    expect(table).toContain("Warnings (1, non-blocking — not counted above):");
    expect(table).toContain("Foreign CDN references: 14 URLs in 11 items");
  });

  it("renders warnings even when there is nothing to do", () => {
    setState({ preflight: true });
    preflightReport.recordWarning("Foreign CDN references: 1 URL in 1 item");
    const table = preflightReport.renderTable();
    expect(table).toContain("Nothing to do");
    expect(table).toContain("Foreign CDN references: 1 URL in 1 item");
  });

  it("is cleared by reset", () => {
    setState({ preflight: true });
    preflightReport.recordWarning("x");
    preflightReport.reset();
    expect(preflightReport.getWarnings()).toEqual([]);
  });
});

// ─── delete action (--syncDeletes) ────────────────────────────────────────────

describe("delete action (--syncDeletes)", () => {
  beforeEach(() => {
    setState({ preflight: true });
    preflightReport.reset();
  });

  it("is counted on its own and rendered in the phase header and totals", () => {
    preflightReport.record({ phase: "Delete Content", action: "delete", name: "posts #12", locale: "en-us", detail: "deleted in the source" });
    preflightReport.record({ phase: "Delete Content", action: "conflict", name: "posts #13", locale: "en-us" });

    expect(preflightReport.getTotals()).toEqual({ create: 0, update: 0, delete: 1, skip: 0, conflict: 1, invalid: 0 });
    // eslint-disable-next-line no-control-regex
    const table = preflightReport.renderTable().replace(/\x1b\[[0-9;]*m/g, "");
    expect(table).toContain("Delete Content: 0 create, 0 update, 1 delete, 0 skip, 1 conflict");
    expect(table).toContain("- [en-us] posts #12 — deleted in the source");
  });
});

// ─── PROD-3449 #6: conflict footer under --overwrite ─────────────────────────

describe("renderTable conflict footer (PROD-3449 #6)", () => {
  function recordConflict() {
    setState({ preflight: true });
    preflightReport.record({ phase: "Pages", action: "conflict", name: "second-chance", detail: "path taken" });
  }

  it("tells the user a real sync needs --overwrite when it wasn't passed", () => {
    recordConflict();
    expect(preflightReport.renderTable()).toContain("a real sync would require --overwrite");
  });

  it("doesn't suggest --overwrite when it was already passed", () => {
    recordConflict();
    setState({ preflight: true, overwrite: true });
    const output = preflightReport.renderTable();
    expect(output).not.toContain("would require --overwrite");
    expect(output).toContain("--overwrite doesn't resolve");
  });
});

