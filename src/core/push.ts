import {
  initializeLogger,
  finalizeLogger,
  getLogger,
  state,
  clearFailedContentRegistry,
  clearHeldBackTemplateRegistry,
  clearSavedTargets,
  clearDeferredModelDisables,
  clearOtherLocaleStagingRegistry,
  getOtherLocaleStaging,
  getPageCmsLink,
  getContentCmsLink,
} from "./state";
import { resetHeldPages } from "../lib/page-order/held-pages";
import ansiColors from "ansi-colors";
import { markPushStart } from "../lib/incremental";
import { fileOperations } from "./fileOperations";
import type { OperationType } from "./logs";

import { Pushers, PushResults } from "../lib/pushers/orchestrate-pushers";
import { Pull } from "./pull";
import { preflightReport } from "../lib/preflight/preflight-report";
import { buildJsonSummary, writeJsonSummary, JsonSummaryDetail, JsonSummaryPhase } from "./json-summary";
import { emitRunEnd } from "./events";
import { EXIT_CODES } from "../api-runtime/outcome";
import type { FailureDetail } from "../types/sourceData";
import { foreignCdnReport } from "../lib/content/foreign-cdn-report";
import { keptTargetChanges } from "../lib/pushers/kept-target-changes";
import { unusedComponentsReport } from "../lib/content/unused-components";
import { failedAssets } from "../lib/assets/failed-assets";
import { resetVisibilitySupport } from "../lib/pushers/pending-model-disables";
import { resetForeignCdnDetectorCache } from "../lib/pushers/content-pusher/util/report-foreign-cdn-references";
import type { OtherLocaleStagingEntry } from "./state";

/**
 * PROD-2782: whether an --autoPublish mode publishes pages ("pages" or "both").
 */
export function autoPublishIncludesPages(autoPublishMode: string | undefined): boolean {
  return autoPublishMode === "pages" || autoPublishMode === "both";
}

/**
 * PROD-2782: add the pages a save in one locale put in staging in another locale to that locale's
 * page publish list. Duplicates are left in; executeAutoPublish de-duplicates per locale.
 */
export function mergeOtherLocaleStaging(
  pageIdsByLocale: Map<string, number[]>,
  stagingByLocale: Map<string, OtherLocaleStagingEntry[]>
): void {
  stagingByLocale.forEach((entries, locale) => {
    const existing = pageIdsByLocale.get(locale) || [];
    pageIdsByLocale.set(locale, [...existing, ...entries.map((e) => e.targetPageID)]);
  });
}

/**
 * PROD-2782: non-blocking "staging" notices for pages a save in one locale put in staging in
 * another locale, used when auto-publish does not publish pages and so cannot republish them.
 */
export function otherLocaleStagingWarnings(
  stagingByLocale: Map<string, OtherLocaleStagingEntry[]>
): Array<{ locale: string; type: string; error: string }> {
  const warnings: Array<{ locale: string; type: string; error: string }> = [];
  stagingByLocale.forEach((entries, locale) => {
    for (const { targetPageID, pageName, savedLocale, cause } of entries) {
      const by = cause ? `the ${cause} in ${savedLocale}` : `the ${savedLocale} save`;
      warnings.push({
        locale,
        type: "staging",
        error: `page "${pageName}" (target page ${targetPageID}) was put in staging by ${by} and was not republished (auto-publish does not include pages)`,
      });
    }
  });
  return warnings;
}

/**
 * PROD-2310: Decide whether a set of auto-publish errors should fail the sync exit code.
 * Real publish failures ("publish") and a fatal auto-publish crash ("fatal") are
 * unambiguous failures that CI must detect. "mapping"/"refresh" entries are post-publish
 * bookkeeping that PROD-2311 may reclassify, so they are NOT treated as hard failures here.
 */
export function hasBlockingAutoPublishErrors(
  autoPublishErrors: Array<{ locale: string; type: string; error: string }>
): boolean {
  return autoPublishErrors.some((e) => e.type === "publish" || e.type === "fatal");
}

/**
 * PROD-2629: label a failed item in the ERROR SUMMARY. Content and page failures keep their bare
 * name (they get a CMS link on the next line); other kinds are prefixed with the kind, and assets
 * carry their source mediaID since there is no per-asset CMS link.
 */
