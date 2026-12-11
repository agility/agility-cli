import { getState, initializeGuidLogger, finalizeGuidLogger } from "../../core/state";
import { fileOperations } from "../../core/fileOperations";
import ansiColors from "ansi-colors";
import { GuidDataLoader, GuidEntities, ModelFilterOptions } from "./guid-data-loader";
import { PusherResult, SourceData, FailureDetail } from "../../types/sourceData";
import { state } from "../../core/state";
import { PUSH_OPERATIONS, PushOperationsRegistry, PushOperationConfig } from "./push-operations-config";
import type { JsonSummaryPhase } from "../../core/json-summary";
import { emitStepEnd, emitStepStart } from "../../core/events";

export interface PushResults {
  successful: string[];
  failed: Array<{ operation: string; error: string }>;
  skipped: string[];
  totalDuration: number;
  sourceGuidProcessed: string;
  targetGuidProcessed: string;
  logFilePath?: string;
  totalSuccess: number;
  totalFailures: number;
  totalSkipped: number;
  publishableContentIds: number[];
  publishablePageIds: number[];
  // Per-locale tracking for proper batch workflow locale handling
  publishableContentIdsByLocale: Map<string, number[]>;
  publishablePageIdsByLocale: Map<string, number[]>;
  // Individual failure details for error summary
  failureDetails: FailureDetail[];
  // PROD-2316: non-blocking notices (e.g. page modules dropped due to unresolvable content)
  warningDetails: FailureDetail[];
  // Per-pusher breakdown, kept alongside the collapsed totals above. Locale-scoped phases run
  // once per locale, so an entry is identified by (operation, locale), not operation alone.
  // Consumed by --jsonSummary; the console summary still reads the totals.
  phases: JsonSummaryPhase[];
}

export interface PusherConfig {
  onOperationStart?: (operationName: string, sourceGuid: string, targetGuid: string) => void;
  onOperationComplete?: (operationName: string, sourceGuid: string, targetGuid: string, success: boolean) => void;
}

export class Pushers {
  private config: PusherConfig;
  private startTime: Date = new Date();
  private fileOps: fileOperations | null = null;

  constructor(config: PusherConfig = {}) {
    this.config = config;
    // Defer fileOps creation until we have a valid sourceGuid
    // This allows validation to provide a helpful error message first
    if (state.sourceGuid) {
      this.fileOps = new fileOperations(state.sourceGuid, null);
    }
  }

  /**
   * Execute all push operations for source to target GUID
   */
  async guidPusher(sourceGuid: string, targetGuid: string): Promise<PushResults> {
    const startTime = Date.now();

    const results: PushResults = {
      successful: [],
      failed: [],
      skipped: [],
      totalDuration: 0,
      sourceGuidProcessed: sourceGuid,
      targetGuidProcessed: targetGuid,
      totalSuccess: 0,
      totalFailures: 0,
      totalSkipped: 0,
      publishableContentIds: [],
      publishablePageIds: [],
      publishableContentIdsByLocale: new Map(),
      publishablePageIdsByLocale: new Map(),
      failureDetails: [],
      warningDetails: [],
      phases: [],
    };

    try {
      // Initialize GUID logger for this push operation
      initializeGuidLogger(sourceGuid, state.reverseSync ? "reverse-sync" : "push");

      // Execute all push operations for this GUID pair
      const pushResults = await this.executePushersInOrder(sourceGuid, targetGuid);

      // Consolidate results
      results.totalSuccess = pushResults.totalSuccess;
      results.totalFailures = pushResults.totalFailures;
      results.totalSkipped = pushResults.totalSkipped;
      results.publishableContentIds = pushResults.publishableContentIds;
      results.publishablePageIds = pushResults.publishablePageIds;
      results.publishableContentIdsByLocale = pushResults.publishableContentIdsByLocale;
      results.publishablePageIdsByLocale = pushResults.publishablePageIdsByLocale;
      results.failureDetails = pushResults.failureDetails;
      results.warningDetails = pushResults.warningDetails;
      results.phases = pushResults.phases;

      // Calculate final duration
      results.totalDuration = Date.now() - startTime;

      // Finalize the GUID logger (this creates the log file with source and target GUIDs)
      try {
        const logFilePath = finalizeGuidLogger(sourceGuid);
        if (logFilePath) {
          results.logFilePath = logFilePath;
        }
      } catch (logError: any) {
        console.error(`${sourceGuid}→${targetGuid}: Could not finalize log file - ${logError.message}`);
      }

      const duration = Math.floor(results.totalDuration / 1000);
      console.log(`${sourceGuid}→${targetGuid}: Completed in ${duration}s`);

      return results;
    } catch (error: any) {
      results.failed.push({ operation: "guid-orchestration", error: error.message });
      results.totalDuration = Date.now() - startTime;
      console.error(`${sourceGuid}→${targetGuid}: Failed - ${error.message}`);

      // Try to finalize log file even on error
      try {
        const logFilePath = finalizeGuidLogger(sourceGuid);
        if (logFilePath) {
          results.logFilePath = logFilePath;
        }
      } catch (logError: any) {
        console.error(`${sourceGuid}→${targetGuid}: Could not finalize log file - ${logError.message}`);
      }

      return results;
    }
  }

