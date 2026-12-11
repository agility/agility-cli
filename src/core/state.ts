/**
 * Centralized state management for Agility CLI
 * Simple state object that gets populated from argv and referenced throughout the app
 */

import * as mgmtApi from "@agility/management-sdk";
import fs from "fs";
import path from "path";
import { Logs, OperationType, EntityType } from "./logs";
import { Options } from "@agility/management-sdk";
import { PageSyncScope } from "../types/pageScope";

export interface State {
  // Environment modes
  dev: boolean;

  // UI modes
  headless: boolean;
  verbose: boolean;

  // Instance/Connection
  sourceGuid: string; // Source instance GUID
  targetGuid: string; // Target instance GUID
  locale: string[]; // Array of locales (for backward compatibility / user-specified)
  availableLocales: string[]; // Detected locales from getLocales() during auth
  guidLocaleMap: Map<string, string[]>; // Per-GUID locale mapping for matrix operations
  channel: string;
  preview: boolean; // Always true - operations read from preview environment
  elements: string;

  // File system
  rootPath: string; // Fixed root path for all file operations ("agility-files")

  // Network/Security
  baseUrl?: string; // Resolved Management API URL (derived, not user-set)

  // Operation control
  overwrite: boolean;
  syncDeletes: boolean; // Delete from the target what was deleted in the source since the last sync
  allowMassDeletes: boolean; // Lift the --syncDeletes mass-delete guard
  security: "roles" | "where" | "none"; // --security: which component availability rules a sync copies (PROD-2914)
  preflight: boolean; // Preflight mode - report planned sync actions without writing to target/mappings
  fullPull: boolean; // PROD-2614: discard content sync tokens and do a full content re-pull that removes stale local files
  jsonSummary: string; // Path to write the machine-readable run summary to; empty = disabled
  events: string; // Path to append progress events (JSON lines) to; empty = disabled

  // Workflow operation control
  operationType?: string; // Workflow operation: publish, unpublish, approve, decline, requestApproval
  autoPublish: string; // Auto-publish after sync: 'content', 'pages', 'both', or '' (disabled)

  // Explicit ID overrides (bypass mappings lookup)
  explicitContentIDs: number[]; // Target content IDs to process directly
  explicitPageIDs: number[]; // Target page IDs to process directly

  // Model-specific
  models: string;
  modelsWithDeps: string;

  // Page-specific (PROD-2546): raw --pages selectors, and the scope they resolve to.
  // The resolved scope is populated once per run, after the pull and before any push.
  pages: string;
  pageScope?: PageSyncScope;

  // Container-specific (PROD-2547): the raw --containers selectors. Unlike --pages, there is no
  // resolved scope on state: the container scope is threaded straight to the data loader, and
  // nothing further down the push path needs to see it.
  containers: string;

  // Content-specific
  contentItems?: string;

  // Computed UI modes (set by auth.init())
  useHeadless?: boolean;
  useVerbose?: boolean;

  // Auth/API objects (set by auth.init())
  mgmtApiOptions?: any;
  user?: any;
  apiKeyForPull?: string;
  previewKey?: string;
  fetchKey?: string;
  currentWebsite?: any;

  // API Keys for download operations (simplified approach)
  sourceApiKeys: { previewKey: string; fetchKey: string } | null;
  targetApiKeys: { previewKey: string; fetchKey: string } | null;

  // Cached API client instance (to prevent connection pool exhaustion)
  cachedApiClient?: mgmtApi.ApiClient;

  // Centralized logger instance
  logger?: Logs;
  loggerRegistry: Map<string, Logs>; // New: Registry for per-GUID loggers

  // Legacy fields (for backward compatibility)
  token: string | null;
  localServer: string;
  isAgilityDev: boolean;

  // Push/Pull/Sync flags
  isPush: boolean;
  isPull: boolean;
  isSync: boolean;

  // Reverse sync (PROD-2526): push the original target back to the original source while
  // reusing the forward sync's mapping files. When enabled, sourceGuid/targetGuid are the
  // SWAPPED pair the pipeline runs against, and mappingPair is the ORIGINAL pair that names
  // the on-disk mapping directory. fileOperations transposes source*/target* fields on
  // read/write so the files stay in their original orientation.
  reverseSync: boolean;
  mappingPair?: { sourceGuid: string; targetGuid: string };

  // Failed content registry - tracks content items that failed during sync
  // Used by page pusher to provide better error messages when content mappings are missing.
  // Keyed by `${locale}:${contentID}` (PROD-2542) so a failure in one locale never labels another.
  failedContentRegistry: Map<string, { referenceName: string; error: string; locale: string }>;

