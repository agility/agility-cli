import { resolveCliVersion } from "../../core/json-summary";

/**
 * The Fetch API's `Agility-Source` request header: names the app making the requests, so API usage
 * can be reported by where it comes from. The CLI sends `agility-cli/<version>` unless the
 * AGILITY_SOURCE environment variable names something else (for example a CI job). A label only:
 * it changes nothing about what the API returns.
 */
export const FETCH_SOURCE_HEADER = "Agility-Source";

/** At most 64 characters of letters, digits, space and _ . : / - */
const SOURCE_PATTERN = /^[A-Za-z0-9 _.:/-]{0,64}$/;

export function isValidFetchSource(value: unknown): value is string {
  return typeof value === "string" && SOURCE_PATTERN.test(value);
}

/** `agility-cli/<version>`, or `agility-cli` when the version can't be read. */
export function defaultFetchSource(version: string = resolveCliVersion()): string {
  const candidate = version && version !== "unknown" ? `agility-cli/${version}` : "agility-cli";
  return isValidFetchSource(candidate) ? candidate : "agility-cli";
}

/**
 * The source to send. AGILITY_SOURCE when it is set and valid; otherwise the default. An invalid
 * AGILITY_SOURCE is reported once through `warn` and ignored.
 */
export function resolveFetchSource(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (m) => console.warn(m)
): string {
  const fromEnv = env.AGILITY_SOURCE?.trim();
  if (fromEnv) {
    if (isValidFetchSource(fromEnv)) return fromEnv;
    warn(
      "AGILITY_SOURCE is ignored: it must be at most 64 characters of letters, digits, spaces and _ . : / -. Using the default."
    );
  }
  return defaultFetchSource();
}

let cached: string | undefined;

/** resolveFetchSource(), worked out once per process so an invalid value warns once. */
export function getFetchSource(): string {
  if (cached === undefined) cached = resolveFetchSource();
  return cached;
}

/**
 * Make sure a content-fetch client sends the source. The sync SDK hands its Fetch client a
 * `headers` object that content-fetch reads on every request; setting it here works with every
 * published @agility/content-sync, including those that predate its own `source` option.
 */
export function applyFetchSource(fetchClient: { config?: { headers?: Record<string, string> } } | undefined, source: string): void {
  if (!fetchClient?.config || !source) return;
  const headers = { ...(fetchClient.config.headers ?? {}) };
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === FETCH_SOURCE_HEADER.toLowerCase()) delete headers[key];
  }
  headers[FETCH_SOURCE_HEADER] = source;
  fetchClient.config.headers = headers;
}