  /**
   * Orchestrate push operations (MAIN METHOD)
   */
  async instanceOrchestrator(): Promise<PushResults[]> {
    const { sourceGuid, targetGuid } = getState();

    if (!sourceGuid || !targetGuid) {
      throw new Error("No source or target GUID available for push operation");
    }

    console.log("--------------------------------");
    // console.log(`Starting push operations from ${sourceGuid} to ${targetGuid}`);
    // console.log(`Elements: ${elements}`);

    const result = await this.guidPusher(sourceGuid, targetGuid);

    return [result];
  }

  /**
   * Execute pushers in dependency order - moved from sync.ts
   */
  private async executePushersInOrder(
    sourceGuid: string,
    targetGuid: string
  ): Promise<{
    totalSuccess: number;
    totalFailures: number;
    totalSkipped: number;
    publishableContentIds: number[];
    publishablePageIds: number[];
    publishableContentIdsByLocale: Map<string, number[]>;
    publishablePageIdsByLocale: Map<string, number[]>;
    failureDetails: FailureDetail[];
    warningDetails: FailureDetail[];
    phases: JsonSummaryPhase[];
  }> {
    const { locale: locales, elements: stateElements } = state;
    const elements = stateElements.split(",");

    // Initialize results tracking
    let totalSuccess = 0;
    let totalFailures = 0;
    let totalSkipped = 0;
    const publishableContentIds: number[] = [];
    const publishablePageIds: number[] = [];
    // Per-locale tracking for proper batch workflow locale handling
    const publishableContentIdsByLocale = new Map<string, number[]>();
    const publishablePageIdsByLocale = new Map<string, number[]>();
    // Collect individual failure details
    const failureDetails: FailureDetail[] = [];
    // PROD-2316: collect non-blocking warning details
    const warningDetails: FailureDetail[] = [];
    // Per-pusher breakdown for --jsonSummary, recorded in execution order.
    const phases: JsonSummaryPhase[] = [];

    // PROD-2202: Models run FIRST so the model-mapping validation (the rename/reassignment
    // mismatch detection in pushModels) fails the sync before any galleries or assets are
    // written to the target. A doomed sync therefore aborts immediately, without touching the
    // target instance with gallery/asset uploads — failing fast and leaving the target untouched.
    // Models depend on nothing that follows, so hoisting them ahead of galleries/assets is
    // dependency-safe; the remaining relative order is unchanged (Containers→Content→Templates→
    // Pages still follow Models, since each depends on Models being pushed first).
    // URL redirections depend on nothing, so they run BEFORE templates: the template pusher
    // deliberately throws on mapping inconsistencies (rename protection), which aborts the rest
    // of the guid-level loop — redirections must not be collateral damage of that stop.
    // PROD-2914: component availability (placement rules, and disabling models this run created)
    // runs LAST, after the pages of every locale. The API checks each page's new placements
    // against the rules, and on a new target every placement is new, so rules in place before the
    // pages would reject pages that are valid on the source. Running after templates is also what
    // the rules need: they name page models and zones.
    // ORDER: Models → Galleries → Assets → Containers → URL Redirections → Content → Templates →
    // Pages → Model availability
    const pusherConfig = [
      PUSH_OPERATIONS.models,
      PUSH_OPERATIONS.galleries,
      PUSH_OPERATIONS.assets,
      PUSH_OPERATIONS.containers,
      PUSH_OPERATIONS.urlRedirections,
      PUSH_OPERATIONS.content,
      PUSH_OPERATIONS.templates,
      PUSH_OPERATIONS.pages,
      PUSH_OPERATIONS.modelAvailability,
    ];
    // Guid-level phases that must wait for the locale-level ones (see above).
    const afterLocalePhases = [PUSH_OPERATIONS.modelAvailability];

    // Prepare filtering options from state
    let filterOptions: ModelFilterOptions = {};

    // PROD-2546 / PROD-2547: selective page and container sync. Resolved and validated here —
    // before the first pusher runs — so a bad selector, or a page whose parent has never been
    // synced, stops the run with nothing written, and so the user sees the exact scope that is
    // about to be synced.
    const { parsePageSelectors } = await import("../pages/page-scope");
    const { parseContainerSelectors } = await import("../containers/container-scope");
    const pageSelectors = parsePageSelectors(state.pages);
    const containerSelectors = parseContainerSelectors(state.containers);

    const hasModelFilter =
      (state.models && state.models.trim().length > 0) ||
      (state.modelsWithDeps && state.modelsWithDeps.trim().length > 0);

    // --syncDeletes decides "deleted in the source" from what is absent in the source. A scoped run
    // narrows the source to part of the instance, so everything outside the scope would look
    // deleted. Refuse the combination before anything is written.
    if (state.syncDeletes && (pageSelectors.length > 0 || containerSelectors.length > 0 || hasModelFilter)) {
      throw new Error(
        "Sync deletes validation failed. --syncDeletes cannot be combined with --pages, --containers, --models " +
          "or --models-with-deps — a scoped run cannot tell a deleted entity from one outside the scope. " +
          "Run the deletes as a separate, unscoped sync (use --elements to limit the entity types)."
      );
    }

    if (pageSelectors.length > 0 && containerSelectors.length > 0) {
      throw new Error(
        "Page validation failed. --pages cannot be combined with --containers — each defines a " +
          "different sync scope. Run them as separate syncs."
      );
    }

    if (pageSelectors.length > 0) {
      if (hasModelFilter) {
        throw new Error(
          "Page validation failed. --pages cannot be combined with --models or --models-with-deps — " +
            "each defines a different sync scope. Run them as separate syncs."
        );
      }

      const { resolvePageSyncScope, printPageSyncScope } = await import("../pages/resolve-page-sync-scope");
      const pageScope = resolvePageSyncScope({
        sourceGuid,
        targetGuid,
        locales,
        selectors: pageSelectors,
      });

      printPageSyncScope(pageScope);
      state.pageScope = pageScope;
      filterOptions.pageScope = pageScope;
    } else if (containerSelectors.length > 0) {
      if (hasModelFilter) {
        throw new Error(
          "Container validation failed. --containers cannot be combined with --models or " +
            "--models-with-deps — each defines a different sync scope. Run them as separate syncs."
        );
      }

      const { resolveContainerSyncScope, printContainerSyncScope } =
        await import("../containers/resolve-container-sync-scope");
      const containerScope = await resolveContainerSyncScope({
        sourceGuid,
        targetGuid,
        locales,
        selectors: containerSelectors,
      });

      printContainerSyncScope(containerScope);
      filterOptions.containerScope = containerScope;
    } else {
      if (state.models && state.models.trim().length > 0) {
        filterOptions.models = state.models.split(",").map((m) => m.trim());
      }
      if (state.modelsWithDeps && state.modelsWithDeps.trim().length > 0) {
        filterOptions.modelsWithDeps = state.modelsWithDeps.split(",").map((m) => m.trim());
      }
    }

    // Reset logging flags for new operation
    const { GuidDataLoader } = await import("./guid-data-loader");
    const { ModelDependencyTreeBuilder } = await import("../models/model-dependency-tree-builder");
    GuidDataLoader.resetLoggingFlags();
    ModelDependencyTreeBuilder.resetLoggingFlags();

    // Load source and target data
    const sourceDataLoader = new GuidDataLoader(sourceGuid);
    const targetDataLoader = new GuidDataLoader(targetGuid);

    // PROD-3212: an empty source pull (Fetch API preview not ready) must stop the run before anything
    // is written, not "succeed" with nothing synced. Checked on the unscoped pull.
    const readinessKinds = [
      ...(elements.includes("Content") ? (["content"] as const) : []),
      ...(elements.includes("Pages") ? (["pages"] as const) : []),
    ];
    if (readinessKinds.length > 0) {
      const { checkSourceReadiness, readinessError, readinessWarnings, printReadinessIssues } =
        await import("./source-readiness");
      const { readMappingsForGuidPair } = await import("../mappers/mapping-reader");
      const counts = [];
      for (const locale of locales) {
        const pulled = await sourceDataLoader.loadGuidEntities(locale);
        const mapped = readMappingsForGuidPair(sourceGuid, targetGuid, [locale]);
        counts.push({
          locale,
          pulled: { content: pulled.content?.length ?? 0, pages: pulled.pages?.length ?? 0 },
          mapped: { content: mapped.contentMappings.length, pages: mapped.pageMappings.length },
        });
      }
      const issues = checkSourceReadiness(counts, [...readinessKinds]);
      printReadinessIssues(issues);
      warningDetails.push(...readinessWarnings(sourceGuid, issues));
      const error = readinessError(sourceGuid, issues);
      if (error) throw error;
    }

    // Do guid level ops first
    // TODO: use locale[0] as a temp locale THIS NEEDS TO BE REFACTORED
    try {
      const sourceData = await sourceDataLoader.loadGuidEntities(
        locales[0],
        Object.keys(filterOptions).length > 0 ? filterOptions : undefined
      );
      const targetData = await targetDataLoader.loadGuidEntities(locales[0]);

      for (const config of pusherConfig) {
        if (config === PUSH_OPERATIONS.pages || config === PUSH_OPERATIONS.content) continue;
        if (afterLocalePhases.includes(config)) continue;
        // Execute guid level op
        const result = await this.executePushOperation({
          config,
          sourceData,
          targetData,
          locale: locales[0],
          publishableContentIds,
          publishablePageIds,
          elements,
        });
        // Accumulate results from returned values
        totalSuccess += result.success;
        totalFailures += result.failures;
        totalSkipped += result.skipped;
        phases.push(result.phase);
        if (result.failureDetails) {
          failureDetails.push(...result.failureDetails);
        }
        if (result.warningDetails) {
          warningDetails.push(...result.warningDetails);
        }
      }
    } catch (error: any) {
      // Re-throw validation errors immediately to stop sync.
      // Matches any "<X> validation failed" halt (e.g. "Model validation failed",
      // "Page template validation failed") so every guard stops a partial push.
      if (error?.message?.includes("validation failed")) {
        throw error;
      }
      // For other errors, log but don't stop (legacy behavior for guid-level ops)
      console.error(ansiColors.yellow(`Warning during guid-level operations: ${error?.message || error}`));
    }

    // List order (PROD-2992) only touches a scoped run's lists, so keep the content each locale pushed.
    const isScoped = Object.keys(filterOptions).length > 0;
    const scopedContent = new Map<string, any[]>();

    // Do the locale level ops
    try {
      for (const config of pusherConfig) {
        if (config !== PUSH_OPERATIONS.pages && config !== PUSH_OPERATIONS.content) continue;

        for (const locale of locales) {
          const sourceData = await sourceDataLoader.loadGuidEntities(
            locale,
            Object.keys(filterOptions).length > 0 ? filterOptions : undefined
          );
          const targetData = await targetDataLoader.loadGuidEntities(locale);
          if (config === PUSH_OPERATIONS.content && isScoped) scopedContent.set(locale, sourceData.content || []);

          // Track IDs for this specific locale
          const localeContentIds: number[] = [];
          const localePageIds: number[] = [];

          const result = await this.executePushOperation({
            config,
            sourceData,
            targetData,
            locale,
            publishableContentIds: config === PUSH_OPERATIONS.content ? localeContentIds : publishableContentIds,
            publishablePageIds: config === PUSH_OPERATIONS.pages ? localePageIds : publishablePageIds,
            elements,
          });
          // Accumulate results from returned values
          totalSuccess += result.success;
          totalFailures += result.failures;
          totalSkipped += result.skipped;
          phases.push(result.phase);
          if (result.failureDetails) {
            failureDetails.push(...result.failureDetails);
          }
          if (result.warningDetails) {
            warningDetails.push(...result.warningDetails);
          }

          // Store per-locale IDs and also add to combined list
          if (config === PUSH_OPERATIONS.content && localeContentIds.length > 0) {
            const existing = publishableContentIdsByLocale.get(locale) || [];
            publishableContentIdsByLocale.set(locale, [...existing, ...localeContentIds]);
            publishableContentIds.push(...localeContentIds);
          }
          if (config === PUSH_OPERATIONS.pages && localePageIds.length > 0) {
            const existing = publishablePageIdsByLocale.get(locale) || [];
            publishablePageIdsByLocale.set(locale, [...existing, ...localePageIds]);
            publishablePageIds.push(...localePageIds);
          }
        }
      }

      // PROD-3042: a page save can bump the modified date of its components' containers. Advance the
      // mappings of containers that were in sync before this run, so the next run doesn't see them
      // as changed on the target.
      if (phases.some((p) => p.operation === "pushPages" && p.successful > 0)) {
        const { refreshContainerDatesAfterPageSaves } = await import("../mappers/refresh-container-dates");
        await refreshContainerDatesAfterPageSaves(sourceGuid, targetGuid, locales[0]);
      }

      // Page order (PROD-3164) runs after pages: a page save never moves an existing page, so pages
      // moved on the source are put in the source's place here. Before auto-publish, which
      // republishes the pages a move put in staging.
      if (elements.includes("Pages")) {
        const { runSyncPageOrder } = await import("../page-order/sync-page-order");
        const pageOrderStartedAt = Date.now();
        emitStepStart({ operation: "pageOrder", description: "Put synced pages in the source's parent and order" });
        const order = await runSyncPageOrder({ sourceGuid, targetGuid, locales });
        totalSuccess += order.successful;
        totalFailures += order.failed;
        totalSkipped += order.skipped;
        failureDetails.push(...(order.failureDetails || []));
        warningDetails.push(...(order.warningDetails || []));
        phases.push({
          operation: "pageOrder",
          description: "Put synced pages in the source's parent and order",
          successful: order.successful,
          failed: order.failed,
          skipped: order.skipped,
          status: order.status === "error" ? "error" : "success",
        });
        emitStepEnd(phases[phases.length - 1], Date.now() - pageOrderStartedAt);
      }

      // --syncDeletes runs last: every push has repointed what it could, so the targets that are
      // still only reachable from a deleted source can go, dependents first.
      if (state.syncDeletes) {
        const { runSyncDeletes } = await import("../deleters/sync-deletes");
        const syncDeletesStartedAt = Date.now();
        emitStepStart({ operation: "syncDeletes", description: "Delete entities deleted in the source" });
        const deletes = await runSyncDeletes({ sourceGuid, targetGuid, locales, elements });
        totalSuccess += deletes.successful;
        totalFailures += deletes.failed;
        totalSkipped += deletes.skipped;
        failureDetails.push(...(deletes.failureDetails || []));
        warningDetails.push(...(deletes.warningDetails || []));
        phases.push({
          operation: "syncDeletes",
          description: "Delete entities deleted in the source",
          successful: deletes.successful,
          failed: deletes.failed,
          skipped: deletes.skipped,
          status: deletes.status === "error" ? "error" : "success",
        });
        emitStepEnd(phases[phases.length - 1], Date.now() - syncDeletesStartedAt);
      }

      // List order runs after content and deletes, and before auto-publish (which copies each
      // item's order into its new published version). A list is changed only when its order
      // differs from the source's.
      if (elements.includes("Content")) {
        const { runSyncListOrder } = await import("../list-order/sync-list-order");
        const listOrderStartedAt = Date.now();
        emitStepStart({ operation: "listOrder", description: "Put synced content lists in the source's item order" });
        const order = await runSyncListOrder(
          { sourceGuid, targetGuid, locales },
          isScoped ? scopedContent : undefined,
          publishableContentIdsByLocale
        );
        totalSuccess += order.successful;
        totalFailures += order.failed;
        totalSkipped += order.skipped;
        failureDetails.push(...(order.failureDetails || []));
        warningDetails.push(...(order.warningDetails || []));
        phases.push({
          operation: "listOrder",
          description: "Put synced content lists in the source's item order",
          successful: order.successful,
          failed: order.failed,
          skipped: order.skipped,
          status: order.status === "error" ? "error" : "success",
        });
        emitStepEnd(phases[phases.length - 1], Date.now() - listOrderStartedAt);
      }

      // Guid-level phases that run after every locale's content and pages, and after page order,
      // deletes and list order, so a rule this run applies can't block an earlier step (PROD-2914).
      if (afterLocalePhases.length > 0) {
        const sourceData = await sourceDataLoader.loadGuidEntities(
          locales[0],
          Object.keys(filterOptions).length > 0 ? filterOptions : undefined
        );
        const targetData = await targetDataLoader.loadGuidEntities(locales[0]);

        for (const config of afterLocalePhases) {
          const result = await this.executePushOperation({
            config,
            sourceData,
            targetData,
            locale: locales[0],
            publishableContentIds,
            publishablePageIds,
            elements,
          });
          totalSuccess += result.success;
          totalFailures += result.failures;
          totalSkipped += result.skipped;
          phases.push(result.phase);
          if (result.failureDetails) {
            failureDetails.push(...result.failureDetails);
          }
          if (result.warningDetails) {
            warningDetails.push(...result.warningDetails);
          }
        }
      }

      return {
        totalSuccess,
        totalFailures,
        totalSkipped,
        publishableContentIds,
        publishablePageIds,
        publishableContentIdsByLocale,
        publishablePageIdsByLocale,
        failureDetails,
        warningDetails,
        phases,
      };
    } catch (error) {
      console.error(ansiColors.red("Error during pusher execution:"), error);
      throw error;
    }
  }