  // Saved targets - the target entity each pusher saved this run (or, for models in preflight, the
  // definition it would save), by kind, then by SOURCE ID. The mappers' getMappedEntity(…, "target")
  // read this before the target cache on disk, which holds the target as pulled at the start of the
  // run and is stale for anything saved since. Generalizes PROD-2542's model registry and replaces
  // PROD-2346's container cache write; preflight cannot write files, but can record a plan here.
  savedTargets: Map<SavedTargetKind, Map<number, SavedTarget>>;

  // Held-back template registry - source template names whose mapped target template is gone and
  // was not recreated (no --overwrite). Used by page pusher to skip pages that depend on them.
  heldBackTemplateRegistry: Map<string, string>;

  // Deferred model disables (PROD-2914) - source IDs of models created this run whose source is
  // disabled (`isVisible: false`). They're created enabled and disabled after the pages, so the
  // run's own page saves can place them (on a new target every placement counts as new).
  deferredModelDisables: Set<number>;

  // Other-locale staging registry (PROD-2782) - pages that a save in one locale put in staging in
  // another locale, keyed by that other locale, then by target page ID. Auto-publish republishes
  // them; without auto-publish they are reported as warnings.
  otherLocaleStagingRegistry: Map<string, Map<number, OtherLocaleStagingEntry>>;
  // "locale:targetPageID" for pages whose own save in that locale failed this run - never republished
  otherLocaleStagingBlocked: Set<string>;
}

export interface OtherLocaleStagingEntry {
  targetPageID: number;
  pageName: string;
  /** The locale whose save put this page in staging. */
  savedLocale: string;
  /** What put it in staging, when not a save (e.g. "page move", PROD-3164). */
  cause?: string;
}

// Global state - populated from argv and referenced throughout the app
export const state: State = {
  // Environment modes
  dev: false,

  // UI modes
  headless: false,
  verbose: false,

  // Instance/Connection
  sourceGuid: "",
  targetGuid: "",
  locale: [],
  availableLocales: [],
  guidLocaleMap: new Map(),
  sourceApiKeys: null,
  targetApiKeys: null,
  channel: "website",
  preview: true,
  elements: "Models,Galleries,Assets,Containers,Content,Templates,Pages,Sitemaps,UrlRedirections",

  // File system
  rootPath: "agility-files",

  // Network/Security
  baseUrl: undefined,

  // Operation control
  overwrite: false,
  syncDeletes: false,
  security: "roles",
  allowMassDeletes: false,
  preflight: false,
  fullPull: false,
  jsonSummary: "",
  events: "",
  autoPublish: "", // Empty string = disabled

  // Explicit ID overrides (bypass mappings lookup)
  explicitContentIDs: [],
  explicitPageIDs: [],

  // Model-specific
  models: "",
  modelsWithDeps: "",

  // Page-specific
  pages: "",
  pageScope: undefined,

  // Container-specific
  containers: "",

  // Content-specific
  contentItems: undefined,

  // Cached API client instance (to prevent connection pool exhaustion)
  cachedApiClient: undefined,

  // Centralized logger instance
  logger: undefined,
  loggerRegistry: new Map(),

  // Legacy fields (for backward compatibility)
  token: null,
  localServer: "",
  isAgilityDev: false,
  isPush: false,
  isPull: false,
  isSync: false,
  reverseSync: false,
  mappingPair: undefined,

  // Failed content registry - tracks content items that failed during sync
  failedContentRegistry: new Map(),

  // Saved targets - target entities saved (or, for models in preflight, planned) during this run
  savedTargets: new Map(),

  // Held-back template registry - templates whose mapped target is gone and was not recreated
  heldBackTemplateRegistry: new Map(),

  // Deferred model disables - models created this run, to disable after the pages (PROD-2914)
  deferredModelDisables: new Set(),

  // Other-locale staging registry - pages a save in one locale put in staging in another (PROD-2782)
  otherLocaleStagingRegistry: new Map(),
  otherLocaleStagingBlocked: new Set(),
};

/**
 * Set state from command line arguments
 */