export function formatFailureName(name: string, type?: FailureDetail["type"], mediaID?: number): string {
  if (!type || type === "content" || type === "page") return name;
  const label = type === "urlRedirection" ? "URL redirection" : type;
  return mediaID ? `${label} ${name} (mediaID ${mediaID})` : `${label} ${name}`;
}

export class Push {
  private pushers: Pushers;

  constructor() {
    // Initialize pusher orchestrator (pure business logic)
    this.pushers = new Pushers();
  }

  async pushInstances(fromSync: boolean = false): Promise<{ success: boolean; results: any[]; elapsedTime: number }> {
    const { isSync, sourceGuid, targetGuid, models, modelsWithDeps, autoPublish } = state;

    // Clear failed content and held-back template registries from any previous sync
    clearFailedContentRegistry();
    clearHeldBackTemplateRegistry();
    // Entities saved by a previous run must not stand in for this run's pulled targets
    clearSavedTargets();
    // PROD-2914: models a previous run meant to disable after its pages
    clearDeferredModelDisables();
    clearOtherLocaleStagingRegistry();
    // PROD-3164: pages the page phase held back, which page order mustn't move
    resetHeldPages();

    // Preflight (PROD-2203): start each run with a clean report of planned actions
    preflightReport.reset();
    // PROD-2773: foreign CDN references are reported once per URL per run
    foreignCdnReport.reset();
    resetForeignCdnDetectorCache();
    // Entities whose target-only change the sync kept, reported once per entity per run
    keptTargetChanges.reset();
    // PROD-3399: Components on no page, skipped and reported once per run
    unusedComponentsReport.reset();
    // PROD-3449: assets whose upload failed; content using them fails instead of syncing without them
    failedAssets.reset();
    // PROD-2914: ask each target again whether it can change a model's visibility
    resetVisibilitySupport();

    // Initialize logger for push operation
    // Determine if this is a sync operation by checking if both source and target GUIDs exist
    const operationType: OperationType = state.reverseSync ? "reverse-sync" : isSync ? "sync" : "push";
    initializeLogger(operationType);
    const logger = getLogger();

    if (!sourceGuid || !targetGuid) {
      throw new Error("No source or target GUID specified for push operation");
    }

    // Reverse sync (PROD-2526): state guids are already swapped by enableReverseSync().
    // Make the direction and the reused mapping directory explicit, and snapshot the mapping
    // files before this run rewrites them.
    if (state.reverseSync && state.mappingPair) {
      const { sourceGuid: origSource, targetGuid: origTarget } = state.mappingPair;
      console.log(
        ansiColors.cyan(
          `↩ Reverse sync: pushing ${sourceGuid} → ${targetGuid} using mapping files from mappings/${origSource}-${origTarget}`
        )
      );

      if (!state.preflight) {
        try {
          const backupPath = new fileOperations(sourceGuid).backupMappingPair(origSource, origTarget);
          if (backupPath) {
            console.log(ansiColors.gray(`   Mapping backup: ${backupPath}`));
          }
        } catch (backupError: any) {
          throw new Error(
            `Reverse sync aborted: could not back up mapping files for ${origSource}-${origTarget} (${backupError.message})`
          );
        }
      }
    }

    // IMPORTANT: For sync operations, we need ALL elements downloaded to enable proper change detection
    // Model filtering happens at the processing level, not the download level
    const {} = state;
    if (models && models.trim().length > 0 && (!modelsWithDeps || modelsWithDeps.trim().length === 0)) {
      // For simple --models flag (not --models-with-deps), we can restrict downloads to save time
      // But for sync operations, we still need all elements for change detection
      if (!isSync) {
        const { setState } = await import("./state");
        setState({ elements: "Models" });
      }
      // For sync operations, leave elements as default to download everything
    }

    // pull the instance data
    const pull = new Pull();
    await pull.pullInstances(true);

    // Re-initialize logger after pull operation (pull finalizes its logger)
    initializeLogger(operationType);

    // CONSOLE.LOG - Calculate total operations using per-GUID locale mapping
    let totalOperations = 0;
    const operationDetails: string[] = [];
    for (const guid of [sourceGuid, targetGuid]) {
      const guidLocales = state.guidLocaleMap.get(guid) || ["en-us"];
      totalOperations += guidLocales.length;
      operationDetails.push(`${guid}: ${guidLocales.join(", ")}`);
    }
    // operationDetails.forEach(detail => console.log(`${detail}`));

    // Mark the start of this pull operation for incremental tracking
    markPushStart();
    const totalStartTime = Date.now();
    const startedAt = new Date();

    try {
      // Execute sequential pushes for all GUIDs, locales and channels (sitemaps)
      const results = await this.pushers.instanceOrchestrator();

      const totalElapsedTime = Date.now() - totalStartTime;

      // Calculate success/failure counts
      let totalSuccessful = 0;
      let totalFailed = 0;

      results.forEach((result: PushResults) => {
        if (result.failed?.length > 0) {
          totalFailed++;
        } else {
          totalSuccessful++;
        }
      });

      // Collect log file paths for display at the very end
      const logFilePaths = results.map((res) => res.logFilePath).filter((path) => path) as string[];

      // Collect sync failure details from results for error summary
      let totalSyncFailures = 0;
      const syncErrors: Array<{ locale?: string; type: string; error: string }> = [];
      const syncFailureDetails: FailureDetail[] = [];
      // PROD-2316: non-blocking notices (e.g. page modules dropped because their content
      // couldn't be resolved). Shown in their own section; never affect success/exit code.
      const syncWarningDetails: typeof syncFailureDetails = [];

      results.forEach((result: PushResults) => {
        // Track item-level failures from totalFailures
        if (result.totalFailures > 0) {
          totalSyncFailures += result.totalFailures;
        }
        // Collect individual failure details
        if (result.failureDetails && result.failureDetails.length > 0) {
          syncFailureDetails.push(...result.failureDetails);
        }
        if (result.warningDetails && result.warningDetails.length > 0) {
          syncWarningDetails.push(...result.warningDetails);
        }
        // Track operation-level failures
        if (result.failed && result.failed.length > 0) {
          result.failed.forEach((f) => {
            syncErrors.push({ type: "sync", error: `${f.operation}: ${f.error}` });
          });
        }
      });

      // Calculate sync-phase success - check both operation failures and item failures.
      // PROD-2310: this reflects only the sync/push phase. Auto-publish runs AFTER this
      // point, so its errors are folded into the final `success` below (before we return).
      const syncSuccess = totalFailed === 0 && totalSyncFailures === 0;

      // Use the orchestrator summary function to handle completion logic
      // But DON'T show log files yet - we'll show them at the very end
      const logger = getLogger();
      if (logger) {
        logger.orchestratorSummary(results, totalElapsedTime, syncSuccess, []); // Empty array = no log files shown yet
      }

      finalizeLogger(); // Finalize global logger if it exists

      // Track all errors for final summary
      let autoPublishErrors: Array<{ locale: string; type: string; error: string }> = [];

      // Auto-publish if enabled (failures are expected and shouldn't block publish)
      // Preflight (PROD-2203): never auto-publish — nothing was written to the target.
      if (isSync && autoPublish && !state.preflight) {
        autoPublishErrors = await this.executeAutoPublish(results, autoPublish);
      }

      // PROD-2782: pages a save in one locale put in staging in another locale are republished by
      // auto-publish when it covers pages. Otherwise, say which ones were left in staging.
      if (!autoPublishIncludesPages(autoPublish) || !isSync || state.preflight) {
        autoPublishErrors.push(...otherLocaleStagingWarnings(getOtherLocaleStaging()));
      }

      // Split auto-publish outcomes: genuine publish failures (blocking) vs
      // post-publish mapping/refresh bookkeeping notices (non-blocking). PROD-2311
      const genuinePublishErrors = autoPublishErrors.filter(
        ({ type }) => type === "publish" || type === "fatal"
      );
      const mappingWarnings = autoPublishErrors.filter(
        ({ type }) => type === "mapping" || type === "refresh"
      );
      const stagingWarnings = autoPublishErrors.filter(({ type }) => type === "staging");

      // PROD-2310: Fold auto-publish failures into the returned success signal so the
      // entry point can exit non-zero. "mapping"/"refresh" entries are post-publish
      // bookkeeping (PROD-2311) and are deliberately NOT treated as hard failures here.
      const success = syncSuccess && !hasBlockingAutoPublishErrors(autoPublishErrors);

      // Final error summary - show only if there were genuine (blocking) failures
      const hasBlockingFailures =
        totalSyncFailures > 0 || syncErrors.length > 0 || genuinePublishErrors.length > 0;

      if (hasBlockingFailures) {
        console.log(ansiColors.red("\n" + "═".repeat(50)));
        console.log(ansiColors.red("⚠️  ERROR SUMMARY"));
        console.log(ansiColors.red("═".repeat(50)));

        // Show sync failure details line by line with links
        if (syncFailureDetails.length > 0) {
          console.log(ansiColors.red(`\n  Sync Failures (${syncFailureDetails.length}):`));
          syncFailureDetails.forEach(({ name, error, type, pageID, contentID, mediaID, guid, locale }) => {
            // Format: [guid][locale] • name: error  (non-content/page kinds are labelled, e.g. "asset x.png (mediaID 12)")
            const prefix = guid && locale ? `[${guid}][${locale}]` : guid ? `[${guid}]` : "";
            console.log(ansiColors.red(`    ${prefix} • ${formatFailureName(name, type, mediaID)}: ${error}`));
            // Add link for page failures
            if (type === "page" && pageID && guid && locale) {
              const pageLink = getPageCmsLink(guid, locale, pageID);
              console.log(ansiColors.gray(`      ${pageLink}`));
              // Also show content link if page failed due to missing content mapping
              if (contentID) {
                const contentLink = getContentCmsLink(guid, locale, contentID);
                console.log(ansiColors.gray(`      ${contentLink}`));
              }
            }
            // Add link for content failures
            if (type === "content" && contentID && guid && locale) {
              const link = getContentCmsLink(guid, locale, contentID);
              console.log(ansiColors.gray(`      ${link}`));
            }
          });
          // PROD-2629: say so when some failures carried no detail, rather than silently
          // listing fewer items than the failed count.
          const undetailed = totalSyncFailures - syncFailureDetails.length;
          if (undetailed > 0) {
            console.log(ansiColors.red(`    …and ${undetailed} more item(s) failed without details (see the log file)`));
          }
        } else if (totalSyncFailures > 0) {
          // Fallback if no detailed failure info available
          console.log(ansiColors.red(`  Sync: ${totalSyncFailures} items failed (see details above)`));
        }

        // Show detailed sync errors (operation-level)
        if (syncErrors.length > 0) {
          console.log(ansiColors.red(`\n  Operation Errors:`));
          syncErrors.forEach(({ locale, type, error }) => {
            const localeDisplay = locale ? `[${locale}]` : "";
            console.log(ansiColors.red(`    • ${localeDisplay} ${type}: ${error}`));
          });
        }

        // Show genuine auto-publish failures (publish/fatal)
        if (genuinePublishErrors.length > 0) {
          console.log(ansiColors.red(`\n  Auto-Publish Errors:`));
          genuinePublishErrors.forEach(({ locale, type, error }) => {
            const localeDisplay = locale ? `[${locale}]` : "";
            console.log(ansiColors.red(`    • ${localeDisplay} ${type}: ${error}`));
          });
        }
      }

      // PROD-2316: dropped-module notices — a page pushed successfully, but one or more of
      // its modules referenced content that couldn't be resolved on the target, so those
      // modules were left off the pushed page. Non-blocking: the modules return automatically
      // on a future push of the page once the content syncs. PROD-2729: also pages and content
      // items whose GEO data the target rejected and that were saved without it.
      if (syncWarningDetails.length > 0) {
        console.log(ansiColors.yellow(`\n  Warnings (non-blocking, ${syncWarningDetails.length}):`));
        syncWarningDetails.forEach(({ name, error, pageID, contentID, guid, locale }) => {
          const prefix = guid && locale ? `[${guid}][${locale}]` : guid ? `[${guid}]` : "";
          console.log(ansiColors.yellow(`    ${prefix} • ${name}: ${error}`));
          if (pageID && guid && locale) {
            console.log(ansiColors.gray(`      ${getPageCmsLink(guid, locale, pageID)}`));
          }
          if (contentID && guid && locale) {
            console.log(ansiColors.gray(`      ${getContentCmsLink(guid, locale, contentID)}`));
          }
        });
      }

      // PROD-2773: asset URLs into a CDN container owned by neither instance — passed through
      // unchanged, so non-blocking, but an image/file field holding one may arrive empty.
      if (foreignCdnReport.hasEntries()) {
        const [headline, ...rest] = foreignCdnReport.renderSummaryLines();
        console.log(ansiColors.yellow(`\n  ${headline}`));
        rest.forEach((line) => console.log(ansiColors.yellow(`  ${line}`)));
      }

      // PROD-3399: Components on no page, skipped instead of synced. Non-blocking.
      if (unusedComponentsReport.hasEntries()) {
        const [headline, ...rest] = unusedComponentsReport.renderSummaryLines();
        console.log(ansiColors.yellow(`\n  ${headline}`));
        rest.forEach((line) => console.log(ansiColors.yellow(`  ${line}`)));
      }

      // Target-only changes the sync kept instead of overwriting: non-blocking, --overwrite replaces them
      if (keptTargetChanges.hasEntries()) {
        const [headline, ...rest] = keptTargetChanges.renderSummaryLines();
        console.log(ansiColors.yellow(`\n  ${headline}`));
        rest.forEach((line) => console.log(ansiColors.yellow(`  ${line}`)));
      }

      // PROD-2311: post-publish mapping/version bookkeeping notices are NOT publish
      // failures — show them under a non-blocking header so they don't read as broken.
      if (mappingWarnings.length > 0) {
        console.log(ansiColors.yellow(`\n  Mapping Update Warnings (non-blocking):`));
        mappingWarnings.forEach(({ locale, type, error }) => {
          const localeDisplay = locale ? `[${locale}]` : "";
          console.log(ansiColors.yellow(`    • ${localeDisplay} ${type}: ${error}`));
        });
      }

      // PROD-2782: pages left in staging in a locale by another locale's save (no auto-publish of
      // pages). Non-blocking: nothing was lost, the page needs publishing in that locale.
      if (stagingWarnings.length > 0) {
        console.log(ansiColors.yellow(`\n  Pages Left in Staging by Another Locale's Save (non-blocking):`));
        stagingWarnings.forEach(({ locale, error }) => {
          const localeDisplay = locale ? `[${locale}]` : "";
          console.log(ansiColors.yellow(`    • ${localeDisplay} ${error}`));
        });
      }

      // Show log file paths at the very end
      if (logFilePaths.length > 0) {
        console.log(ansiColors.cyan("\n📄 Log Files:"));
        logFilePaths.forEach((path) => {
          console.log(`  ${path}`);
        });
      }

      // Preflight (PROD-2203): print the report of actions that WOULD have been
      // taken, and signal conflicts via a non-zero exit code so automation can gate on it.
      if (state.preflight) {
        if (foreignCdnReport.hasEntries()) {
          preflightReport.recordWarning(`${foreignCdnReport.headline()} — see the list above`);
        }
        if (keptTargetChanges.hasEntries()) {
          preflightReport.recordWarning(`${keptTargetChanges.headline()} — see the list above`);
        }
        if (unusedComponentsReport.hasEntries()) {
          preflightReport.recordWarning(`${unusedComponentsReport.headline()} — see the list above`);
        }
        preflightReport.print();
        if (preflightReport.hasConflicts()) {
          // PROD-3590: its own code (3, as `manage` uses for a conflict), so a runner can tell
          // "the plan has conflicts" from "the sync failed".
          process.exitCode = EXIT_CODES.conflict;
        }
      }

      // Machine-readable run summary (--jsonSummary). Written last, so it records the
      // preflight exit code set just above.
      this.emitJsonSummary({
        isSync,
        success,
        exitCode: typeof process.exitCode === "number" ? process.exitCode : success ? 0 : 1,
        phases: results.flatMap((r) => r.phases ?? []),
        failures: syncFailureDetails,
        // PROD-2773: one additive entry per foreign CDN URL (code "foreignCdnReference")
        // One entry per entity whose target-only change was kept (code "targetChangeKept")
        // PROD-3399: one entry per Component on no page that was skipped (code "unusedComponentSkipped")
        warnings: [
          ...syncWarningDetails,
          ...foreignCdnReport.toWarningDetails(sourceGuid),
          ...keptTargetChanges.toWarningDetails(targetGuid),
          ...unusedComponentsReport.toWarningDetails(sourceGuid),
        ],
        operationErrors: syncErrors,
        autoPublishErrors,
        startedAt,
        elapsedMs: totalElapsedTime,
        logFiles: logFilePaths,
      });

      // Only exit if not called from another operation

      return {
        success,
        results,
        elapsedTime: totalElapsedTime,
      };
    } catch (error: any) {
      console.error(ansiColors.red("\n❌ An error occurred during the push command:"), error);
      finalizeLogger(); // Finalize logger even on error

      // A crashed run is exactly when a machine-readable record is most useful, so emit one
      // here too. The phase breakdown is unavailable — the orchestrator threw rather than
      // returning — so the summary carries the throw as an operation-level error and reports
      // failure. A consumer tells this apart from a clean run by `phases` being empty.
      this.emitJsonSummary({
        isSync,
        success: false,
        exitCode: 1,
        phases: [],
        failures: [],
        warnings: [],
        operationErrors: [{ type: "fatal", error: error?.message || String(error) }],
        autoPublishErrors: [],
        startedAt,
        elapsedMs: Date.now() - totalStartTime,
        logFiles: [],
      });

      // Only exit if not called from another operation
      // process.exit(1);

      throw error; // Let calling code handle error response
    }
  }