  async executePushOperation({
    config,
    sourceData,
    targetData,
    locale,
    publishableContentIds,
    publishablePageIds,
    elements,
  }: {
    config: PushOperationConfig;
    sourceData: GuidEntities;
    targetData: GuidEntities;
    locale: string;
    publishableContentIds?: number[];
    publishablePageIds?: number[];
    elements: string[];
  }): Promise<{
    success: number;
    failures: number;
    skipped: number;
    failureDetails?: FailureDetail[];
    warningDetails?: FailureDetail[];
    // The same numbers, tagged with which pusher produced them. Additive: the flat counts
    // above stay because callers and tests already read them.
    phase: JsonSummaryPhase;
  }> {
    const elementData = sourceData[config.dataKey as keyof GuidEntities] || [];

    // Skip if no data for this element type or element not requested
    if (
      (Array.isArray(elementData) && elementData.length === 0) ||
      !elements.some((element) => config.elements.includes(element))
    ) {
      console.log(
        ansiColors.yellow(`⚠️ Skipping ${config.description} for locale ${locale} - no data or filtered by --locales`)
      );
      // "notRun", not a zero-count success: the pusher was never invoked. Reporting this as a
      // clean run would hide an --elements filter that silently excluded a phase someone meant
      // to sync.
      const notRun = this.buildPhaseRecord(config, locale, { successful: 0, failed: 0, skipped: 0, status: "notRun" });
      emitStepEnd(notRun);
      return {
        success: 0,
        failures: 0,
        skipped: 0,
        failureDetails: [],
        warningDetails: [],
        phase: notRun,
      };
    }

    this.config.onOperationStart?.(config.name, state.sourceGuid, state.targetGuid);

    const stepStartedAt = Date.now();
    emitStepStart(this.buildPhaseRecord(config, locale, { successful: 0, failed: 0, skipped: 0, status: "success" }));

    let pusherResult: PusherResult;
    try {
      pusherResult = await config.handler(sourceData, targetData, locale);
    } catch (error) {
      // Close the step in the events file before the throw, so a live view doesn't show it running.
      emitStepEnd(
        this.buildPhaseRecord(config, locale, { successful: 0, failed: 0, skipped: 0, status: "error" }),
        Date.now() - stepStartedAt
      );
      throw error;
    }

    // Collect publishable IDs for workflow operations
    if (pusherResult.publishableIds && pusherResult.publishableIds.length > 0) {
      if (config.elements.includes("Content") && publishableContentIds) {
        publishableContentIds.push(...pusherResult.publishableIds);
      } else if (config.elements.includes("Pages") && publishablePageIds) {
        publishablePageIds.push(...pusherResult.publishableIds);
      }
    }

    // Report individual pusher results
    const successfulColor = pusherResult.successful > 0 ? ansiColors.green : ansiColors.gray;
    const failedColor = pusherResult.failed > 0 ? ansiColors.red : ansiColors.gray;
    const skippedColor = pusherResult.skipped > 0 ? ansiColors.yellow : ansiColors.gray;

    console.log(
      ansiColors.gray(`\n${config.description}: `) +
        successfulColor(`${pusherResult.successful} successful, `) +
        skippedColor(`${pusherResult.skipped} skipped, `) +
        failedColor(`${pusherResult.failed} failed\n`)
    );

    this.config.onOperationComplete?.(
      config.name,
      state.sourceGuid,
      state.targetGuid,
      pusherResult.status === "success"
    );

    const phase = this.buildPhaseRecord(config, locale, {
      successful: pusherResult.successful || 0,
      failed: pusherResult.failed || 0,
      skipped: pusherResult.skipped || 0,
      status: pusherResult.status === "error" ? "error" : "success",
    });
    emitStepEnd(phase, Date.now() - stepStartedAt);

    // Return the counts so they can be accumulated by the caller
    return {
      success: pusherResult.successful || 0,
      failures: pusherResult.failed || 0,
      skipped: pusherResult.skipped || 0,
      failureDetails: pusherResult.failureDetails || [],
      warningDetails: pusherResult.warningDetails || [],
      phase,
    };
  }