export function setState(argv: any) {
  // Environment modes
  if (argv.dev !== undefined) state.dev = argv.dev;

  // UI modes
  if (argv.headless !== undefined) state.headless = argv.headless;
  if (argv.verbose !== undefined) state.verbose = argv.verbose;

  // Instance/Connection
  if (argv.sourceGuid !== undefined) {
    if (argv.sourceGuid.includes(",")) {
      throw new Error(
        `--sourceGuid no longer supports multiple comma-separated GUIDs (got "${argv.sourceGuid}"). Each run now handles exactly one source instance.`
      );
    }
    state.sourceGuid = argv.sourceGuid;
  }

  if (argv.targetGuid !== undefined) {
    if (argv.targetGuid.includes(",")) {
      throw new Error(
        `--targetGuid no longer supports multiple comma-separated GUIDs (got "${argv.targetGuid}"). Each run now handles exactly one target instance.`
      );
    }
    state.targetGuid = argv.targetGuid;
  }

  // Multi-locale parsing logic
  if (argv.locales !== undefined) {
    if (argv.locales.trim() === "") {
      // Empty string = auto-detection
      state.locale = [];
    } else if (argv.locales.includes(",") || argv.locales.includes(" ")) {
      // Multi-locale specification
      state.locale = argv.locales
        .split(/[,\s]+/)
        .map((l: string) => l.trim())
        .filter((l: string) => l.length > 0);
    } else {
      // Single locale
      state.locale = [argv.locales];
    }
  }

  if (argv.channel !== undefined) state.channel = argv.channel;
  if (argv.elements !== undefined) state.elements = argv.elements;

  // File system - the --rootPath CLI flag was removed, so this is only set
  // programmatically (e.g. tests overriding the root for an isolated temp dir).
  if (argv.rootPath !== undefined) state.rootPath = argv.rootPath;

  // Operation control
  if (argv.overwrite !== undefined) state.overwrite = argv.overwrite;
  if (argv.syncDeletes !== undefined) state.syncDeletes = argv.syncDeletes;
  if (argv.allowMassDeletes !== undefined) state.allowMassDeletes = argv.allowMassDeletes;
  if (argv.security !== undefined) state.security = argv.security;

  // Operation control (preflight)
  if (argv.preflight !== undefined) state.preflight = argv.preflight;

  // Full content re-pull (PROD-2614)
  if (argv.fullPull !== undefined) state.fullPull = argv.fullPull;

  // Machine-readable run summary
  if (argv.jsonSummary !== undefined) state.jsonSummary = String(argv.jsonSummary);
  if (argv.events !== undefined) state.events = String(argv.events);

  // Workflow operation control
  if (argv.operationType !== undefined) state.operationType = argv.operationType;
  if (argv.autoPublish !== undefined) state.autoPublish = argv.autoPublish;

  // Explicit ID overrides - parse comma-separated strings into number arrays
  if (argv.contentIDs !== undefined && argv.contentIDs !== "") {
    state.explicitContentIDs = String(argv.contentIDs)
      .split(",")
      .map((id: string) => parseInt(id.trim(), 10))
      .filter((id: number) => !isNaN(id) && id > 0);
  }
  if (argv.pageIDs !== undefined && argv.pageIDs !== "") {
    state.explicitPageIDs = String(argv.pageIDs)
      .split(",")
      .map((id: string) => parseInt(id.trim(), 10))
      .filter((id: number) => !isNaN(id) && id > 0);
  }

  // Direct array assignment for programmatic use (e.g., auto-publish)
  if (argv.explicitContentIDs !== undefined && Array.isArray(argv.explicitContentIDs)) {
    state.explicitContentIDs = argv.explicitContentIDs;
  }
  if (argv.explicitPageIDs !== undefined && Array.isArray(argv.explicitPageIDs)) {
    state.explicitPageIDs = argv.explicitPageIDs;
  }

  // Model-specific
  if (argv.models !== undefined) state.models = argv.models;
  if (argv.modelsWithDeps !== undefined) state.modelsWithDeps = argv.modelsWithDeps;

  // Page-specific (PROD-2546)
  if (argv.pages !== undefined) state.pages = argv.pages;

  // Container-specific (PROD-2547)
  if (argv.containers !== undefined) state.containers = argv.containers;

  // Content-specific
  if (argv.contentItems !== undefined) state.contentItems = argv.contentItems;

  // Token authentication
  if (argv.token !== undefined) state.token = argv.token;
}

/**
 * Prime state from .env file before setState() is called
 * This allows .env values to be overridden by command line arguments
 */
