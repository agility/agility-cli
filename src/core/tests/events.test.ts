import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  emitEvent,
  emitRunEnd,
  emitRunStart,
  emitStepEnd,
  emitStepStart,
  eventsEnabled,
  exitReasonOf,
  initEvents,
  runEnded,
} from "../events";

const read = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

describe("progress events (--events, PROD-3590)", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "agility-events-"));
  });
  afterEach(() => {
    initEvents("");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("is off without a path and writes nothing", () => {
    initEvents("");
    expect(eventsEnabled()).toBe(false);
    expect(() => emitEvent("run-start", {})).not.toThrow();
  });

  it("writes one JSON object per line, numbered in order, creating parent folders", () => {
    const file = path.join(dir, "nested", "events.ndjson");
    initEvents(file);
    emitRunStart({ command: "sync", source: "aaa-u", target: "bbb-u", cliVersion: "2.0.0" });
    emitStepStart({ operation: "pushModels", description: "Push models" });
    emitStepEnd(
      { operation: "pushModels", description: "Push models", successful: 3, failed: 0, skipped: 1, status: "success" },
      1200
    );
    emitRunEnd({ success: true, exitCode: 0, totals: { successful: 3, failed: 0, skipped: 1 } });

    const events = read(file);
    expect(events.map((e) => e.type)).toEqual(["run-start", "step-start", "step-end", "run-end"]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(events.every((e) => e.v === 1 && typeof e.t === "string")).toBe(true);
    expect(events[2]).toMatchObject({
      step: "pushModels",
      successful: 3,
      skipped: 1,
      status: "success",
      elapsedMs: 1200,
    });
    expect(events[3]).toMatchObject({ success: true, exitCode: 0, exitReason: "ok" });
  });

  it("records a locale only for steps that have one", () => {
    const file = path.join(dir, "events.ndjson");
    initEvents(file);
    emitStepStart({ operation: "pushContent", description: "Push content", locale: "en-us" });
    emitStepStart({ operation: "pushModels", description: "Push models" });
    const [withLocale, without] = read(file);
    expect(withLocale.locale).toBe("en-us");
    expect(without).not.toHaveProperty("locale");
  });

  it("starts a fresh file on each run", () => {
    const file = path.join(dir, "events.ndjson");
    initEvents(file);
    emitEvent("run-start", {});
    initEvents(file);
    emitEvent("run-start", {});
    const events = read(file);
    expect(events).toHaveLength(1);
    expect(events[0].seq).toBe(1);
  });

  it("warns once and never throws when the file can't be written", () => {
    const blocker = path.join(dir, "file");
    fs.writeFileSync(blocker, "");
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    initEvents(path.join(blocker, "events.ndjson")); // a folder that is a file
    expect(() => emitEvent("run-start", {})).not.toThrow();
    expect(eventsEnabled()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it("remembers that run-end was written, until the next run starts", () => {
    const file = path.join(dir, "events.ndjson");
    initEvents(file);
    expect(runEnded()).toBe(false);
    emitRunEnd({ success: false, exitCode: 1 });
    expect(runEnded()).toBe(true);
    initEvents(file);
    expect(runEnded()).toBe(false);
  });

  it("names exit codes as manage does", () => {
    expect(exitReasonOf(0)).toBe("ok");
    expect(exitReasonOf(1)).toBe("error");
    expect(exitReasonOf(2)).toBe("usage");
    expect(exitReasonOf(3)).toBe("conflict");
    expect(exitReasonOf(4)).toBe("auth");
    expect(exitReasonOf(99)).toBe("error");
  });
});
