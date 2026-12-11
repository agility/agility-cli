import { serverUser } from "../types/serverUser";
import { state } from "./state";
import * as mgmtApi from "@agility/management-sdk";
const open = require("open");
const FormData = require("form-data");
import fs from "fs";
import path from "path";

let _keytar: typeof import("keytar") | null | undefined;
function getKeytar() {
  if (_keytar === undefined) {
    try {
      _keytar = require("keytar");
    } catch {
      _keytar = null;
    }
  }
  return _keytar;
}
import { exit } from "process";
import { httpStatusOf } from "../api-runtime/outcome";

/**
 * Why reading the API keys failed (PROD-3590): 401/403 is auth, 404 a GUID that doesn't exist
 * (usage), anything else, such as a 5xx or a network error, a failure worth retrying (error).
 * getPreviewKey/getFetchKey throw plain Errors that carry the status only in the message.
 */
export function keyFailureOf(errors: unknown[]): "auth" | "usage" | "error" {
  // Messages read "HTTP 401: …" (getPreviewKey, getFetchKey) or "HTTP error! status: 401" (getUser).
  const statuses = errors.map(
    (e: any) =>
      httpStatusOf(e) ?? Number(/HTTP (\d{3})|status: (\d{3})/.exec(String(e?.message))?.slice(1).find(Boolean))
  );
  if (statuses.some((s) => s === 401 || s === 403)) return "auth";
  if (statuses.length > 0 && statuses.every((s) => s === 404)) return "usage";
  return "error";
}
import ansiColors from "ansi-colors";
import {
  TokenKeeper,
  StoredLoginToken,
  canRefresh,
  mergeRefreshedToken,
  MIN_LOGIN_REMAINING_MS,
  REFRESH_WITHIN_MS,
} from "./token-keeper";

const SERVICE_NAME = "agility-cli";

let lastLength = 0;

function logReplace(text) {
  const clear = " ".repeat(lastLength);
  process.stdout.write("\r" + clear + "\r" + text);
  lastLength = text.length;
}

export class Auth {
  private handleSSLError(error: any): never {
    if (
      error.code === "UNABLE_TO_GET_ISSUER_CERT_LOCALLY" ||
      error.code === "SELF_SIGNED_CERT_IN_CHAIN" ||
      error.message?.includes("certificate")
    ) {
      console.error("❌ SSL Certificate Error detected.");
      console.error("This often happens in corporate environments with proxy servers.");
    }
    throw error;
  }

  getEnv(): "dev" | "prod" {
    return state.dev ? "dev" : "prod";
  }