  /**
   * Serialize the run to `state.jsonSummary` when the flag is set; no-op otherwise.
   *
   * Deliberately swallows its own errors: this is a reporting artifact, and an unwritable
   * path must not turn an otherwise-successful sync into a failure. A failed write warns on
   * the console instead — visible to a human, invisible to the exit code.
   */
  private emitJsonSummary(input: {
    isSync: boolean;
    success: boolean;
    exitCode: number;
    phases: JsonSummaryPhase[];
    failures: JsonSummaryDetail[];
    warnings: JsonSummaryDetail[];
    operationErrors: Array<{ type: string; error: string; locale?: string }>;
    autoPublishErrors: Array<{ locale?: string; type: string; error: string }>;
    startedAt: Date;
    elapsedMs: number;
    logFiles: string[];
  }): void {
    // Progress events (--events): the run's last line, written whether or not --jsonSummary is set.
    const totals = input.phases.reduce(
      (t, p) => ({
        successful: t.successful + p.successful,
        failed: t.failed + p.failed,
        skipped: t.skipped + p.skipped,
      }),
      { successful: 0, failed: 0, skipped: 0 }
    );
    // run-end goes last, after the summary file is written, so a reader that opens the summary
    // when it sees run-end always finds this run's summary.
    const runEnd = () =>
      emitRunEnd({
        success: input.success,
        exitCode: input.exitCode,
        totals,
        failures: input.failures.length,
        warnings: input.warnings.length,
        operationErrors: input.operationErrors.map((e) => e.error),
        elapsedMs: input.elapsedMs,
      });

    const outputPath = state.jsonSummary;
    if (!outputPath) {
      runEnd();
      return;
    }

    try {
      const summary = buildJsonSummary({
        command: input.isSync ? "sync" : "push",
        success: input.success,
        exitCode: input.exitCode,
        source: state.sourceGuid || "",
        target: state.targetGuid || "",
        options: {
          preflight: state.preflight === true,
          overwrite: state.overwrite === true,
          syncDeletes: state.syncDeletes === true,
          security: state.security,
          autoPublish: state.autoPublish || "",
          elements: (state.elements || "").split(",").filter(Boolean),
          locales: Array.isArray(state.locale) ? state.locale : [],
          channel: state.channel || "",
        },
        phases: input.phases,
        failures: input.failures,
        warnings: input.warnings,
        operationErrors: input.operationErrors,
        autoPublishErrors: input.autoPublishErrors,
        // Null when preflight did not run, so a consumer can tell "planned nothing" from
        // "never predicted anything".
        preflight: state.preflight ? preflightReport.toJSON() : null,
        startedAt: input.startedAt,
        finishedAt: new Date(),
        elapsedMs: input.elapsedMs,
        logFiles: input.logFiles,
      });

      const result = writeJsonSummary(outputPath, summary);
      if (result.written) {
        console.log(ansiColors.cyan(`
📊 JSON summary: ${outputPath}`));
      } else {
        console.log(ansiColors.yellow(`
⚠️  Could not write JSON summary to ${outputPath} — ${result.error}`));
      }
    } catch (error: any) {
      console.log(
        ansiColors.yellow(`
⚠️  Could not build JSON summary — ${error?.message || error}`)
      );
    }
    runEnd();
  }