export function primeFromEnv(): { hasEnvFile: boolean; primedValues: string[] } {
  const envFiles = [".env", ".env.local", ".env.development", ".env.production"];
  const primedValues: string[] = [];

  // Match KEY=value only on uncommented lines (line start or after newline, optional whitespace, no #)
  const uncommentedLine = (key: string) => new RegExp(`(?:^|\\n)\\s*${key}=([^\\n]+)`, "m");

  for (const envFile of envFiles) {
    const envPath = path.join(process.cwd(), envFile);
    if (fs.existsSync(envPath)) {
      const envContent = fs.readFileSync(envPath, "utf8");

      // Parse all relevant environment variables (uncommented lines only)
      const envVars = {
        AGILITY_GUID: envContent.match(uncommentedLine("AGILITY_GUID")),
        AGILITY_TARGET_GUID: envContent.match(uncommentedLine("AGILITY_TARGET_GUID")),
        AGILITY_WEBSITE: envContent.match(uncommentedLine("AGILITY_WEBSITE")),
        AGILITY_LOCALES: envContent.match(uncommentedLine("AGILITY_LOCALES")),
        AGILITY_OVERWRITE: envContent.match(uncommentedLine("AGILITY_OVERWRITE")),

        AGILITY_VERBOSE: envContent.match(uncommentedLine("AGILITY_VERBOSE")),
        AGILITY_HEADLESS: envContent.match(uncommentedLine("AGILITY_HEADLESS")),
        AGILITY_ELEMENTS: envContent.match(uncommentedLine("AGILITY_ELEMENTS")),
        AGILITY_DEV: envContent.match(uncommentedLine("AGILITY_DEV")),

        AGILITY_MODELS: envContent.match(uncommentedLine("AGILITY_MODELS")),
        AGILITY_TOKEN: envContent.match(uncommentedLine("AGILITY_TOKEN")),
      };

      // Only prime state values that aren't already set from command line
      if (envVars.AGILITY_GUID && envVars.AGILITY_GUID[1] && !state.sourceGuid) {
        state.sourceGuid = envVars.AGILITY_GUID[1].trim();
        primedValues.push("sourceGuid");
      }

      if (envVars.AGILITY_WEBSITE && envVars.AGILITY_WEBSITE[1] && !state.channel) {
        state.channel = envVars.AGILITY_WEBSITE[1].trim();
        primedValues.push("channel");
      }

      if (envVars.AGILITY_LOCALES && envVars.AGILITY_LOCALES[1] && state.locale.length === 0) {
        state.locale = envVars.AGILITY_LOCALES[1].trim().split(",");
        primedValues.push("locale");
      }

      // Handle boolean flags - prefer command line args over .env
      if (envVars.AGILITY_OVERWRITE && envVars.AGILITY_OVERWRITE[1] && state.overwrite === undefined) {
        state.overwrite = envVars.AGILITY_OVERWRITE[1].trim().toLowerCase() === "true";
        primedValues.push("overwrite");
      }

      if (envVars.AGILITY_VERBOSE && envVars.AGILITY_VERBOSE[1] && state.verbose === undefined) {
        state.verbose = envVars.AGILITY_VERBOSE[1].trim().toLowerCase() === "true";
        primedValues.push("verbose");
      }

      if (envVars.AGILITY_HEADLESS && envVars.AGILITY_HEADLESS[1] && state.headless === undefined) {
        state.headless = envVars.AGILITY_HEADLESS[1].trim().toLowerCase() === "true";
        primedValues.push("headless");
      }

      if (envVars.AGILITY_ELEMENTS && envVars.AGILITY_ELEMENTS[1] && !state.elements) {
        state.elements = envVars.AGILITY_ELEMENTS[1].trim();
        primedValues.push("elements");
      }

      // Additional system args
      if (envVars.AGILITY_TARGET_GUID && envVars.AGILITY_TARGET_GUID[1] && !state.targetGuid) {
        state.targetGuid = envVars.AGILITY_TARGET_GUID[1].trim();
        primedValues.push("targetGuid");
      }

      if (envVars.AGILITY_DEV && envVars.AGILITY_DEV[1] && state.dev === undefined) {
        state.dev = envVars.AGILITY_DEV[1].trim().toLowerCase() === "true";
        primedValues.push("dev");
      }

      if (envVars.AGILITY_MODELS && envVars.AGILITY_MODELS[1] && !state.models) {
        state.models = envVars.AGILITY_MODELS[1].trim();
        primedValues.push("models");
      }

      if (envVars.AGILITY_TOKEN && envVars.AGILITY_TOKEN[1] && !state.token) {
        // Strip quotes from token value if present
        let tokenValue = envVars.AGILITY_TOKEN[1].trim();
        if (
          (tokenValue.startsWith('"') && tokenValue.endsWith('"')) ||
          (tokenValue.startsWith("'") && tokenValue.endsWith("'"))
        ) {
          tokenValue = tokenValue.slice(1, -1).trim();
        }
        // Only prime token when we actually have a non-empty value
        if (tokenValue.length > 0) {
          state.token = tokenValue;
          process.env.AGILITY_TOKEN = tokenValue;
          primedValues.push("token");
        }
      }

      if (primedValues.length > 0) {
        return { hasEnvFile: true, primedValues };
      }
    }
  }

  return { hasEnvFile: false, primedValues: [] };
}