  /**
   * Tag a set of counts with the pusher that produced them.
   *
   * `locale` is recorded only for locale-scoped phases (Content, Pages). Guid-level phases run
   * once for locales[0] purely as an implementation detail of how the orchestrator loads data,
   * so stamping that locale on them would imply a per-locale result that does not exist.
   *
   * Scoping is decided from `dataKey`, not by comparing the config against PUSH_OPERATIONS by
   * reference: a caller that passes a spread copy (`{ ...PUSH_OPERATIONS.content, handler }`)
   * is still pushing content, and an identity check would silently drop its locale.
   */
  private buildPhaseRecord(
    config: PushOperationConfig,
    locale: string,
    counts: { successful: number; failed: number; skipped: number; status: JsonSummaryPhase["status"] }
  ): JsonSummaryPhase {
    const isLocaleScoped = config.dataKey === "content" || config.dataKey === "pages";
    return {
      operation: config.name,
      description: config.description,
      ...(isLocaleScoped ? { locale } : {}),
      ...counts,
    };
  }

  /**
   * Get push summary
   */
  getPushSummary(): {
    totalOperations: number;
    successfulOperations: number;
    failedOperations: number;
    overallSuccess: boolean;
    duration: number;
  } {
    return {
      totalOperations: 0, // This would need to be tracked if needed
      successfulOperations: 0,
      failedOperations: 0,
      overallSuccess: true,
      duration: Date.now() - this.startTime.getTime(),
    };
  }

  /**
   * Reset orchestrator state
   */
  reset(): void {
    this.startTime = new Date();
  }

  /**
   * Update configuration
   */
  updateConfig(config: Partial<PusherConfig>): void {
    this.config = { ...this.config, ...config };
  }
}
