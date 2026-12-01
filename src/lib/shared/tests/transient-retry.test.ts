import {
  describeRequestFailure,
  isNetworkError,
  isTransientError,
  retryAfterMs,
  withTransientRetry,
} from "../transient-retry";

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });
const netError = (code: string) => Object.assign(new Error(code), { code });
const noSleep = () => Promise.resolve();

describe("isTransientError (PROD-3449)", () => {
  it.each([408, 429, 502, 503, 504])("retries HTTP %i", (status) => {
    expect(isTransientError(httpError(status))).toBe(true);
  });

  it.each([400, 401, 403, 404, 409, 500])("doesn't retry HTTP %i", (status) => {
    expect(isTransientError(httpError(status))).toBe(false);
  });

  it("retries dropped connections, not other errors", () => {
    expect(isTransientError(netError("ECONNRESET"))).toBe(true);
    expect(isTransientError(netError("ENOTFOUND"))).toBe(true);
    expect(isTransientError(netError("ECONNREFUSED"))).toBe(false);
    expect(isTransientError(new Error("Local asset file not found"))).toBe(false);
  });

  it("tells connection failures from HTTP and local errors", () => {
    expect(isNetworkError(netError("ECONNREFUSED"))).toBe(true);
    expect(isNetworkError(httpError(503))).toBe(false);
    expect(isNetworkError(Object.assign(new Error("x"), { code: "ENOENT_LOCAL", response: { status: 400 } }))).toBe(
      false
    );
    expect(isNetworkError(new Error("Local asset file not found"))).toBe(false);
  });

  it("reads Retry-After in seconds or as a date, capped at 60s", () => {
    const withHeader = (v: string) => ({ response: { status: 429, headers: { "retry-after": v } } });
    expect(retryAfterMs(withHeader("5"))).toBe(5000);
    expect(retryAfterMs(withHeader("600"))).toBe(60000);
    expect(retryAfterMs(withHeader(new Date(10_000).toUTCString()), 0)).toBe(10000);
    expect(retryAfterMs(httpError(503))).toBeNull();
  });
});

describe("withTransientRetry (PROD-3449)", () => {
  it("retries a 503 until it succeeds, waiting the given delays", async () => {
    const fn = jest
      .fn()
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValue("ok");
    const sleep = jest.fn(noSleep);
    const onRetry = jest.fn();

    await expect(withTransientRetry(fn, { delaysMs: [10, 20, 40], sleep, onRetry })).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleep.mock.calls).toEqual([[10], [20]]);
    expect(onRetry.mock.calls.map((c) => c[1])).toEqual([1, 2]);
  });

  it("gives up after the last delay and rethrows the last error", async () => {
    const err = httpError(503);
    const fn = jest.fn().mockRejectedValue(err);

    await expect(withTransientRetry(fn, { delaysMs: [1, 1], sleep: noSleep })).rejects.toBe(err);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("waits at least as long as Retry-After asks", async () => {
    const throttled = Object.assign(httpError(429), { response: { status: 429, headers: { "retry-after": "30" } } });
    const fn = jest.fn().mockRejectedValueOnce(throttled).mockResolvedValue("ok");
    const sleep = jest.fn(noSleep);

    await withTransientRetry(fn, { delaysMs: [10], sleep });
    expect(sleep).toHaveBeenCalledWith(30000);
  });

  it("doesn't retry a non-transient error", async () => {
    const fn = jest.fn().mockRejectedValue(httpError(400));

    await expect(withTransientRetry(fn, { delaysMs: [1, 1], sleep: noSleep })).rejects.toThrow("HTTP 400");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("describeRequestFailure (PROD-3449 #6)", () => {
  // The management SDK wraps the axios error in `innerError`.
  const sdkError = (inner: any) => Object.assign(new Error("Unable to retrieve the content for id: 5"), { innerError: inner });

  it("says 401 is an authorization failure, not a missing item", () => {
    const reason = describeRequestFailure(sdkError({ response: { status: 401 } }));
    expect(reason).toMatch(/not authorized \(HTTP 401\)/);
    expect(reason).not.toMatch(/not found/);
  });

  it("says a DNS failure is a network error", () => {
    const reason = describeRequestFailure(sdkError({ code: "ENOTFOUND" }));
    expect(reason).toBe("network error (ENOTFOUND), not a missing item");
  });

  it("reports a real 404 as not found", () => {
    expect(describeRequestFailure(sdkError({ response: { status: 404 } }))).toMatch(/not found on the target \(HTTP 404\)/);
  });

  it("falls back to the status or the message", () => {
    expect(describeRequestFailure({ response: { status: 500 } })).toBe("the request failed (HTTP 500)");
    expect(describeRequestFailure(new Error("boom"))).toBe("the request failed: boom");
  });
});