/**
 * Reset state to default values (called at start of each command)
 * Prevents contamination between command executions
 */
export function resetState() {
  // Environment modes
  state.dev = false;

  // UI modes
  state.headless = false;
  state.verbose = false;

  // Instance/Connection
  state.sourceGuid = "";
  state.targetGuid = "";
  state.locale = [];
  state.availableLocales = [];
  state.guidLocaleMap = new Map();
  state.sourceApiKeys = null;
  state.targetApiKeys = null;
  state.channel = "website";
  state.preview = true;
  state.elements = "Models,Galleries,Assets,Containers,Content,Templates,Pages,Sitemaps,UrlRedirections";

  // File system
  state.rootPath = "agility-files";

  // Network/Security
  state.baseUrl = undefined;

  // Operation control
  state.overwrite = false;
  state.syncDeletes = false;
  state.allowMassDeletes = false;
  state.security = "roles";
  state.preflight = false;
  state.fullPull = false;
  state.jsonSummary = "";
  state.events = "";

  // Workflow operation control
  state.operationType = undefined;
  state.autoPublish = "";

  // Explicit ID overrides
  state.explicitContentIDs = [];
  state.explicitPageIDs = [];

  // Model-specific
  state.models = "";
  state.modelsWithDeps = "";

  // Page-specific
  state.pages = "";
  state.pageScope = undefined;

  // Container-specific
  state.containers = "";

  // Content-specific
  state.contentItems = undefined;

  // Clear computed properties
  state.useHeadless = undefined;
  state.useVerbose = undefined;

  // Clear auth/API objects
  state.mgmtApiOptions = undefined;
  state.user = undefined;
  state.apiKeyForPull = undefined;
  state.previewKey = undefined;
  state.fetchKey = undefined;
  state.currentWebsite = undefined;

  // Legacy fields
  state.token = null;
  state.localServer = "";
  state.isAgilityDev = false;

  // Reverse sync
  state.reverseSync = false;
  state.mappingPair = undefined;

  // Run-scoped saved target entities
  state.savedTargets = new Map();
  state.deferredModelDisables = new Set();
}

/**
 * Enable reverse sync (PROD-2526).
 *
 * Call AFTER setState() has populated sourceGuid/targetGuid from the ORIGINAL (forward) pair,
 * and BEFORE auth runs, because auth pins the Management API base URL to state.targetGuid.
 *
 * Records the original pair as `mappingPair` (so mapping files keep their
 * `mappings/{origSource}-{origTarget}` directory and orientation) and swaps
 * sourceGuid/targetGuid so the unchanged push pipeline pushes original target → original source.
 */
export function enableReverseSync(): void {
  if (!state.sourceGuid || !state.targetGuid) {
    throw new Error("reverse-sync requires both --sourceGuid and --targetGuid (the original sync pair)");
  }
  if (state.sourceGuid === state.targetGuid) {
    throw new Error("reverse-sync requires two different instances (sourceGuid equals targetGuid)");
  }

  state.mappingPair = { sourceGuid: state.sourceGuid, targetGuid: state.targetGuid };

  const originalSource = state.sourceGuid;
  state.sourceGuid = state.targetGuid;
  state.targetGuid = originalSource;

  state.reverseSync = true;
  state.isSync = true;
}

/**
 * Get the current state
 */
export function getState() {
  return state;
}

/**
 * Get or create ApiClient - reuses cached instance to prevent connection pool exhaustion
 * This ensures the client always uses current auth state while maintaining connection efficiency
 */
export function getApiClient(): mgmtApi.ApiClient {
  // Check if we already have a cached client
  if (state.cachedApiClient) {
    return state.cachedApiClient;
  }

  // Create new client using current auth state
  if (!state.mgmtApiOptions) {
    // throw new Error('Management API options not initialized. Call auth.init() first.');
  }

  if (!state.mgmtApiOptions && !state.token) {
    throw new Error("Management API options not initialized. Call auth.init() first.");
  } else if (!state.mgmtApiOptions && state.token) {
    state.mgmtApiOptions = new Options();
    state.mgmtApiOptions.token = state.token;
    // Ensure baseUrl is set for local/dev/preprod modes
    if (state.baseUrl) {
      state.mgmtApiOptions.baseUrl = state.baseUrl;
    }
  }
  // Create and cache the client
  state.cachedApiClient = new mgmtApi.ApiClient(state.mgmtApiOptions);
  return state.cachedApiClient;
}

