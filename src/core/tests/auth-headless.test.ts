/**
 * PROD-3590: a headless run with no usable login must fail fast, not open a browser and wait.
 * A hosted runner has nobody to finish the sign-in, so waiting only hangs it until its time limit.
 */
jest.mock("keytar", () => ({ getPassword: jest.fn().mockResolvedValue(null), setPassword: jest.fn() }), {
  virtual: true,
});
jest.mock("open", () => jest.fn());

import { Auth } from "../auth";
import { resetState, setState } from "../state";

const open = require("open") as jest.Mock;

beforeEach(() => {
  resetState();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  open.mockClear();
});

afterEach(() => jest.restoreAllMocks());

describe("Auth.checkAuthorization, headless with no login", () => {
  it("returns false without opening a browser", async () => {
    setState({ headless: true } as any);
    const auth = new Auth();
    const authorize = jest.spyOn(auth, "authorize");
    await expect(auth.checkAuthorization()).resolves.toBe(false);
    expect(authorize).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it("says what works instead", async () => {
    setState({ headless: true } as any);
    await new Auth().checkAuthorization();
    const said = (console.log as jest.Mock).mock.calls.flat().join("\n");
    expect(said).toMatch(/--token or set AGILITY_TOKEN/);
  });
});

describe("Auth.failure (PROD-3590)", () => {
  it("defaults to auth, so an unexplained init() failure maps to exit 4", () => {
    expect(new Auth().failure).toBe("auth");
  });
});

describe("keyFailureOf (PROD-3590)", () => {
  const { keyFailureOf } = require("../auth");
  it("is auth for 401 or 403", () => {
    expect(keyFailureOf([new Error("HTTP 401: Unauthorized for https://x")])).toBe("auth");
    expect(keyFailureOf([{ response: { status: 403 } }])).toBe("auth");
  });
  it("is usage when every GUID was not found", () => {
    expect(keyFailureOf([new Error("HTTP 404: Not Found for https://x")])).toBe("usage");
  });
  it("is error for a 5xx or a network failure, which may be transient", () => {
    expect(keyFailureOf([new Error("HTTP 503: Service Unavailable for https://x")])).toBe("error");
    expect(keyFailureOf([new Error("getaddrinfo ENOTFOUND")])).toBe("error");
  });
});

describe("keyFailureOf reads getUser's message too", () => {
  const { keyFailureOf } = require("../auth");
  it("finds the status in 'HTTP error! status: 401'", () => {
    expect(keyFailureOf([new Error("instance authentication failed: HTTP error! status: 401")])).toBe("auth");
    expect(keyFailureOf([new Error("HTTP error! status: 503")])).toBe("error");
  });
});