  /**
   * Execute auto-publish after sync completes
   * IMPORTANT: Publishes items per-locale since the batch workflow API requires a locale parameter
   * Returns array of errors for display in final summary
   */
  private async executeAutoPublish(
    results: PushResults[],
    autoPublishMode: string
  ): Promise<Array<{ locale: string; type: string; error: string }>> {
    // Collect per-locale publishable IDs from sync results
    const contentIdsByLocale = new Map<string, number[]>();
    const pageIdsByLocale = new Map<string, number[]>();

    for (const result of results) {
      // Use per-locale tracking if available
      if (result.publishableContentIdsByLocale) {
        result.publishableContentIdsByLocale.forEach((ids, locale) => {
          const existing = contentIdsByLocale.get(locale) || [];
          contentIdsByLocale.set(locale, [...existing, ...ids]);
        });
      }
      if (result.publishablePageIdsByLocale) {
        result.publishablePageIdsByLocale.forEach((ids, locale) => {
          const existing = pageIdsByLocale.get(locale) || [];
          pageIdsByLocale.set(locale, [...existing, ...ids]);
        });
      }
    }

    // Determine what to publish based on mode
    const publishContent = autoPublishMode === "content" || autoPublishMode === "both";
    const publishPages = autoPublishIncludesPages(autoPublishMode);

    // PROD-2782: a page saved in one locale may have been put in staging in another locale that
    // this run did not save it in. Republish it there too.
    const otherLocaleStaging = getOtherLocaleStaging();
    if (publishPages && otherLocaleStaging.size > 0) {
      mergeOtherLocaleStaging(pageIdsByLocale, otherLocaleStaging);
    }

    // Get all locales that have items to publish
    const allLocales = new Set<string>();
    if (publishContent) {
      Array.from(contentIdsByLocale.keys()).forEach((locale) => allLocales.add(locale));
    }
    if (publishPages) {
      Array.from(pageIdsByLocale.keys()).forEach((locale) => allLocales.add(locale));
    }

    if (allLocales.size === 0) {
      console.log(ansiColors.yellow("\n⚠️  Auto-publish: No items to publish from sync operation"));
      return [];
    }

    // Calculate totals for summary
    let totalContent = 0;
    let totalPages = 0;
    contentIdsByLocale.forEach((ids) => {
      if (publishContent) totalContent += new Set(ids).size;
    });
    pageIdsByLocale.forEach((ids) => {
      if (publishPages) totalPages += new Set(ids).size;
    });

    console.log(ansiColors.cyan("\n" + "═".repeat(50)));
    console.log(ansiColors.cyan("🚀 AUTO-PUBLISH"));
    console.log(ansiColors.cyan("═".repeat(50)));
    console.log(ansiColors.gray(`Mode: ${autoPublishMode}`));
    console.log(ansiColors.gray(`Locales to publish: ${Array.from(allLocales).join(", ")}`));
    console.log(ansiColors.gray(`Total content items: ${totalContent}`));
    console.log(ansiColors.gray(`Total pages: ${totalPages}`));
    if (publishPages && otherLocaleStaging.size > 0) {
      let saved = 0;
      let moved = 0;
      otherLocaleStaging.forEach((entries) => entries.forEach((e) => (e.cause === "page move" ? moved++ : saved++)));
      if (saved > 0) console.log(ansiColors.gray(`  incl. ${saved} page(s) put in staging by a save in another locale`));
      if (moved > 0) console.log(ansiColors.gray(`  incl. ${moved} page(s) put in staging by a page move`));
    }

    // Import workflow dependencies
    const { processBatches } = await import("../lib/workflows/process-batches");
    const { WorkflowOperationType } = await import("../types");
    const { updateMappingsAfterPublish } = await import("../lib/mappers/mapping-version-updater");
    const { waitForFetchApiSync } = await import("../lib/shared/get-fetch-api-status");

    // Track all errors for summary
    const allErrors: { locale: string; type: string; error: string }[] = [];
    // Track all published IDs for mappings refresh
    const publishedContentIdsByLocale = new Map<string, number[]>();
    const publishedPageIdsByLocale = new Map<string, number[]>();

    try {
      // Process each locale separately - this is CRITICAL because the batch workflow API
      // requires a locale parameter to publish the correct locale-specific content
      for (const locale of Array.from(allLocales)) {
        const contentIds = publishContent ? Array.from(new Set(contentIdsByLocale.get(locale) || [])) : [];
        const pageIds = publishPages ? Array.from(new Set(pageIdsByLocale.get(locale) || [])) : [];

        if (contentIds.length === 0 && pageIds.length === 0) {
          continue;
        }

        console.log(ansiColors.cyan(`\n─── Publishing ${locale} ───`));
        console.log(ansiColors.gray(`  Content: ${contentIds.length} items, Pages: ${pageIds.length} items`));

        const errors: string[] = [];
        const publishedContentIds: number[] = [];
        const publishedPageIds: number[] = [];

        // Publish content for this locale
        if (contentIds.length > 0) {
          const contentResult = await processBatches(
            contentIds,
            "content",
            locale,
            WorkflowOperationType.Publish,
            errors
          );
          publishedContentIds.push(...contentResult.processedIds);
          if (contentResult.failed > 0) {
            console.log(ansiColors.yellow(`  ⚠️ ${contentResult.failed} content items failed`));
          }
        }

        // Publish pages for this locale
        if (pageIds.length > 0) {
          const pageResult = await processBatches(pageIds, "pages", locale, WorkflowOperationType.Publish, errors);
          publishedPageIds.push(...pageResult.processedIds);
          if (pageResult.failed > 0) {
            console.log(ansiColors.yellow(`  ⚠️ ${pageResult.failed} pages failed`));
          }
        }

        // Track published IDs for mappings refresh
        if (publishedContentIds.length > 0) {
          publishedContentIdsByLocale.set(locale, publishedContentIds);
        }
        if (publishedPageIds.length > 0) {
          publishedPageIdsByLocale.set(locale, publishedPageIds);
        }

        // Collect errors for summary
        errors.forEach((err) => {
          allErrors.push({ locale, type: "publish", error: err });
        });
      }

      console.log(ansiColors.green("\n✓ Auto-publish complete"));

      // Refresh target instance data and update mappings after publishing
      // This ensures the mappings are up-to-date with the newly published content
      const targetGuid = state.targetGuid;
      const sourceGuid = state.sourceGuid;

      if (targetGuid && sourceGuid) {
        const hasPublishedItems = publishedContentIdsByLocale.size > 0 || publishedPageIdsByLocale.size > 0;

        if (hasPublishedItems) {
          // Step 1: Wait for Fetch API sync to complete (ONCE for all locales)
          console.log(ansiColors.cyan("\nRefreshing target instance data..."));
          try {
            await waitForFetchApiSync(targetGuid, "fetch", false);
          } catch (error: any) {
            console.log(ansiColors.yellow(`  ⚠️ Could not check Fetch API status: ${error.message}`));
            // Continue anyway - status check is best-effort
          }

          // Step 2: Do ONE pull to refresh target data (ONCE for all locales)
          const pull = new Pull();
          const pullResult = await pull.pullInstances(true);

          if (!pullResult.success) {
            console.log(ansiColors.yellow("  ⚠️ Target refresh failed - skipping mapping version updates"));
            console.log(ansiColors.gray("     Run a manual pull to refresh data and update mappings"));
          } else {
            console.log(ansiColors.green("✓ Target instance data refreshed"));

            // Step 3: Update mappings for each locale that had published items
            for (const locale of Array.from(allLocales)) {
              const contentIds = publishedContentIdsByLocale.get(locale) || [];
              const pageIds = publishedPageIdsByLocale.get(locale) || [];

              if (contentIds.length > 0 || pageIds.length > 0) {
                try {
                  const mappingResult = await updateMappingsAfterPublish(
                    contentIds,
                    pageIds,
                    sourceGuid,
                    targetGuid,
                    locale
                  );

                  // Log any mapping errors
                  if (mappingResult.result.errors.length > 0) {
                    mappingResult.result.errors.forEach((err) => {
                      allErrors.push({
                        locale,
                        type: "mapping",
                        error: err,
                      });
                    });
                  }
                } catch (refreshError: any) {
                  allErrors.push({
                    locale,
                    type: "refresh",
                    error: `Mappings update failed: ${refreshError.message}`,
                  });
                }
              }
            }
          }
        }
      }
    } catch (error: any) {
      console.error(ansiColors.red(`\n❌ Auto-publish failed: ${error.message}`));
      allErrors.push({ locale: "all", type: "fatal", error: error.message });
    }

    // Return errors for display in final summary
    return allErrors;
  }
}