/**
 * @deprecated Use getApiClient() instead - this function is kept for backward compatibility
 */
export function createApiClient(): mgmtApi.ApiClient {
  return getApiClient();
}

/**
 * Clear the cached API client - forces creation of new instance on next getApiClient() call
 */
export function clearApiClient(): void {
  state.cachedApiClient = undefined;
}

/**
 * Get computed UI mode based on state
 */
export function getUIMode() {
  const useHeadless = state.headless;
  const useVerbose = !useHeadless && state.verbose;

  return {
    useHeadless,
    useVerbose,
  };
}

/**
 * Get API keys for a specific GUID
 */
export function getApiKeysForGuid(guid: string): { previewKey: string; fetchKey: string } | null {
  if (guid === state.sourceGuid) return state.sourceApiKeys;
  if (guid === state.targetGuid) return state.targetApiKeys;
  return null;
}

/**
 * Get all API keys
 */
export function getAllApiKeys(): Array<{ guid: string; previewKey: string; fetchKey: string }> {
  const keys: Array<{ guid: string; previewKey: string; fetchKey: string }> = [];
  if (state.sourceGuid && state.sourceApiKeys) {
    keys.push({ guid: state.sourceGuid, ...state.sourceApiKeys });
  }
  if (state.targetGuid && state.targetApiKeys) {
    keys.push({ guid: state.targetGuid, ...state.targetApiKeys });
  }
  return keys;
}

/**
 * Validate locale format (e.g., en-us, fr-ca, es-es)
 */
export function validateLocaleFormat(locale: string): boolean {
  const localeRegex = /^[a-z]{2}-[a-z]{2}$/i;
  return localeRegex.test(locale);
}

/**
 * Validate array of locales and return valid/invalid splits
 */
export function validateLocales(locales: string[]): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const locale of locales) {
    if (validateLocaleFormat(locale)) {
      valid.push(locale);
    } else {
      invalid.push(locale);
    }
  }

  return { valid, invalid };
}

/**
 * Initialize centralized logger for the current operation
 */
export function initializeLogger(operationType: OperationType): Logs {
  state.logger = new Logs(operationType);

  // Configure based on current state
  state.logger.configure({
    logToConsole: !state.headless,
    logToFile: true,
    showColors: !state.headless,
    useStructuredFormat: true,
  });

  return state.logger;
}

/**
 * Initialize a per-GUID logger for parallel operations
 */
export function initializeGuidLogger(guid: string, operationType: OperationType, entityType?: EntityType): Logs {
  if (!state.loggerRegistry) {
    state.loggerRegistry = new Map();
  }

  const logger = new Logs(operationType, entityType, guid);

  // Configure based on current state
  logger.configure({
    logToConsole: !state.headless,
    logToFile: true,
    showColors: !state.headless,
    useStructuredFormat: true,
  });

  state.loggerRegistry.set(guid, logger);
  return logger;
}

/**
 * Get logger for a specific GUID
 */
export function getLoggerForGuid(guid: string): Logs | null {
  if (!state.loggerRegistry) {
    return null;
  }

  const logger = state.loggerRegistry.get(guid);
  if (logger && !logger.getGuid()) {
    // Ensure the logger has the GUID set
    logger.setGuid(guid);
  }

  return logger || null;
}

/**
 * Get the current global logger instance
 */
export function getLogger(): Logs | null {
  return state.logger || null;
}

/**
 * Save and clear a specific GUID logger
 */
export function finalizeGuidLogger(guid: string): string | null {
  if (state.loggerRegistry && state.loggerRegistry.has(guid)) {
    const guidLogger = state.loggerRegistry.get(guid);
    if (guidLogger) {
      const result = guidLogger.saveLogs();
      state.loggerRegistry.delete(guid);
      return result;
    }
  }
  return null;
}

/**
 * Finalize and save the global logger
 */
export function finalizeLogger(): string | null {
  if (state.logger) {
    const result = state.logger.saveLogs();
    state.logger = undefined;

    // Return result without automatically displaying it
    // The calling code will handle display if needed
    return result;
  }
  return null;
}

export function startTimer(): void {
  if (state.logger) {
    state.logger.startTimer();
  }
}

export function endTimer(): void {
  if (state.logger) {
    state.logger.endTimer();
  }
}

