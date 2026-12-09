import * as mgmtApi from "@agility/management-sdk";
import { pollBatchUntilComplete, extractContentBatchResults } from "../batch-polling";
import ansiColors from "ansi-colors";
import { ModelMapper } from "lib/mappers/model-mapper";
import { ContainerMapper } from "lib/mappers/container-mapper";
import { AssetMapper } from "lib/mappers/asset-mapper";
import {
  BatchFailedItem,
  BatchProcessingResult,
  BatchProgressCallback,
  BatchSuccessItem,
  ContentBatchConfig,
} from "./util/types";
import { findContentInOtherLocale } from "./util/find-content-in-other-locale";
import {
  findDeletedLinkedListReferences,
  buildDeletedLinkedListMessage,
} from "./util/detect-deleted-linked-list-references";
import { fileOperations } from "core/fileOperations";
import { collectUnresolvedContentReferences } from "./util/has-unresolved-content-references";
import { stripContentReferences } from "./util/strip-content-references";
import { Logs } from "core/logs";
import { state, getFailedContent } from "core/state";
import { failedAssets } from "lib/assets/failed-assets";
import { FailureDetail } from "types/sourceData";
import {
  GEO_NOT_COPIED_CODE,
  GEO_SEO_KEYS,
  GeoValidationError,
  geoNotCopiedMessage,
  getItemGeoValidationErrors,
  mergeGeoValidations,
  withoutGeoFields,
} from "../page-pusher/geo-fields";

/**
 * PROD-2542: one source item and the payload built from it. Prepared items travel as pairs so the
 * payload list sent to the API and the source list results are matched against are derived from
 * the same array and can never drift out of step (a skipped item used to shift every later result).
 */
interface PreparedContentPayload {
  source: mgmtApi.ContentItem;
  payload: any;
  // The target contentID the batch must return for this item, when that is known for certain (an
  // update of a target item that exists). Left unset for creates and for a re-sent ID whose target
  // item is gone (--overwrite recreate), where the server may legitimately assign a new ID.
  expectedId?: number;
}

/******
 * USAGE PATTERN:
 * 1. Filter content items BEFORE creating the batch processor using filterContentItemsForProcessing()
 * 2. Create the batch processor with pre - filtered items
 * 3. Call processBatches() with the filtered items
 *
 * This ensures consistent use of the new versioning logic and eliminates duplicate filtering.
 */
/** PROD-3449: throw (failing the item) when it uses an asset whose upload failed in this run. */
function assertNoFailedAssets(contentItem: mgmtApi.ContentItem): void {
  const failedAssetRefs = failedAssets.findReferences(contentItem.fields || {});
  if (failedAssetRefs.length === 0) return;
  const detail = failedAssetRefs
    .slice(0, 5)
    .map((r) => `${r.path} → ${r.asset.fileName} (mediaID ${r.asset.mediaID}: ${r.asset.error})`)
    .join("; ");
  const more = failedAssetRefs.length > 5 ? ` (+${failedAssetRefs.length - 5} more)` : "";
  throw new Error(
    `Uses asset(s) that failed to upload in this run: ${detail}${more}. ` +
      `Not pushed, so it isn't saved without them; the next sync pushes it once the asset uploads.`
  );
}

export class ContentBatchProcessor {
  private config: ContentBatchConfig;
  // PROD-2306: lazily-built, lower-cased set of linked-list/container reference names
  // that still exist in the source. Used to tell a *deleted* linked-list reference apart
  // from a merely "missing" one when clarifying create failures.
  private liveSourceContainerRefNames?: Set<string>;
  private sourceContentFileNames?: Set<string>;

  constructor(config: ContentBatchConfig) {
    this.config = {
      ...config,
      batchSize: config.batchSize || 250, // Default batch size
    };
  }

  /**
   * Whether a source content item no longer exists: no file for it in the source pull, which a pull
   * writes for every live item and removes for a deleted one. False when nothing of the source's
   * content was pulled for this locale, so a missing pull never reads as "deleted".
   */
  private isGoneFromSource(contentID: number): boolean {
    if (this.sourceContentFileNames === undefined) {
      try {
        const sourceFileOps = new fileOperations(this.config.sourceGuid, this.config.locale);
        this.sourceContentFileNames = new Set(sourceFileOps.listFilesInFolder("item", ".json"));
      } catch {
        this.sourceContentFileNames = new Set();
      }
    }
    return this.sourceContentFileNames.size > 0 && !this.sourceContentFileNames.has(`${contentID}.json`);
  }