  checkForEnvFile(): { hasEnvFile: boolean; guid?: string; channel?: string; locales?: string[] } {
    const envFiles = [".env", ".env.local", ".env.development", ".env.production"];
    const result: { hasEnvFile: boolean; guid?: string; channel?: string; locales?: string[] } = { hasEnvFile: false };

    for (const envFile of envFiles) {
      const envPath = path.join(process.cwd(), envFile);
      if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, "utf8");
        const guidMatch = envContent.match(/AGILITY_GUID=([^\n]+)/);
        const channelMatch = envContent.match(/AGILITY_WEBSITE=([^\n]+)/);
        const localeMatch = envContent.match(/AGILITY_LOCALES=([^\n]+)/);

        if (guidMatch && guidMatch[1]) {
          result.hasEnvFile = true;
          result.guid = guidMatch[1].trim();
        }
        if (channelMatch && channelMatch[1]) {
          result.hasEnvFile = true;
          result.channel = channelMatch[1].trim();
        }
        if (localeMatch && localeMatch[1]) {
          result.hasEnvFile = true;
          result.locales = localeMatch[1].trim().split(",");
        }
        if (result.hasEnvFile) {
          return result;
        }
      }
    }

    return result;
  }

  getEnvKey(env: string): string {
    return `cli-auth-token:${env}`;
  }

  async logout() {
    const env = this.getEnv();
    const auth0Key = this.getEnvKey(env);
    const patKey = `cli-pat-token:${env}`;

    let removedAny = false;

    const kt = getKeytar();
    if (!kt) {
      console.log(ansiColors.yellow("Keychain not available on this system. Nothing to log out."));
    } else {
      try {
        const removedAuth0 = await kt.deletePassword(SERVICE_NAME, auth0Key);
        if (removedAuth0) {
          console.log(`✓ Removed Auth0 token for ${env} environment.`);
          removedAny = true;
        }

        const removedPAT = await kt.deletePassword(SERVICE_NAME, patKey);
        if (removedPAT) {
          console.log(`✓ Removed Personal Access Token for ${env} environment.`);
          removedAny = true;
        }

        if (removedAny) {
          console.log(ansiColors.green(`\n🔓 Successfully logged out from ${env} environment.`));
        } else {
          console.log(ansiColors.yellow(`No tokens found in ${env} environment.`));
        }
      } catch (err) {
        console.error(`❌ Failed to delete tokens:`, err);
      }
    }
    exit();
  }

  async generateCode() {
    let firstPart = (Math.random() * 46656) | 0;
    let secondPart = (Math.random() * 46656) | 0;
    let firstString = ("000" + firstPart.toString(36)).slice(-3);
    let secondString = ("000" + secondPart.toString(36)).slice(-3);
    return firstString + secondString;
  }

  determineBaseUrl(guid?: string): string {
    let baseGUID = guid;
    if (!baseGUID) {
      baseGUID = state.sourceGuid;
    }

    if (state.dev) {
      return "https://mgmt-dev.aglty.io";
    }

    if (baseGUID) {
      switch (true) {
        case baseGUID.endsWith("d"):
          return "https://mgmt-dev.aglty.io";
        case baseGUID.endsWith("u"):
          return "https://mgmt.aglty.io";
        case baseGUID.endsWith("c"):
          return "https://mgmt-ca.aglty.io";
        case baseGUID.endsWith("e"):
          return "https://mgmt-eu.aglty.io";
        case baseGUID.endsWith("a"):
          return "https://mgmt-aus.aglty.io";
        case baseGUID.endsWith("us2"):
          return "https://mgmt-usa2.aglty.io";
      }
    }
    // no guid, use default
    return "https://mgmt.aglty.io";
  }

  /**
   * Determine the Content Fetch API URL based on GUID suffix.
   * NOTE: This is separate from the Management API URL.
   * The Fetch API is always cloud-based, even when running --local for management.
   * --local only affects the Management API, not the Content Fetch/Sync API.
   */
  determineFetchUrl(guid?: string): string {
    let baseGUID = guid;
    if (!baseGUID) {
      baseGUID = state.sourceGuid;
    }

    // Content Fetch API URLs are determined by GUID suffix only
    // --local, --dev, --preprod flags do NOT affect the fetch URL
    if (baseGUID) {
      switch (true) {
        case baseGUID.endsWith("d"):
          return "https://api-dev.aglty.io";
        case baseGUID.endsWith("u"):
          return "https://api.aglty.io";
        case baseGUID.endsWith("c"):
          return "https://api-ca.aglty.io";
        case baseGUID.endsWith("e"):
          return "https://api-eu.aglty.io";
        case baseGUID.endsWith("a"):
          return "https://api-aus.aglty.io";
        case baseGUID.endsWith("us2"):
          return "https://api-usa2.aglty.io";
      }
    }
    // Default to US
    return "https://api.aglty.io";
  }

  /**
   * Determine the cloud Management API URL based on GUID suffix.
   * This IGNORES --local flag and always returns the cloud URL.
   * Used for operations that must hit the cloud (e.g., getting API keys).
   */
  determineCloudMgmtUrl(guid?: string): string {
    let baseGUID = guid;
    if (!baseGUID) {
      baseGUID = state.sourceGuid;
    }

    // Cloud Management API URLs are determined by GUID suffix only
    // --local flag is ignored - these endpoints must hit the cloud
    if (baseGUID) {
      switch (true) {
        case baseGUID.endsWith("d"):
          return "https://mgmt-dev.aglty.io";
        case baseGUID.endsWith("u"):
          return "https://mgmt.aglty.io";
        case baseGUID.endsWith("c"):
          return "https://mgmt-ca.aglty.io";
        case baseGUID.endsWith("e"):
          return "https://mgmt-eu.aglty.io";
        case baseGUID.endsWith("a"):
          return "https://mgmt-aus.aglty.io";
        case baseGUID.endsWith("us2"):
          return "https://mgmt-usa2.aglty.io";
      }
    }
    // Default to US
    return "https://mgmt.aglty.io";
  }

  getBaseUrl(guid: string, userBaseUrl: string = null): string {
    let baseUrl = this.determineBaseUrl(guid);
    return `${baseUrl}/oauth`;
  }

  getBaseUrlPoll(guid: string): string {
    let baseURL = this.determineBaseUrl();
    return `${baseURL}/oauth`;
  }

  async executeGet(apiPath: string, guid: string, userBaseUrl: string = null) {
    const baseUrl = this.getBaseUrl(guid);
    const url = `${baseUrl}${apiPath}`;

    try {
      // Get the token for authorization
      const token = await this.getToken();

      const response = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          "User-Agent": "agility-cli-fetch/1.0",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText} for ${url}`);
      }

      // Try to parse as JSON first, if that fails, return as text
      const contentType = response.headers.get("content-type");
      if (contentType && contentType.includes("application/json")) {
        return await response.json();
      } else {
        // For non-JSON responses (like preview/fetch keys), return the text directly
        const textResponse = await response.text();
        // Handle both quoted and unquoted string responses
        return textResponse.startsWith('"') && textResponse.endsWith('"') ? textResponse.slice(1, -1) : textResponse;
      }
    } catch (err) {
      this.handleSSLError(err);
    }
  }

  async executePost(apiPath: string, guid: string, data: any) {
    const baseUrl = this.getBaseUrlPoll(guid);
    const url = `${baseUrl}${apiPath}`;

    try {
      let body: string | FormData | URLSearchParams;
      let headers: Record<string, string> = {
        "Cache-Control": "no-cache",
        "User-Agent": "agility-cli-fetch/1.0",
      };

      if (data instanceof FormData) {
        body = data;
        // Don't set Content-Type for FormData, let fetch set it with boundary
      } else if (data instanceof URLSearchParams) {
        body = data;
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      } else {
        body = JSON.stringify(data);
        headers["Content-Type"] = "application/json";
      }

      const response = await fetch(url, {
        method: "POST",
        body: body,
        headers: headers,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText} for ${url}`);
      }

      return await response.json();
    } catch (err) {
      this.handleSSLError(err);
    }
  }

  async authorize() {
    let code = await this.generateCode();

    const baseUrl = this.determineBaseUrl();

    const redirectUri = `${baseUrl}/oauth/CliAuth`;
    const authUrl = `${baseUrl}/oauth/Authorize?response_type=code&redirect_uri=${encodeURIComponent(
      redirectUri
    )}&state=cli-code%2e${code}&scope=offline_access`;
    // PROD-3449: offline_access makes the login come with a refresh token, so a long run can renew
    // its token instead of failing with 401 when the 24-hour token expires mid-run.

    // Debug logging for dev development
    if (state.dev) {
      console.log("\n🔍 OAuth Debug Info:");
      console.log(`   Base URL: ${baseUrl}`);
      console.log(`   Redirect URI: ${redirectUri}`);
      console.log(`   Full Auth URL: ${authUrl}`);
      console.log("");
    }

    await open(authUrl);
    return code;
  }

  /**
   * Complete initialization: .env priming + validation + authentication + setup
   * Handles everything needed to get the CLI ready for operation
   */
  /**
   * Why the last init() returned false (PROD-3590): "auth" (not logged in, token refused, no access)
   * "usage" (it can't run as asked, such as a requested locale the target lacks) or "error" (an
   * API call failed). Callers map it to exit code 4, 2 or 1.
   */
  failure: "auth" | "usage" | "error" = "auth";

  async init(): Promise<boolean> {
    this.failure = "auth";
    // Step 1: Authenticate (PAT or Auth0)
    const hasPAT = await this.hasPersonalAccessToken();
    if (hasPAT) {
      console.log(ansiColors.green("🔑 Using Personal Access Token for authentication."));
      // Store PAT in keytar for future sessions
      await this.storePATInKeytar();
    } else {
      // Use traditional Auth0 flow
      const isAuthenticated = await this.checkAuthorization();
      if (!isAuthenticated) {
        return false;
      }
      // PROD-3449: renew the login token during long runs, before it expires.
      this.startTokenKeeper();
    }

    // Step 3: Get API keys for the source and target GUIDs
    state.sourceApiKeys = null;
    state.targetApiKeys = null;
    const failedGuids: string[] = [];
    const keyErrors: unknown[] = [];

    for (const [role, guid] of [
      ["source", state.sourceGuid],
      ["target", state.targetGuid],
    ] as const) {
      if (guid) {
        try {
          const previewKey = await this.getPreviewKey(guid);
          const fetchKey = await this.getFetchKey(guid);

          if (role === "source") {
            state.sourceApiKeys = { previewKey, fetchKey };
          } else {
            state.targetApiKeys = { previewKey, fetchKey };
          }
        } catch (error) {
          failedGuids.push(guid);
          keyErrors.push(error);
        }
      }
    }

    // If any GUIDs failed key retrieval, this is almost certainly an auth or GUID problem
    if (failedGuids.length > 0) {
      this.failure = keyFailureOf(keyErrors);
      console.log(ansiColors.red(`\nError: Failed to retrieve API keys for one or more specified GUIDs.`));
      console.log(ansiColors.red(`This usually means either:`));
      console.log(ansiColors.red(`  1. Your authentication has expired — run 'agility login' to re-authenticate`));
      console.log(ansiColors.red(`  2. The GUID(s) are incorrect — verify your --sourceGuid / --targetGuid values`));
      console.log(ansiColors.red(`  3. Your account does not have access to these instances\n`));
      return false;
    }

    // Step 4: Set up UI mode in state
    state.useHeadless = state.headless; // headless takes precedence
    state.useVerbose = !state.useHeadless && state.verbose;
    // Remove blessed mode - no longer supported

    // Step 5: Set up basic management API options
    const mgmtApiOptions = new (await import("@agility/management-sdk")).Options();
    mgmtApiOptions.token = await this.getToken();

    // CRITICAL: Resolve the Management API baseUrl BEFORE creating the client
    // This ensures getLocales() and other SDK calls use the correct endpoint
    const baseUrl = this.determineBaseUrl();
    mgmtApiOptions.baseUrl = baseUrl;

    // Store basic mgmt API options in state
    state.mgmtApiOptions = mgmtApiOptions;
    state.baseUrl = baseUrl;

    // Create the cached API client with proper configuration
    state.cachedApiClient = new mgmtApi.ApiClient(state.mgmtApiOptions);

    // Load user data for interactive prompts and general use
    if (state.sourceGuid) {
      try {
        const primaryGuid = state.sourceGuid;
        const user = await this.getUser(primaryGuid);
        if (user) {
          state.user = user;
          state.currentWebsite = user.websiteAccess.find((website: any) => website.guid === primaryGuid);
        }
      } catch (error) {
        // Non-fatal for interactive mode - user data will be loaded when needed
        console.log(ansiColors.yellow(`Note: Could not load user data: ${error.message}`));
      }
    }

    // Step 6: Auto-detect available locales for the source and target GUIDs
    if (state.sourceGuid || state.targetGuid) {
      try {
        //Get the locales for the SOURCE GUID
        let sourceLocales: string[] = [];
        if (state.sourceGuid) {
          sourceLocales = (await state.cachedApiClient.instanceMethods.getLocales(state.sourceGuid)).map(
            (locale: any) => locale.localeCode
          );
          state.availableLocales = sourceLocales;
        }

        //Get the locales for the TARGET GUID
        let targetLocales: string[] = [];
        if (state.targetGuid) {
          targetLocales = (await state.cachedApiClient.instanceMethods.getLocales(state.targetGuid)).map(
            (locale: any) => locale.localeCode
          );

          // Determine which locales to validate based on user input
          let localesToValidate: string[];
          if (state.locale.length > 0) {
            // User specified --locales: only validate those specific locales that exist in both source AND target
            // First filter to only locales that exist in source (same logic as localesToUse below)
            const validSourceLocales = state.locale.filter((l) => sourceLocales.includes(l));
            localesToValidate = validSourceLocales;
          } else {
            // No --locales specified: validate all source locales exist in target (original behavior)
            localesToValidate = sourceLocales;
          }

          const missingLocales = localesToValidate.filter((locale) => !targetLocales.includes(locale));
          if (missingLocales.length > 0) {
            const validationScope = state.locale.length > 0 ? "specified" : "source";
            console.log(
              ansiColors.yellow(
                `⚠️  Target instance ${state.targetGuid}: Missing ${validationScope} locales ${missingLocales.join(", ")} (available: ${targetLocales.join(", ")})`
              )
            );
            this.failure = "usage"; // PROD-3590: a precondition, not an auth failure
            return false; // Cannot proceed with missing locales
          }
        }

        //if they pass in locales, use those, ONLY if they are all in the source locales list
        let localesToUse = sourceLocales;
        if (state.locale.length > 0) {
          let validLocales = state.locale.filter((l) => sourceLocales.includes(l));
          if (validLocales.length === 0) {
            console.log(
              ansiColors.yellow(
                `⚠️  None of the specified locales exist in the source instance ${state.sourceGuid}. Using all available locales.`
              )
            );
          } else {
            localesToUse = validLocales; // Use only valid locales that exist in the source
          }
        }

        const guidLocaleMap = new Map<string, string[]>();
        guidLocaleMap.set(state.sourceGuid, localesToUse);

        if (state.targetGuid) {
          //if we have a target...
          guidLocaleMap.set(state.targetGuid, localesToUse);
        }

        state.locale = localesToUse; // Set the state locale list to the determined locales
        state.guidLocaleMap = guidLocaleMap;
      } catch (error) {
        // If we also failed to get keys for any GUIDs, this is likely an auth/GUID problem — fail fast
        // This should never happen, but just in case
        if (failedGuids.length > 0) {
          console.log(ansiColors.red(`Error: Unable to retrieve locales, and API key retrieval also failed.`));
          console.log(ansiColors.red(`This strongly indicates an authentication or GUID configuration problem.`));
          console.log(ansiColors.red(`  - Run 'agility login' to re-authenticate`));
          console.log(ansiColors.red(`  - Verify your --sourceGuid / --targetGuid values are correct\n`));
          return false;
        }

        // Keys succeeded but locales failed — could be a transient issue, fall back gracefully
        console.log(ansiColors.yellow(`Warning: Could not auto-detect locales: ${error.message}`));
        if (state.locale.length > 0) {
          // User specified locales explicitly, use those
          const guidLocaleMap = new Map<string, string[]>();
          if (state.sourceGuid) guidLocaleMap.set(state.sourceGuid, state.locale);
          if (state.targetGuid) guidLocaleMap.set(state.targetGuid, state.locale);
          state.guidLocaleMap = guidLocaleMap;
          state.availableLocales = state.locale;
          console.log(`📝 Using user-specified locales: ${state.locale.join(", ")}`);
        } else {
          // No explicit locales and auto-detect failed — can't safely assume en-us
          console.log(ansiColors.red(`Error: Could not detect available locales and no --locales flag was provided.`));
          console.log(ansiColors.red(`Please specify locales explicitly with --locales (e.g., --locales en-us)\n`));
          // Reading the locales failed (possibly a transient API error), so this is neither the
          // caller's mistake nor an auth failure.
          this.failure = "error";
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Validate user access to an instance
   */
  private async validateInstanceAccess(guid: string, instanceType: string): Promise<void> {
    try {
      const user = await this.getUser(guid);
      if (!user) {
        throw new Error(
          `Could not retrieve user details for ${instanceType} instance ${guid}. Please ensure it's a valid GUID and you have access.`
        );
      }

      const permission = await this.checkUserRole(guid);
      if (!permission.hasPermission) {
        throw new Error(`You do not have the required permissions on the ${instanceType} instance ${guid}.`);
      }

      // Store user info for the primary instance
      if (instanceType === "instance" || instanceType === "source") {
        state.user = user;

        // Store current website details
        if (state.sourceGuid) {
          state.currentWebsite = user.websiteAccess.find((website: any) => website.guid === state.sourceGuid);
        }
      }
    } catch (error) {
      throw new Error(
        `${instanceType.charAt(0).toUpperCase() + instanceType.slice(1)} instance authentication failed: ${
          error.message
        }`
      );
    }
  }

  async checkAuthorization(): Promise<boolean> {
    const env = this.getEnv();
    const key = this.getEnvKey(env);
    const kt = getKeytar();
    const tokenRaw = kt ? await kt.getPassword(SERVICE_NAME, key) : null;

    if (tokenRaw) {
      try {
        const token = JSON.parse(tokenRaw);

        if (token.access_token && token.expires_in && token.timestamp) {
          const issuedAt = new Date(token.timestamp).getTime();
          const expiresAt = issuedAt + token.expires_in * 1000;

          const left = expiresAt - Date.now();
          // PROD-3449: an expired or nearly expired login that has a refresh token is renewed here,
          // without a browser sign-in (which can't complete in a headless run).
          let refreshable = canRefresh(token);
          if (left < REFRESH_WITHIN_MS && refreshable) {
            const refreshed = await this.refreshLoginToken().catch(() => false);
            if (refreshed) {
              console.log(ansiColors.green(`\r● Authenticated to ${env === "prod" ? "Agility" : env} servers.\n`));
              return true;
            }
            // The refresh failed, so the keeper won't manage either: handle it like a login without one.
            refreshable = false;
          }
          const longRun = state.isSync || state.isPush;
          if (left > 0 && longRun && !refreshable && left < MIN_LOGIN_REMAINING_MS) {
            // PROD-3449: this login can't be renewed mid-run and may expire during a long sync.
            const minutes = Math.round(left / 60000);
            if (state.headless) {
              console.warn(
                ansiColors.yellow(
                  `⚠️  Your login expires in ${minutes} min and can't be renewed during the run. ` +
                    `A sync that runs longer will fail with 401. Run \`agility login\` first, or use a Personal Access Token (--token).`
                )
              );
              return true;
            }
            console.log(
              ansiColors.yellow(`Your login expires in ${minutes} min, which may not last this run. Signing in again...`)
            );
          } else if (left > 0) {
            console.log(ansiColors.green(`\r● Authenticated to ${env === "prod" ? "Agility" : env} servers.\n`));
            return true;
          } else {
            console.log("Existing token has expired. Starting re-authentication...");
          }
        } else {
          console.warn("Token is missing expiration metadata. Re-authentication required.");
        }
      } catch (err) {
        console.warn("Failed to parse token. Re-authentication required.");
      }
    } else {
      console.log(ansiColors.yellow("No token found in keychain. Starting auth flow..."));
    }

    // PROD-3590: a headless run has nobody to finish a browser sign-in, so waiting for one only
    // hangs it (a hosted runner until its time limit). Fail now and say what works instead.
    if (state.headless) {
      console.log(
        ansiColors.red(
          "❌ No valid login, and a headless run can't sign in through a browser. " +
            "Pass --token or set AGILITY_TOKEN (a Personal Access Token), or run `agility login` first."
        )
      );
      return false;
    }

    const cliCode = await this.authorize();
    logReplace("\rWaiting for authentication in your browser...");

    return new Promise((resolve, reject) => {
      const interval = setInterval(async () => {
        try {
          const params = new URLSearchParams();
          params.append("cliCode", cliCode);
          const token = await this.cliPoll(params);

          if (token && token.access_token && token.expires_in && token.timestamp) {
            console.log(ansiColors.green(`\r🔑 Authenticated to ${env} servers.\n`));
            console.log("----------------------------------\n");

            const kt = getKeytar();
            if (kt) await kt.setPassword(SERVICE_NAME, key, JSON.stringify(token));
            clearInterval(interval);
            resolve(true);
          }
        } catch (err) {
          // Keep polling
        }
      }, 2000);

      setTimeout(() => {
        clearInterval(interval);
        reject(new Error("Authorization timed out after 60 seconds."));
      }, 60000);
    });
  }

  async login() {
    console.log("🔑 Authenticating to Agility CMS...");

    const env = this.getEnv();
    const key = this.getEnvKey(env);

    const cliCode = await this.authorize();
    logReplace("\rWaiting for authentication in your browser...");

    return new Promise((resolve, reject) => {
      const interval = setInterval(async () => {
        try {
          // Create URLSearchParams directly instead of FormData
          const params = new URLSearchParams();
          params.append("cliCode", cliCode);

          const token = await this.cliPoll(params, "blank-d");

          if (token && token.access_token && token.expires_in && token.timestamp) {
            console.log(ansiColors.green(`\r🔑 Authenticated to ${env} servers.\n`));
            console.log("----------------------------------\n");

            const kt = getKeytar();
            if (kt) await kt.setPassword(SERVICE_NAME, key, JSON.stringify(token));
            clearInterval(interval);
            resolve(true);
          }
        } catch (err) {
          // Keep polling - user hasn't completed OAuth yet
        }
      }, 2000);

      setTimeout(() => {
        clearInterval(interval);
        reject(new Error("Authentication timed out after 60 seconds."));
      }, 60000);
    });
  }

  /**
   * Resolves authentication token with priority order:
   * 1. Personal Access Token from --token flag or AGILITY_TOKEN env var
   * 2. Auth0 token from keytar
   */
  async getToken(): Promise<string> {
    // Step 1: Check for Personal Access Token (PAT)
    const personalAccessToken = await this.getPersonalAccessToken();
    if (personalAccessToken) {
      return personalAccessToken;
    }

    // Step 2: Fallback to Auth0 token
    return await this.getAuth0Token();
  }

  /**
   * Get Personal Access Token from --token flag or AGILITY_TOKEN environment variable
   * Returns null if no PAT is available
   * NOTE: This checks the SOURCE of the token, not state.token which gets populated by Auth0
   */
  private async getPersonalAccessToken(): Promise<string | null> {
    // Priority 1: Check if token came from --token flag or AGILITY_TOKEN env var
    // We need to check the ORIGINAL source, not state.token which Auth0 also populates
    const userProvidedToken = await this.getUserProvidedToken();

    if (userProvidedToken && userProvidedToken.trim().length > 0) {
      // Validate PAT format (basic check)
      if (await this.validatePersonalAccessToken(userProvidedToken)) {
        return userProvidedToken;
      } else {
        console.warn("⚠️  Invalid Personal Access Token format. Falling back to Auth0 authentication.");
        return null;
      }
    }

    // Priority 2: Check for PAT stored in keytar from previous session
    const env = this.getEnv();
    const patKey = `cli-pat-token:${env}`;

    try {
      const kt = getKeytar();
      if (kt) {
        const storedPAT = await kt.getPassword(SERVICE_NAME, patKey);
        if (storedPAT && (await this.validatePersonalAccessToken(storedPAT))) {
          return storedPAT;
        }
      }
    } catch (err) {
      // Silent fail - continue to Auth0 fallback
    }

    return null;
  }

  /**
   * Get user-provided token from original sources (before Auth0 processing)
   * Checks argv directly and environment variables
   */
  private async getUserProvidedToken(): Promise<string | null> {
    // Priority 1: Check if token was provided via command line argument
    const args = process.argv;

    // Handle both --token=value and --token value formats
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];

      // Format: --token=value
      if (arg.startsWith("--token=")) {
        return arg.substring("--token=".length);
      }

      // Format: --token value
      if (arg === "--token" && i + 1 < args.length) {
        return args[i + 1];
      }
    }

    // Priority 2: Check environment variable (includes .env file via primeFromEnv())
    const envToken = process.env.AGILITY_TOKEN;
    if (envToken && envToken.trim().length > 0) {
      return envToken.trim();
    }

    return null;
  }

  /**
   * Get Auth0 token from keytar (original authentication method)
   */
  private async getAuth0Token(): Promise<string> {
    const env = this.getEnv();
    const key = this.getEnvKey(env);

    const kt = getKeytar();
    if (!kt) {
      throw new Error(
        `❌ Keychain not available on this system. Use --token or set the AGILITY_TOKEN environment variable.`
      );
    }
    const tokenRaw = await kt.getPassword(SERVICE_NAME, key);

    if (!tokenRaw) {
      throw new Error(`❌ No token found in keychain for environment: ${env}. Run 'agility login' to authenticate.`);
    }

    try {
      const token = JSON.parse(tokenRaw);

      if (token.access_token && token.expires_in && token.timestamp) {
        const issuedAt = new Date(token.timestamp).getTime();
        const expiresAt = issuedAt + token.expires_in * 1000;

        if (Date.now() < expiresAt) {
          return token.access_token;
        } else {
          throw new Error("❌ Token has expired. Please run `agility login` again.");
        }
      } else {
        throw new Error("❌ Token is missing required fields (access_token, expires_in, timestamp).");
      }
    } catch (err) {
      throw new Error("❌ Failed to parse stored token. Please log in again.");
    }
  }

  /**
   * Basic validation for Personal Access Token format
   * Returns true if token appears to be a valid PAT (supports both simple PATs and JWTs)
   */
  private async validatePersonalAccessToken(token: string): Promise<boolean> {
    // Basic format validation - PATs are typically long alphanumeric strings
    if (!token || token.length < 20) {
      return false;
    }

    // Allow alphanumeric characters, hyphens, underscores, dots, plus, slash, and equals (for JWT tokens)
    // JWT tokens use base64url encoding and have the format: header.payload.signature
    return /^[a-zA-Z0-9\-_.+=\/]+$/.test(token);
  }

  /**
   * Check if a Personal Access Token is available (from flag or env)
   */
  private async hasPersonalAccessToken(): Promise<boolean> {
    const pat = await this.getPersonalAccessToken();
    return pat !== null;
  }

  /**
   * Store PAT in keytar for future sessions
   */
  private async storePATInKeytar(): Promise<void> {
    const userProvidedToken = await this.getUserProvidedToken();
    if (userProvidedToken && userProvidedToken.trim().length > 0) {
      const env = this.getEnv();
      const patKey = `cli-pat-token:${env}`;

      try {
        const kt = getKeytar();
        if (kt) await kt.setPassword(SERVICE_NAME, patKey, userProvidedToken);
      } catch (err) {
        // Non-fatal - just warn user
        console.warn("⚠️  Could not store PAT in keychain for future sessions.");
      }
    }
  }

  /** The stored browser-login token, or null. */
  async readLoginToken(): Promise<StoredLoginToken | null> {
    const kt = getKeytar();
    if (!kt) return null;
    const raw = await kt.getPassword(SERVICE_NAME, this.getEnvKey(this.getEnv()));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  /**
   * PROD-3449: swap the stored login token for a new one through /oauth/Refresh, and point the
   * running API clients at it (they all share state.mgmtApiOptions and read its token per request).
   * False when the login has no refresh token or the refresh failed.
   */
  async refreshLoginToken(): Promise<boolean> {
    const current = await this.readLoginToken();
    if (!current || !canRefresh(current)) return false;
    const params = new URLSearchParams();
    params.append("refresh_token", current.refresh_token as string);
    const refreshed = await this.executePost("/Refresh", "blank-d", params);
    if (!refreshed?.access_token) return false;

    const next = mergeRefreshedToken(current, refreshed);
    const kt = getKeytar();
    if (kt) await kt.setPassword(SERVICE_NAME, this.getEnvKey(this.getEnv()), JSON.stringify(next));
    if (state.mgmtApiOptions) state.mgmtApiOptions.token = next.access_token;
    return true;
  }

  private static tokenKeeper: TokenKeeper | null = null;

  private startTokenKeeper(): void {
    if (Auth.tokenKeeper) return;
    Auth.tokenKeeper = new TokenKeeper({
      readToken: () => this.readLoginToken(),
      refresh: () => this.refreshLoginToken(),
      inUseToken: () => state.mgmtApiOptions?.token,
      adopt: (accessToken) => {
        if (state.mgmtApiOptions) state.mgmtApiOptions.token = accessToken;
      },
      warn: (message) => console.warn(ansiColors.yellow(`⚠️  ${message}`)),
    });
    Auth.tokenKeeper.start();
  }

  async cliPoll(data: FormData | URLSearchParams, guid: string = "blank-d") {
    try {
      // Just pass the data directly - both FormData and URLSearchParams should work with fetch
      const result = await this.executePost("/CliPoll", guid, data);

      // Add timestamp if it's missing
      if (result.access_token && !result.timestamp) {
        result.timestamp = new Date().toISOString();
      }

      return result;
    } catch (err) {
      throw new Error(`during CLI poll: ${err.message}`);
    }
  }

  async getPreviewKey(guid: string, userBaseUrl: string = null) {
    try {
      // Use determineBaseUrl to respect --local flag (localhost:5050)
      const baseUrl = this.determineBaseUrl(guid);
      const url = `${baseUrl}/oauth/GetPreviewKey?guid=${guid}`;
      const token = await this.getToken();

      const response = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          "User-Agent": "agility-cli-fetch/1.0",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText} for ${url}`);
      }

      const textResponse = await response.text();
      return textResponse.startsWith('"') && textResponse.endsWith('"') ? textResponse.slice(1, -1) : textResponse;
    } catch (err) {
      throw err;
    }
  }

  async getFetchKey(guid: string, userBaseUrl: string = null) {
    try {
      // Use determineBaseUrl to respect --local flag (localhost:5050)
      const baseUrl = this.determineBaseUrl(guid);
      const url = `${baseUrl}/oauth/GetFetchKey?guid=${guid}`;
      const token = await this.getToken();

      const response = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          "User-Agent": "agility-cli-fetch/1.0",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText} for ${url}`);
      }

      const textResponse = await response.text();
      return textResponse.startsWith('"') && textResponse.endsWith('"') ? textResponse.slice(1, -1) : textResponse;
    } catch (err) {
      throw err;
    }
  }

  async checkUserRole(guid: string) {
    try {
      // Use the existing getUser method which calls /users/me correctly
      const userData = await this.getUser(guid);

      // Find the website access for this specific instance
      const instanceAccess = userData.websiteAccess?.find((access) => access.guid === guid);

      if (!instanceAccess) {
        console.log(ansiColors.red(`❌ You do not have access to instance: ${guid}`));
        console.log(ansiColors.yellow(`Contact your instance administrator to get access.`));
        return { hasPermission: false, role: null };
      }

      // Check if user is owner of this instance
      if (instanceAccess.isOwner) {
        return { hasPermission: true, role: "Owner" };
      } else {
        // Non-owners still have manager-level access in Agility CMS
        // For sync operations, we'll allow any user with access
        return { hasPermission: true, role: "Manager" };
      }
    } catch (err) {
      // PROD-3590: only a refused login means "no permission". A 5xx or network error is rethrown, so
      // the caller reports a failure worth retrying (exit 1) instead of an auth failure (exit 4).
      if (keyFailureOf([err]) !== "auth") throw err;
      console.log(ansiColors.red(`Error checking user role: ${err}`));
      console.log(ansiColors.yellow(`You do not have the required permissions on the target instance ${guid}.`));
      return { hasPermission: false, role: null };
    }
  }

  async getUser(guid?: string): Promise<serverUser> {
    let baseUrl = this.determineBaseUrl();
    let apiPath = "/users/me";
    let endpoint = `${baseUrl}/api/v1${apiPath}`;

    const token = await this.getToken();

    try {
      const response = await fetch(endpoint, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data: serverUser = await response.json();

      if (!data || !data.websiteAccess) {
        throw new Error("Invalid user data received");
      }

      if (!data.websiteAccess || data.websiteAccess.length === 0) {
        throw new Error("User does not have access to any instances.");
      }

      return data;
    } catch (error) {
      console.error("Error fetching user:", error);
      throw new Error("Failed to get user data. Please try logging in again.");
    }
  }

  async getUsers(guid: string, userBaseUrl: string = null): Promise<serverUser[]> {
    const baseUrl = this.determineBaseUrl();
    const token = await this.getToken();

    try {
      const response = await fetch(`${baseUrl}/api/v1/instance/${guid}/users`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Cache-Control": "no-cache",
          "User-Agent": "agility-cli-fetch/1.0",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      return await response.json();
    } catch (err) {
      this.handleSSLError(err);
    }
  }

  /**
   * Determine if permission checks should be skipped based on state flags
   */
  /**
   * Validate command-specific requirements and set up instance access
   * This should be called by each command after auth.init()
   */
  async validateCommand(commandType: "pull" | "sync" | "clean" | "interactive" | "push" | "verify"): Promise<boolean> {
    this.failure = "usage";
    const missingFields: string[] = [];

    // Check command-specific requirements
    switch (commandType) {
      case "pull":
        if (!state.sourceGuid)
          missingFields.push("sourceGuid (use --sourceGuid or AGILITY_GUID in .env)");

        // Check for locales: either user-specified OR auto-detected per-GUID mappings
        const hasUserLocales = state.locale && state.locale.length > 0;
        const hasAutoDetectedLocales = state.guidLocaleMap && state.guidLocaleMap.size > 0;
        if (!hasUserLocales && !hasAutoDetectedLocales) {
          missingFields.push("locale (use --locales or AGILITY_LOCALES in .env, or locales will be auto-detected)");
        }

        if (!state.channel) missingFields.push("channel (use --channel or AGILITY_WEBSITE in .env)");
        break;

      case "push":
      case "sync":
        // Both push and sync require source and target GUIDs
        if (!state.sourceGuid)
          missingFields.push("sourceGuid (use --sourceGuid or AGILITY_GUID in .env)");
        if (!state.targetGuid)
          missingFields.push("targetGuid (use --targetGuid or AGILITY_TARGET_GUID in .env)");

        // Check for locales: either user-specified OR auto-detected per-GUID mappings
        const hasSyncUserLocales = state.locale && state.locale.length > 0;
        const hasSyncAutoDetectedLocales = state.guidLocaleMap && state.guidLocaleMap.size > 0;
        if (!hasSyncUserLocales && !hasSyncAutoDetectedLocales) {
          missingFields.push("locale (use --locales or AGILITY_LOCALES in .env, or locales will be auto-detected)");
        }

        if (!state.channel) missingFields.push("channel (use --channel or AGILITY_WEBSITE in .env)");
        break;

      case "verify":
        // Verify (PROD-2552) reads both instances and writes to neither
        if (!state.sourceGuid)
          missingFields.push("sourceGuid (use --sourceGuid or AGILITY_GUID in .env)");
        if (!state.targetGuid)
          missingFields.push("targetGuid (use --targetGuid or AGILITY_TARGET_GUID in .env)");

        const hasVerifyUserLocales = state.locale && state.locale.length > 0;
        const hasVerifyAutoDetectedLocales = state.guidLocaleMap && state.guidLocaleMap.size > 0;
        if (!hasVerifyUserLocales && !hasVerifyAutoDetectedLocales) {
          missingFields.push("locale (use --locales or AGILITY_LOCALES in .env, or locales will be auto-detected)");
        }
        break;

      case "clean":
        // Clean needs minimal validation since it prompts for instance selection
        break;

      case "interactive":
        // Interactive mode doesn't require upfront validation
        return true;
    }

    // Show missing fields if any
    if (missingFields.length > 0) {
      console.log(ansiColors.red("\n❌ Missing required configuration:"));
      missingFields.forEach((field) => {
        console.log(ansiColors.red(`   • ${field}`));
      });
      this.failure = "usage";
      return false;
    }

    // Validate instance access and set up API configuration
    try {
      if (commandType === "sync" && state.targetGuid) {
        // Sync operation - validate access to both source and target
        if (!state.isAgilityDev && !state.dev) {
          await this.validateInstanceAccess(state.sourceGuid, "source");
        }
        await this.validateInstanceAccess(state.targetGuid, "target");

        // Configure for target instance (sync writes to target)
        const targetBaseUrl = state.baseUrl || this.determineBaseUrl(state.targetGuid);
        state.mgmtApiOptions!.baseUrl = targetBaseUrl;
        state.baseUrl = targetBaseUrl;

        // Get API keys for source instance (needed for pull phase of sync)
        const previewKey = await this.getPreviewKey(state.sourceGuid);
        const fetchKey = await this.getFetchKey(state.sourceGuid);

        state.previewKey = previewKey;
        state.fetchKey = fetchKey;
        state.apiKeyForPull = state.preview ? previewKey : fetchKey;

        if (!state.apiKeyForPull) {
          console.log(
            ansiColors.red(
              `Could not retrieve the required API key (preview: ${state.preview}) for source instance ${state.sourceGuid}. Check API key configuration in Agility.`
            )
          );
          this.failure = "usage";
          return false;
        }
      } else if (commandType === "verify") {
        // Verify only needs read access to both instances; the pull uses the API keys auth.init()
        // already resolved for each guid.
        await this.validateInstanceAccess(state.sourceGuid, "source");
        await this.validateInstanceAccess(state.targetGuid, "target");
      } else if (commandType === "pull" && state.sourceGuid) {
        // Pull operation - validate source access and get API keys
        await this.validateInstanceAccess(state.sourceGuid, "instance");

        const baseUrl = state.baseUrl || this.determineBaseUrl(state.sourceGuid);
        state.mgmtApiOptions!.baseUrl = baseUrl;
        state.baseUrl = baseUrl;

        // Get API keys for pull operations
        const previewKey = await this.getPreviewKey(state.sourceGuid);
        const fetchKey = await this.getFetchKey(state.sourceGuid);

        state.previewKey = previewKey;
        state.fetchKey = fetchKey;
        state.apiKeyForPull = state.preview ? previewKey : fetchKey;

        if (!state.apiKeyForPull) {
          console.log(
            ansiColors.red(
              `Could not retrieve the required API key (preview: ${state.preview}) for instance ${state.sourceGuid}. Check API key configuration in Agility.`
            )
          );
          this.failure = "usage";
          return false;
        }
      }
    } catch (error) {
      console.log(ansiColors.red(`Error during command validation: ${error.message}`));
      // PROD-3590: exit with why it failed. "You do not have the required permissions" and "Could
      // not retrieve user details … you have access" are access problems; otherwise use the status.
      this.failure = /permissions|have access/i.test(String(error?.message)) ? "auth" : keyFailureOf([error]);
      return false;
    }

    return true;
  }

  /**
   * Validate and resolve command parameters from args and .env file
   * Centralizes all GUID, LOCALE, CHANNEL validation logic
   *
   * @param args - Command arguments object
   * @param requiredFields - Array of required field names
   * @returns Validated parameters object
   */
  validateAndResolveParams(args: any, requiredFields: string[] = []) {
    const envCheck = this.checkForEnvFile();

    // Start with provided args
    const params = {
      sourceGuid: args.sourceGuid as string,
      targetGuid: args.targetGuid as string,
      locale: args.locale as string,
      channel: args.channel as string,
    };

    // Fill in from .env file if missing
    if (envCheck.hasEnvFile) {
      if (!params.sourceGuid && envCheck.guid) {
        params.sourceGuid = envCheck.guid; // For all commands
      }
      if (!params.locale && envCheck.locales && envCheck.locales.length > 0) {
        params.locale = envCheck.locales[0];
      }
      if (!params.channel && envCheck.channel) {
        params.channel = envCheck.channel;
      }
    }

    // Validate required fields
    const errors: string[] = [];

    for (const field of requiredFields) {
      if (!params[field as keyof typeof params]) {
        switch (field) {
          case "sourceGuid":
            errors.push(
              "Please provide a sourceGuid or ensure you are in a directory with a valid .env file containing a GUID."
            );
            break;
          case "targetGuid":
            errors.push("Please provide a targetGuid.");
            break;
          case "locale":
            errors.push("Please provide a locale or ensure AGILITY_LOCALES is in your .env file.");
            break;
          case "channel":
            errors.push("Please provide a channel name.");
            break;
          default:
            errors.push(`Missing required parameter: ${field}`);
        }
      }
    }

    if (errors.length > 0) {
      throw new Error(errors.join("\n"));
    }

    return params;
  }

  /**
   * Setup authentication for pull operations
   * Handles single instance authentication and API key retrieval
   */
  async setupPullAuthentication(
    guid: string,
    isPreview: boolean,
    userBaseUrl?: string
  ): Promise<{ mgmtApiOptions: mgmtApi.Options; apiKeyForPull: string }> {
    // Verify base authentication
    const isAuthorized = await this.checkAuthorization();
    if (!isAuthorized) {
      throw new Error("Authentication failed. Please run 'agility login' first.");
    }

    // Check user access to instance
    const user = await this.getUser(guid);
    if (!user) {
      throw new Error(
        `Could not retrieve user details for instance ${guid}. Please ensure it's a valid GUID and you have access.`
      );
    }

    // Set up management API options
    const mgmtApiOptions = new mgmtApi.Options();
    mgmtApiOptions.token = await this.getToken();

    const determinedMgmtBaseUrl = this.determineBaseUrl(guid);
    mgmtApiOptions.baseUrl = userBaseUrl || determinedMgmtBaseUrl;

    // Get appropriate API key for pull operation
    const previewKey = await this.getPreviewKey(guid);
    const fetchKey = await this.getFetchKey(guid);
    const apiKeyForPull = isPreview ? previewKey : fetchKey;

    if (!apiKeyForPull) {
      throw new Error(
        `Could not retrieve the required API key (preview: ${isPreview}) for instance ${guid}. Check API key configuration in Agility.`
      );
    }

    return { mgmtApiOptions, apiKeyForPull };
  }
}