/**
 * Clear the current logger from state
 */
export function clearLogger(): void {
  state.logger = undefined;
}

// ============================================================================
// Failed Content Registry
// Tracks content items that failed during sync so page pusher can provide
// better error messages when content mappings are missing
// ============================================================================

function failedContentKey(contentID: number, locale: string): string {
  return `${(locale || "").toLowerCase()}:${contentID}`;
}

/**
 * Register a failed content item
 * @param contentID - The source content ID that failed
 * @param referenceName - The reference name of the content item
 * @param error - The error message
 * @param locale - The locale being processed (part of the key, PROD-2542)
 */
export function registerFailedContent(contentID: number, referenceName: string, error: string, locale: string): void {
  state.failedContentRegistry.set(failedContentKey(contentID, locale), { referenceName, error, locale });
}

/**
 * Look up a failed content item by its source content ID in a locale
 * @param contentID - The source content ID to look up
 * @param locale - The locale being processed; a failure registered for another locale is not returned
 * @returns The failure info if found, or undefined
 */
export function getFailedContent(
  contentID: number,
  locale: string
): { referenceName: string; error: string; locale: string } | undefined {
  return state.failedContentRegistry.get(failedContentKey(contentID, locale));
}

/**
 * Clear the failed content registry (should be called at start of each sync)
 */
export function clearFailedContentRegistry(): void {
  state.failedContentRegistry.clear();
}

// ============================================================================
// Saved target entities
// ============================================================================

/**
 * Entity kinds whose save returns the complete target entity, so the saved copy can stand in for the
 * pulled one. Content items and pages are deliberately not here: their pushers only hold a partial
 * target (the payload plus the new ID and version), and their pulled target copy is what conflict
 * detection compares against (hasTargetChanged, PROD-2628).
 */
export type SavedTargetKind = "model" | "container" | "template" | "gallery" | "asset";

export interface SavedTarget {
  entity: any;
  sourceReferenceName?: string;
}

/**
 * Record the target entity saved this run for the source entity `sourceID`. A later save of the same
 * source entity replaces it.
 */
export function recordSavedTarget(
  kind: SavedTargetKind,
  sourceID: number,
  entity: any,
  sourceReferenceName?: string
): void {
  if (sourceID == null || !entity) return;
  let saved = state.savedTargets.get(kind);
  if (!saved) {
    saved = new Map();
    state.savedTargets.set(kind, saved);
  }
  saved.set(sourceID, { entity, sourceReferenceName });
}

/** The target entity saved this run for the source entity `sourceID`, if any. */
export function getSavedTarget(kind: SavedTargetKind, sourceID: number): any | undefined {
  if (sourceID == null) return undefined;
  return state.savedTargets.get(kind)?.get(sourceID)?.entity;
}

/**
 * The target entity saved this run for the source entity with this referenceName (case-insensitive),
 * if any. For callers that know a source entity only by name, e.g. content validation, which has the
 * item's definitionName and, in preflight, a model that has no mapping yet.
 */
export function getSavedTargetBySourceReferenceName(
  kind: SavedTargetKind,
  sourceReferenceName: string
): any | undefined {
  if (!sourceReferenceName) return undefined;
  const name = sourceReferenceName.toLowerCase();
  const saved = state.savedTargets.get(kind);
  if (!saved) return undefined;
  return Array.from(saved.values()).find((s) => s.sourceReferenceName?.toLowerCase() === name)?.entity;
}

/** Clear the saved target entities (called at start of each sync). */
export function clearSavedTargets(): void {
  state.savedTargets.clear();
}

/**
 * PROD-2914: register a model created this run whose source is disabled (`isVisible: false`). The
 * model pusher creates it enabled, and the component availability phase disables it after the
 * pages, so the run's own page saves aren't rejected for placing a disabled component.
 * @param sourceModelID - The source model ID
 */
export function registerDeferredModelDisable(sourceModelID: number): void {
  if (sourceModelID == null) return;
  state.deferredModelDisables.add(sourceModelID);
}

/** Source IDs of the models registered by registerDeferredModelDisable this run. */
export function getDeferredModelDisables(): number[] {
  return Array.from(state.deferredModelDisables);
}

/** Clear the deferred model disables (called at start of each sync). */
export function clearDeferredModelDisables(): void {
  state.deferredModelDisables.clear();
}

/**
 * Register a source template that was held back because its mapped target template no longer
 * exists and --overwrite was not set
 * @param pageTemplateName - The source template name (what pages reference in templateName)
 * @param reason - Why it was held back
 */