  /**
   * PROD-2306: Build (and cache) the set of container/linked-list reference names still
   * present in the source. When a source linked list is deleted, the pull removes its
   * container file, so absence here is the signal that a reference is deleted-not-missing.
   * Returns null when no source containers were pulled at all (e.g. containers out of scope),
   * so we don't misreport every reference as deleted.
   */
  private getLiveSourceContainerRefNames(): Set<string> | null {
    if (this.liveSourceContainerRefNames === undefined) {
      const refNames = new Set<string>();
      try {
        const sourceFileOps = new fileOperations(this.config.sourceGuid);
        const containers = sourceFileOps.readJsonFilesFromFolder("containers");
        for (const container of containers) {
          if (container?.referenceName) {
            refNames.add(String(container.referenceName).toLowerCase());
          }
        }
      } catch {
        // Best-effort: if we can't read source containers, skip clarification.
      }
      this.liveSourceContainerRefNames = refNames;
    }
    return this.liveSourceContainerRefNames.size > 0 ? this.liveSourceContainerRefNames : null;
  }

  /**
   * PROD-2306: If a failed content item references a linked list that was deleted in the
   * source, replace the misleading server error (surfaced verbatim, e.g. "... does not
   * exist") with a clear, actionable message. Detection is proactive — based on the
   * reference being absent from the live source containers — rather than string-matching
   * the server text.
   */
  private clarifyFailedItemError(contentItem: mgmtApi.ContentItem, originalError: string): string {
    const liveRefNames = this.getLiveSourceContainerRefNames();
    if (!liveRefNames) return originalError;

    const deletedRefs = findDeletedLinkedListReferences(contentItem?.fields, liveRefNames);
    if (deletedRefs.length === 0) return originalError;

    const itemRefName = contentItem?.properties?.referenceName || "unknown";
    return buildDeletedLinkedListMessage(itemRefName, deletedRefs, originalError);
  }

