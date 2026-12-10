import {
  FETCH_SOURCE_HEADER,
  applyFetchSource,
  defaultFetchSource,
  isValidFetchSource,
  resolveFetchSource,
} from "../fetch-source";

describe("fetch source (Agility-Source header)", () => {
  it("defaults to agility-cli/<version>", () => {
    expect(defaultFetchSource("1.3.4-beta.0")).toBe("agility-cli/1.3.4-beta.0");
    expect(defaultFetchSource("unknown")).toBe("agility-cli");
    expect(defaultFetchSource("")).toBe("agility-cli");
    // A version that couldn't be sent falls back rather than producing an invalid header.
    expect(defaultFetchSource("1.0.0+build,1")).toBe("agility-cli");
  });

  it("uses the CLI's own version when no AGILITY_SOURCE is set", () => {
    const warn = jest.fn();
    expect(resolveFetchSource({}, warn)).toMatch(/^agility-cli\/\d+\.\d+\.\d+/);
    expect(warn).not.toHaveBeenCalled();
  });

  it("uses a valid AGILITY_SOURCE", () => {
    const warn = jest.fn();
    expect(resolveFetchSource({ AGILITY_SOURCE: "nightly-sync" }, warn)).toBe("nightly-sync");
    expect(resolveFetchSource({ AGILITY_SOURCE: "  ci:deploy/main  " }, warn)).toBe("ci:deploy/main");
    expect(warn).not.toHaveBeenCalled();
  });

  it("ignores an invalid AGILITY_SOURCE with a warning that doesn't echo it", () => {
    const warn = jest.fn();
    expect(resolveFetchSource({ AGILITY_SOURCE: "<script>" }, warn)).toMatch(/^agility-cli/);
    expect(resolveFetchSource({ AGILITY_SOURCE: "a".repeat(65) }, warn)).toMatch(/^agility-cli/);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).not.toContain("<script>");
  });

  it("validates the documented shape", () => {
    for (const ok of ["", "agility-cli/1.3.4-beta.0", "a.b:c/d_e f", "x".repeat(64)]) expect(isValidFetchSource(ok)).toBe(true);
    for (const bad of ["x".repeat(65), 'a"b', "a,b", "a\nb", "é", 7, undefined]) expect(isValidFetchSource(bad)).toBe(false);
  });

  it("sets the header on a content-fetch client, replacing any other casing, keeping other headers", () => {
    const client = { config: { headers: { "agility-source": "old", "X-Other": "1" } as Record<string, string> } };
    applyFetchSource(client, "agility-cli/1.3.4");
    expect(client.config.headers).toEqual({ "X-Other": "1", [FETCH_SOURCE_HEADER]: "agility-cli/1.3.4" });

    const bare: { config: { headers?: Record<string, string> } } = { config: {} };
    applyFetchSource(bare, "agility-cli/1.3.4");
    expect(bare.config.headers).toEqual({ "Agility-Source": "agility-cli/1.3.4" });

    expect(() => applyFetchSource(undefined, "x")).not.toThrow();
  });

  it("works on the Fetch client a real @agility/content-sync builds", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const agilitySync = require("@agility/content-sync");
    const syncClient = agilitySync.getSyncClient({ guid: "some-guid-u", apiKey: "some-key", isPreview: true, source: "agility-cli/1.3.4" });
    applyFetchSource(syncClient.agilityClient, "agility-cli/1.3.4");
    expect(syncClient.agilityClient.config.headers[FETCH_SOURCE_HEADER]).toBe("agility-cli/1.3.4");
  });
});