export function registerHeldBackTemplate(pageTemplateName: string, reason: string): void {
  state.heldBackTemplateRegistry.set(pageTemplateName, reason);
}

/**
 * Look up a held-back template by its source template name
 * @returns The reason it was held back, or undefined
 */
export function getHeldBackTemplate(pageTemplateName: string): string | undefined {
  return state.heldBackTemplateRegistry.get(pageTemplateName);
}

/**
 * Clear the held-back template registry (should be called at start of each sync)
 */
export function clearHeldBackTemplateRegistry(): void {
  state.heldBackTemplateRegistry.clear();
}

/**
 * Record a page that a save in another locale put in staging in `locale` (PROD-2782)
 * @param locale - The locale the page went to staging in
 * @param entry - The target page and the locale whose save caused it
 */
export function registerOtherLocaleStaging(locale: string, entry: OtherLocaleStagingEntry): void {
  if (state.otherLocaleStagingBlocked.has(`${locale}:${entry.targetPageID}`)) return;
  let pages = state.otherLocaleStagingRegistry.get(locale);
  if (!pages) {
    pages = new Map();
    state.otherLocaleStagingRegistry.set(locale, pages);
  }
  pages.set(entry.targetPageID, entry);
}

/**
 * Never republish this page in `locale` this run - its own save in that locale failed. Drops it if
 * it was already recorded, and keeps a later save in another locale from recording it again.
 */
export function blockOtherLocaleStaging(locale: string, targetPageID: number): void {
  state.otherLocaleStagingRegistry.get(locale)?.delete(targetPageID);
  state.otherLocaleStagingBlocked.add(`${locale}:${targetPageID}`);
}

/**
 * The pages recorded for each locale, as arrays
 */
export function getOtherLocaleStaging(): Map<string, OtherLocaleStagingEntry[]> {
  const result = new Map<string, OtherLocaleStagingEntry[]>();
  state.otherLocaleStagingRegistry.forEach((pages, locale) => {
    if (pages.size > 0) result.set(locale, Array.from(pages.values()));
  });
  return result;
}

/**
 * Clear the other-locale staging registry (should be called at start of each sync)
 */
export function clearOtherLocaleStagingRegistry(): void {
  state.otherLocaleStagingRegistry.clear();
  state.otherLocaleStagingBlocked.clear();
}

/**
 * Get the CMS app URL based on environment
 * - dev/local/preprod: app-qa.publishwithagility.com
 * - prod: app.agilitycms.com
 */
export function getCmsAppUrl(): string {
  if (state.dev) {
    return "https://app-qa.publishwithagility.com";
  }
  return "https://app.agilitycms.com";
}

/**
 * Generate a link to a page in the CMS app
 */
export function getPageCmsLink(guid: string, locale: string, pageID: number): string {
  return `${getCmsAppUrl()}/instance/${guid}/${locale}/pages/page-${pageID}`;
}

/**
 * Generate a link to a content item in the CMS app
 * URL format: /content/item-{containerID}/listitem-{contentID}
 * The containerID can be arbitrary (using 0) - only the listitem ID matters for navigation
 */
export function getContentCmsLink(guid: string, locale: string, contentID: number): string {
  return `${getCmsAppUrl()}/instance/${guid}/${locale}/content/item-0/listitem-${contentID}`;
}

/**
 * Check if a content item file exists in source data
 */
export function contentExistsInSourceData(guid: string, locale: string, contentID: number): boolean {
  const fs = require("fs");
  const path = require("path");
  const contentPath = path.resolve(state.rootPath, guid, locale, "item", `${contentID}.json`);
  return fs.existsSync(contentPath);
}

/**
 * Check if a content item exists in another locale but not the current one.
 * Only considers API-known locales (state.availableLocales) so deleted locales
 * with leftover folders (e.g. DONOTUSE) are not treated as valid "other locale".
 * Returns the locale where it exists, or null if not found anywhere.
 */
export function contentExistsInOtherLocale(guid: string, currentLocale: string, contentID: number): string | null {
  const fs = require("fs");
  const path = require("path");

  const validLocales = (state.availableLocales || []).filter((l) => l !== currentLocale);
  if (validLocales.length === 0) return null;

  const guidPath = path.resolve(state.rootPath, guid);
  if (!fs.existsSync(guidPath)) return null;

  for (const locale of validLocales) {
    const contentPath = path.join(guidPath, locale, "item", `${contentID}.json`);
    if (fs.existsSync(contentPath)) {
      return locale;
    }
  }

  return null;
}