  /**
   * Process content items in batches using saveContentItems API
   * NOTE: Content items should already be filtered by the caller using filterContentItemsForProcessing()
   */
  async processBatches(
    contentItems: mgmtApi.ContentItem[],
    logger: Logs,
    batchType?: string
  ): Promise<BatchProcessingResult> {
    const batchSize = this.config.batchSize!;
    const contentBatches = this.createContentBatches(contentItems, batchSize);

    console.log(
      `Processing ${contentItems.length || 0} content items in ${contentBatches.length} bulk ${batchType || ""} batches`
    );

    let totalSuccessCount = 0;
    let totalFailureCount = 0;
    let totalSkippedCount = 0;
    const allSuccessfulItems: BatchSuccessItem[] = [];
    const allFailedItems: BatchFailedItem[] = [];
    const allWarnings: FailureDetail[] = [];
    const startTime = Date.now();

    for (let i = 0; i < contentBatches.length; i++) {
      const contentBatch = contentBatches[i];
      const batchNumber = i + 1;
      const processedSoFar = i * batchSize;

      // Calculate ETA for bulk batches
      const elapsed = Date.now() - startTime;
      const avgTimePerBatch = elapsed / batchNumber;
      const remainingBatches = contentBatches.length - batchNumber;
      const etaMs = remainingBatches * avgTimePerBatch;
      const etaMinutes = Math.round(etaMs / 60000);

      const progress = Math.round((batchNumber / contentBatches.length) * 100);
      console.log(
        `[${progress}%] Bulk batch ${batchNumber}/${contentBatches.length}: Processing ${contentBatch.length} ${batchType} content items (ETA: ${etaMinutes}m)...`
      );

      // PROD-2542: the items actually sent in this batch (null until prepared), and whether their
      // results were already counted — so the catch path below fails only what was in flight and
      // never double-counts prep failures or already-recorded results.
      let prepared: PreparedContentPayload[] | null = null;
      let resultsCounted = false;

      try {
        // Prepare content payloads for bulk upload
        const prep = await this.prepareContentPayloads(
          contentBatch,
          this.config.sourceGuid,
          this.config.targetGuid,
          logger
        );
        const { skippedCount: batchSkippedCount, failedItems: prepFailedItems } = prep;

        // Track skipped items from this batch
        totalSkippedCount += batchSkippedCount;
        // PROD-2310: prep failures (missing mapping, deleted container, unresolved
        // reference) are real failures — fold them into the same counters batch-level
        // API failures use, so they reach content-pusher.ts's totalFailed.
        totalFailureCount += prepFailedItems.length;
        allFailedItems.push(...prepFailedItems);

        prepared = prep.prepared;
        if (prepared.length === 0) {
          // Nothing left to send (every item skipped or failed preparation) — no API call.
          continue;
        }
        // Both lists derive from the same paired array, so index i of one is index i of the other.
        let contentPayloads = prepared.map((p) => p.payload);
        const includedItems = prepared.map((p) => p.source);

        // Execute bulk upload using saveContentItems API with returnBatchID flag
        const saveBatch = (payloads: any[]) =>
          this.config.apiClient.contentMethods.saveContentItems(
            payloads,
            this.config.targetGuid,
            this.config.locale,
            true // returnBatchID flag
          );

        let batchIDResult: any;
        // PROD-2729: the Management API validates every item's GEO data before queueing and
        // rejects the WHOLE request with one 400 naming "items[i].geo.…". One bad JSON-LD block
        // must not fail a batch of up to 100 items, so save again with the offending GEO
        // properties left out of the named items (deleted, never nulled: the target keeps its
        // own values). ASP.NET model binding stops at the first bad value, so each 400 may name
        // only one item: keep going while every round leaves something out, with a cap.
        const geoRejected = new Map<number, GeoValidationError>();
        const maxGeoRounds = prepared.length * (1 + GEO_SEO_KEYS.length);
        for (let round = 0; ; round++) {
          try {
            batchIDResult = await saveBatch(contentPayloads);
            break;
          } catch (saveError: any) {
            const retry = round < maxGeoRounds ? this.withoutRejectedGeo(saveError, prepared) : undefined;
            if (!retry) throw saveError;
            contentPayloads = retry.payloads;
            prepared.forEach((p, idx) => (p.payload = contentPayloads[idx]));
            retry.changed.forEach((validation, idx) => {
              const earlier = geoRejected.get(idx);
              geoRejected.set(idx, earlier ? mergeGeoValidations(earlier, validation) : validation);
            });
          }
        }

        // Extract batch ID from array response
        const batchID = Array.isArray(batchIDResult) ? batchIDResult[0] : batchIDResult;
        // console.log(`📦 Batch ${batchNumber} started with ID: ${batchID}`);

        // Poll batch until completion (pass payloads for error matching)
        const completedBatch = await pollBatchUntilComplete(
          this.config.apiClient,
          batchID,
          this.config.targetGuid,
          contentPayloads, // Pass original payloads for FIFO error matching
          300, // maxAttempts
          2000, // intervalMs
          batchType || "Content" // Use provided batch type or default to 'Content'
        );

        // Extract results from completed batch using only items that were actually sent to the API.
        // contentBatch may include skipped items (orphaned content, missing model, etc.) that were
        // never added to contentPayloads; using it here would shift every result after a skip onto
        // the wrong source item, corrupting the source→target ID mappings.
        // The expected IDs let extraction cross-check each returned itemID against the contentID sent.
        const { successfulItems, failedItems } = extractContentBatchResults(
          completedBatch,
          includedItems,
          prepared.map((p) => p.expectedId)
        );

        // Convert to expected format
        // Filter publishableIds to only include items that are Published (state === 2) in source
        const publishableSuccessItems = successfulItems.filter((item) => {
          const sourceState = item.originalItem?.properties?.state;
          return sourceState === 2; // Only published items
        });

        // Log staging items being skipped from auto-publish
        const stagingItems = successfulItems.filter((item) => item.originalItem?.properties?.state !== 2);
        if (stagingItems.length > 0 && state.autoPublish) {
          console.log(
            ansiColors.gray(
              `    📋 Skipping auto-publish for ${stagingItems.length} content item(s) (not published in source)`
            )
          );
        }

        const batchResult = {
          successCount: successfulItems.length,
          failureCount: failedItems.length,
          skippedCount: 0, // Individual batches don't track skipped items (handled at processBatches level)
          successfulItems: successfulItems.map((item) => ({
            originalContent: item.originalItem,
            newItem: item.newItem,
            newContentId: item.newId,
          })),
          failedItems: failedItems.map((item) => ({
            originalContent: item.originalItem,
            // PROD-2306: clarify the error when the item references a deleted linked list.
            error: this.clarifyFailedItemError(item.originalItem as mgmtApi.ContentItem, item.error),
          })),
          publishableIds: publishableSuccessItems.map((item) => item.newId),
        };

        totalSuccessCount += batchResult.successCount;
        totalFailureCount += batchResult.failureCount;
        allSuccessfulItems.push(...batchResult.successfulItems);
        allFailedItems.push(...batchResult.failedItems);

        // PROD-2729: a "GEO not copied" notice only for items that were saved; an item that then
        // failed in the batch is reported as a failure alone.
        // By position in what was sent: the same contentID can appear twice in a batch.
        const savedIndexes = new Set(successfulItems.map((item) => item.index));
        geoRejected.forEach((validation, idx) => {
          const source = prepared[idx]?.source;
          if (!savedIndexes.has(idx)) return;
          const warning: FailureDetail = {
            name: source?.properties?.referenceName || `Content ${source?.contentID}`,
            error: geoNotCopiedMessage(validation),
            type: "content",
            contentID: source?.contentID,
            guid: this.config.sourceGuid,
            locale: this.config.locale,
            code: GEO_NOT_COPIED_CODE,
          };
          allWarnings.push(warning);
          console.warn(ansiColors.yellow(`⚠️ ${warning.name} (content ${warning.contentID}): ${warning.error}`));
        });
        resultsCounted = true;

        // Update ID mappings for successful uploads
        if (batchResult.successfulItems.length > 0) {
          this.updateContentIdMappings(batchResult.successfulItems);
        }

        console.log("\n");
        // Display individual item results for better visibility
        if (batchResult.successfulItems.length > 0) {
          batchResult.successfulItems.forEach((item) => {
            // const modelName = item.originalContent.properties.definitionName || "Unknown";
            logger.content.created(
              item.originalContent,
              `Type: ${batchType} -  created`,
              this.config.locale,
              state.targetGuid
            );
          });
        }

        if (batchResult.failedItems.length > 0) {
          console.log(`❌ Batch ${batchNumber} failed items:`);
          batchResult.failedItems.forEach((item) => {
            // const modelName = item.originalContent.properties.definitionName || "Unknown";
            logger.content.error(item.originalContent, item.error, this.config.locale, state.targetGuid);
          });
        }

        // Call batch completion callback (for mapping saves, etc.)
        if (this.config.onBatchComplete) {
          try {
            await this.config.onBatchComplete(batchResult, batchNumber);
          } catch (callbackError: any) {
            console.warn(`⚠️ Batch completion callback failed for batch ${batchNumber}: ${callbackError.message}`);
            // Don't fail the entire batch due to callback errors
          }
        }
        // Add small delay between batches to prevent API throttling
        if (i < contentBatches.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      } catch (error: any) {
        console.error(`❌ Bulk batch ${batchNumber} failed:`, error.message);

        // Results already recorded for this batch — the error came from post-processing.
        if (resultsCounted) continue;

        // Batch pusher only handles batches - mark the items that were in flight as failed.
        // PROD-2542: only the PREPARED items; prep failures were already counted above. If
        // preparation itself threw, nothing was counted yet, so the whole batch fails.
        // Individual processing fallbacks should be handled at the sync level
        const inFlight = prepared ? prepared.map((p) => p.source) : contentBatch;
        const failedBatchItems: BatchFailedItem[] = inFlight.map((item) => ({
          originalContent: item,
          error: `Batch processing failed: ${error.message}`,
        }));

        totalFailureCount += failedBatchItems.length;
        allFailedItems.push(...failedBatchItems);
      }
    }

    // Filter final publishableIds to only include items Published (state === 2) in source
    const publishableItems = allSuccessfulItems.filter((item) => {
      const sourceState = item.originalContent?.properties?.state;
      return sourceState === 2; // Only published items
    });

    return {
      successCount: totalSuccessCount,
      failureCount: totalFailureCount,
      skippedCount: totalSkippedCount,
      successfulItems: allSuccessfulItems,
      failedItems: allFailedItems,
      publishableIds: publishableItems.map((item) => item.newContentId),
      warnings: allWarnings.length > 0 ? allWarnings : undefined,
    };
  }

  /**
   * PROD-2729: if `error` is the Management API's 400 rejecting GEO data in a batch save, the
   * payloads to send again (offending GEO properties deleted from the items it names) and one
   * `geoNotCopied` warning per item that changed. Undefined when the error isn't a GEO 400, or when
   * no payload carries the named properties (a retry would fail the same way).
   */
  private withoutRejectedGeo(
    error: any,
    prepared: PreparedContentPayload[]
  ): { payloads: any[]; changed: Map<number, GeoValidationError> } | undefined {
    const byIndex = getItemGeoValidationErrors(error, prepared.length);
    if (!byIndex) return undefined;

    const changed = new Map<number, GeoValidationError>();
    const payloads = prepared.map((p, idx) => {
      const validation = byIndex.get(idx);
      if (!validation) return p.payload;
      const stripped = withoutGeoFields(p.payload, validation.strip);
      if (JSON.stringify(stripped) === JSON.stringify(p.payload)) return p.payload;
      changed.set(idx, validation);
      return stripped;
    });
    return changed.size > 0 ? { payloads, changed } : undefined;
  }

  /**
   * Create batches of content items for bulk processing
   */
  private createContentBatches(contentItems: mgmtApi.ContentItem[], batchSize: number): mgmtApi.ContentItem[][] {
    const batches: mgmtApi.ContentItem[][] = [];
    for (let i = 0; i < contentItems.length; i += batchSize) {
      batches.push(contentItems.slice(i, i + batchSize));
    }
    return batches;
  }

  /**
   * Prepare content payloads for bulk upload API
   * Uses the same payload structure as individual content pusher
   */
  private async prepareContentPayloads(
    contentBatch: mgmtApi.ContentItem[],
    sourceGuid: string,
    targetGuid: string,
    // PROD-2533: needed so an item skipped here is written to the push log, not just the console.
    logger: Logs
  ): Promise<{
    prepared: PreparedContentPayload[];
    skippedCount: number;
    failedItems: BatchFailedItem[];
  }> {
    const prepared: PreparedContentPayload[] = [];
    let skippedCount = 0;
    const failedItems: BatchFailedItem[] = [];

    // No imports needed - using reference mapper directly
    const modelMapper = new ModelMapper(sourceGuid, targetGuid);
    const containerMapper = new ContainerMapper(sourceGuid, targetGuid);
    const assetMapper = new AssetMapper(sourceGuid, targetGuid);

    const failPrepare = (contentItem: mgmtApi.ContentItem, error: any) => {
      const prepareError = error?.message || "payload preparation failed";

      console.error(
        ansiColors.red(
          `✗ Failed to prepare content item ${contentItem.contentID} (${contentItem.properties?.referenceName ?? "unknown"}) - ${prepareError}`
        )
      );

      // PROD-2533: this previously went to the console only, so the push log carried no line
      // at the point an item was skipped - the failure surfaced later, and only as prose
      // inside a page's dropped-module message ("content ... failed earlier"). Log it here so
      // the cause is greppable in the log file at the moment it happens.
      logger.content.error(contentItem, prepareError, this.config.locale, targetGuid);

      // PROD-2310: this item will never reach the target — it's a failure, not a
      // benign skip. Counting it only as `skippedCount` meant it never affected
      // totalFailed/the sync exit code, even though the item didn't sync.
      failedItems.push({
        originalContent: contentItem,
        error: prepareError,
      });
    };

    for (let contentItem of contentBatch) {
      if (contentItem.properties.definitionName.toLowerCase() === "richtextarea" && typeof contentItem.fields?.textblob === "string") {
        // A RichTextArea item skips the model/field-definition work below (it has no custom fields),
        // but not the asset handling: PROD-3497, its textblob's <img src> kept pointing at the
        // source container, and PROD-3449, an image that failed to upload must hold it back.
        //see if it's already mapped
        const existingMapping = this.config.referenceMapper.getContentItemMappingByContentID(
          contentItem.contentID,
          "source"
        );

        let mappingResult: { mappedFields: any; validationWarnings: number };
        try {
          assertNoFailedAssets(contentItem);
          const { ContentFieldMapper } = await import("../../content/content-field-mapper");
          mappingResult = new ContentFieldMapper().mapContentFields(contentItem.fields, {
            referenceMapper: this.config.referenceMapper,
            assetMapper,
            apiClient: this.config.apiClient,
            targetGuid: this.config.targetGuid,
          });
        } catch (error: any) {
          failPrepare(contentItem, error);
          continue;
        }
        if (mappingResult.validationWarnings > 0) {
          console.warn(
            ansiColors.yellow(
              `⚠️  ${contentItem.properties.referenceName}: ${mappingResult.validationWarnings} source asset URL(s) in the text have no uploaded asset and still point at the source`
            )
          );
        }

        const payload = {
          ...contentItem, // Start with original content item
          contentID: existingMapping ? existingMapping.targetContentID : -1,
          fields: mappingResult.mappedFields,
        };

        const targetExists =
          !!existingMapping && !!this.config.referenceMapper.getMappedEntity(existingMapping, "target");
        prepared.push({
          source: contentItem,
          payload,
          expectedId: targetExists ? existingMapping.targetContentID : undefined,
        });
      } else {
        //map the content item to the target instance
        const modelMapping = modelMapper.getModelMappingByReferenceName(
          contentItem.properties.definitionName,
          "source"
        );

        try {
          // STEP 1: Find source model by content item's definitionName (matching original logic)

          let sourceModel: mgmtApi.Model | null = null;
          if (modelMapping) sourceModel = modelMapper.getMappedEntity(modelMapping, "source");

          if (!sourceModel) {
            // Enhanced error reporting for missing content definitions

            const errorDetails = [
              `📋 Content Model Not Found: "${contentItem.properties.definitionName}"`,
              `🔍 Content Item: ${contentItem.properties.referenceName}`,
              `💡 Common causes:`,
              `   • Model was deleted from source instance`,
              `   • Model(s) not included in sync elements`,
            ].join("\n   ");

            throw new Error(
              `Source model not found for content model "${contentItem.properties.definitionName}"\n   ${errorDetails}`
            );
          }

          // STEP 2: Find target model using reference mapper (simplified)

          if (!modelMapping) {
            throw new Error(`Target model mapping not found for: ${sourceModel.referenceName} (ID: ${sourceModel.id})`);
          }

          // Create model object with target ID and fields from source
          const model = {
            id: modelMapping.targetID,
            referenceName: sourceModel.referenceName,
            fields: sourceModel.fields || [],
          };

          // STEP 3: Find container using reference mapper (simplified)
          const containerMapping = containerMapper.getContainerMappingByReferenceName(
            contentItem.properties.referenceName,
            "source"
          );

          if (!containerMapping) {
            throw new Error(`Container mapping not found: ${contentItem.properties.referenceName}`);
          }

          const targetContainer = containerMapper.getMappedEntity(containerMapping, "target");

          // STEP 3.5a: Guard against a stale container mapping (PROD-2309 follow-up).
          // The mapping row can outlive the target container it points to (e.g. the container
          // was deleted/soft-deleted on the target since the last successful mapping) — the
          // container's local cache file is gone, so getMappedEntity returns null here.
          // Previously this fell through and the payload silently reused the SOURCE reference
          // name (properties.referenceName fallback below), which doesn't resolve to any live
          // container on the target; the server's batch engine then throws the same opaque
          // NullReferenceException. Skip here instead, with a reason that makes clear it's the
          // container — not a content reference — that's missing.
          if (!targetContainer) {
            throw new Error(
              `Target container for '${contentItem.properties.referenceName}' (target contentViewID ${containerMapping.targetContentViewID}) ` +
                `no longer exists on the target — it may have been deleted since the last sync. ` +
                `Skipping to avoid a server-side NullReferenceException. Recreate the container or clear its mapping to resume syncing this content.`
            );
          }

          // STEP 3.5b: Guard against unresolved content references (PROD-2309).
          // If a linked/nested content reference has no source→target mapping (e.g. a stale or
          // incomplete mapping), the field mapper leaves the SOURCE contentID in the payload; the
          // server's batch engine then dereferences a non-existent item and throws a
          // NullReferenceException, which reaches the operator as an opaque
          // "Object reference not set to an instance of an object." Skip the item here with a
          // precise, actionable reason instead of shipping a payload that is guaranteed to fail.
          let unresolvedRefs = collectUnresolvedContentReferences(
            contentItem.fields || {},
            this.config.referenceMapper,
            "",
            // PROD-2446: sourceModel carries each field's LinkeContentDropdownValueField/SortIDFieldName
            // setting, needed to recognize an unresolved reference living only in a companion field.
            sourceModel
          );

          // A link to an item that is gone from the source (deleted; its copy and mapping removed by
          // --syncDeletes) can never resolve, so the guard below would block this item for good.
          // The source points at nothing there, so send the item with that link blank, as the source
          // has it, and say so. A link to an item that exists but isn't mapped yet still fails.
          const goneIDs = Array.from(new Set(unresolvedRefs.map((r) => r.contentID))).filter((id) =>
            this.isGoneFromSource(id)
          );
          if (goneIDs.length > 0) {
            const { fields } = stripContentReferences(contentItem.fields || {}, new Set(goneIDs), sourceModel);
            contentItem = { ...contentItem, fields };
            logger.warning(
              `Content item ${contentItem.contentID} (${contentItem.properties?.referenceName}) links to item(s) ` +
                `${goneIDs.join(", ")}, which no longer exist in the source; those links are sent blank.`,
              contentItem
            );
            unresolvedRefs = collectUnresolvedContentReferences(
              contentItem.fields || {},
              this.config.referenceMapper,
              "",
              sourceModel
            );
          }

          if (unresolvedRefs.length > 0) {
            // PROD-2542: when a referenced child failed earlier in this locale (e.g. skipped
            // client-side for a missing required field), say so — that's the actual cause.
            const detail = unresolvedRefs
              .slice(0, 5)
              .map((r) => {
                const child = getFailedContent(r.contentID, this.config.locale);
                const cause = child ? ` (child '${child.referenceName}' skipped: ${child.error})` : "";
                return `${r.path} → source contentID ${r.contentID}${cause}`;
              })
              .join("; ");
            const more = unresolvedRefs.length > 5 ? ` (+${unresolvedRefs.length - 5} more)` : "";
            throw new Error(
              `Unresolved content reference(s) not present in the target mapping: ${detail}${more}. ` +
                `Skipping to avoid a server-side NullReferenceException.`
            );
          }

          // STEP 3.5c: Guard against assets whose upload failed in this run (PROD-3449).
          // The field mapper would rewrite such a URL to the target container, where the asset
          // doesn't exist, and the target saves the item without the image. Its mapping would then
          // record the source version, so later runs skip it and never repair it. Failing it here
          // leaves the mapping as it was, so the next run (after the asset uploads) pushes it again.
          assertNoFailedAssets(contentItem);

          // STEP 4: Check if content already exists using reference mapper (since filtering already happened)
          const existingMapping = this.config.referenceMapper.getContentItemMappingByContentID(
            contentItem.contentID,
            "source"
          );
          const existingTargetContentItem = this.config.referenceMapper.getMappedEntity(existingMapping, "target");
          const isTargetContentItemDeleted = existingMapping && existingTargetContentItem == null;
          let existingContentID = -1;

          // PROD-3076: pass 2 of a reference cycle updates an item pass 1 created moments ago; it is
          // not in the pulled target data yet, so without this it would look deleted and be recreated.
          const createdThisRun = !!this.config.trustSameRunMappings && !!existingMapping && !existingTargetContentItem;

          if (createdThisRun) {
            existingContentID = existingMapping.targetContentID;
          } else if (isTargetContentItemDeleted && state.overwrite) {
            existingContentID = existingMapping ? existingMapping?.targetContentID : -1;
          } else {
            existingContentID = existingTargetContentItem ? existingTargetContentItem.contentID : -1;
          }

          if (!existingMapping && !existingTargetContentItem) {
            //see if this content item has been mapped in another locale
            existingContentID = await findContentInOtherLocale({
              sourceGuid,
              targetGuid,
              sourceContentID: contentItem.contentID,
              locale: this.config.locale,
            });
          }

          // STEP 5: Use proper ContentFieldMapper for field mapping and validation
          const { ContentFieldMapper } = await import("../../content/content-field-mapper");
          const fieldMapper = new ContentFieldMapper();

          const mappingResult = fieldMapper.mapContentFields(contentItem.fields || {}, {
            referenceMapper: this.config.referenceMapper,
            assetMapper,
            apiClient: this.config.apiClient,
            targetGuid: this.config.targetGuid,
            // PROD-2431/PROD-2435: sourceModel carries each field's LinkeContentDropdownValueField
            // setting, needed to remap a linked-content dropdown's companion selection field.
            model: sourceModel,
          });

          // Only log field mapper issues if there are actual errors (not warnings)
          if (mappingResult.validationErrors > 0) {
            console.warn(
              `⚠️ Field mapping errors for ${contentItem.properties.referenceName}: ${mappingResult.validationErrors} errors`
            );
          }

          // STEP 6: Normalize field names and add defaults ONLY for truly missing required fields
          let validatedFields = { ...mappingResult.mappedFields };

          // Create field name mapping: source field names (camelCase) to model field names (as-defined)
          const fieldNameMap = new Map<string, string>();
          const camelize = (str: string): string => {
            return str
              .replace(/(?:^\w|[A-Z]|\b\w)/g, function (word, index) {
                return index === 0 ? word.toLowerCase() : word.toUpperCase();
              })
              .replace(/\s+/g, "");
          };

          if (model && model.fields) {
            model.fields.forEach((fieldDef) => {
              const camelCaseFieldName = camelize(fieldDef.name);
              fieldNameMap.set(camelCaseFieldName, fieldDef.name);
              fieldNameMap.set(fieldDef.name.toLowerCase(), fieldDef.name);
            });
          }

          // STEP 7: Define default SEO and Scripts (matching original logic)
          const defaultSeo = {
            metaDescription: null,
            metaKeywords: null,
            metaHTML: null,
            menuVisible: null,
            sitemapVisible: null,
          };
          const defaultScripts = { top: null, bottom: null };

          // STEP 8: Create payload using EXACT original logic
          // PROD-2729: the spread carries the item's `geo` (dynamic page list items) and any GEO
          // `seo` keys (title, canonicalUrl, robots, ogImage) through as pulled. `defaultSeo` only
          // fills the five older keys when `seo` is null, and nothing here may set `geo` (or a GEO
          // key) to null: on save an omitted property keeps the target's value, null clears it.
          const payload = {
            ...contentItem, // Start with original content item
            contentID: existingContentID,
            fields: validatedFields, // Use validated fields with defaults for required fields
            properties: {
              ...contentItem.properties,
              referenceName: targetContainer?.referenceName || contentItem.properties.referenceName, // Use TARGET container reference name if possible
              itemOrder: existingTargetContentItem
                ? existingTargetContentItem.properties.itemOrder
                : contentItem.properties.itemOrder,
            },
            seo: contentItem.seo ?? defaultSeo,
            scripts: contentItem.scripts ?? defaultScripts,
          };

          prepared.push({
            source: contentItem,
            payload,
            // Only an update of a target item known to exist (or a locale version of one found in
            // another locale) must come back with the same ID.
            expectedId:
              existingTargetContentItem || createdThisRun || (!existingMapping && existingContentID > 0)
                ? existingContentID
                : undefined,
          });
        } catch (error: any) {
          failPrepare(contentItem, error);
          continue;
        }
      }
    }

    return { prepared, skippedCount, failedItems };
  }

  /**
   * Update content ID mappings in reference mapper
   */
  private updateContentIdMappings(successfulItems: BatchSuccessItem[]): void {
    successfulItems.forEach((item) => {
      const sourceContentItem = item.originalContent;
      const targetContentItem = item.newItem as mgmtApi.BatchItem;

      const targetContentItemWithId = {
        ...sourceContentItem,
        contentID: targetContentItem.itemID,
        properties: {
          versionID: targetContentItem.processedItemVersionID,
        },
      } as mgmtApi.ContentItem;

      try {
        this.config.referenceMapper.addMapping(sourceContentItem, targetContentItemWithId);
      } catch (error) {
        console.error(`Unable to create mappings: ${error.message}`);
      }
    });
  }
}
