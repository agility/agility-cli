import ansiColors from "ansi-colors";
import * as mgmtApi from "@agility/management-sdk";
import { getAssetFilePath, resolveAssetFile } from "../shared";
import { state, getApiClient, getLoggerForGuid, recordSavedTarget } from "../../core/state";
import { AssetMapper } from "../mappers/asset-mapper";
import { Logs } from "../../core/logs";
const FormData = require("form-data");
import { fileOperations } from "../../core/fileOperations";
import path from "path";
import { GalleryMapper } from "lib/mappers/gallery-mapper";
import { preflightReport } from "../preflight/preflight-report";
import { keptTargetChanges } from "./kept-target-changes";
import { failedAssets } from "../assets/failed-assets";
import { withTransientRetry, isTransientError } from "../shared/transient-retry";
import { FailureDetail, PusherResult } from "../../types/sourceData";

/**
 * Build the focal-point query string (`&focalX=..&focalY=..`) for an asset upload.
 *
 * Focal point is captured from the image response headers during download and
 * persisted onto the per-asset JSON (assets/{mediaID}.json). We read it back
 * here so the target instance stores the same focal point as the source.
 * Returns an empty string when the asset has no focal point.
 */
export function buildFocalPointQuery(media: mgmtApi.Media, sourceGuid: string): string {
  try {
    const fileOps = new fileOperations(sourceGuid);
    const stored = fileOps.readJsonFile(`assets/${media.mediaID}.json`);
    if (!stored) return "";

    const params: string[] = [];
    const focalX = stored.focalX;
    const focalY = stored.focalY;
    if (focalX !== undefined && focalX !== null && `${focalX}`.trim() !== "") {
      params.push(`focalX=${encodeURIComponent(`${focalX}`.trim())}`);
    }
    if (focalY !== undefined && focalY !== null && `${focalY}`.trim() !== "") {
      params.push(`focalY=${encodeURIComponent(`${focalY}`.trim())}`);
    }
    return params.length > 0 ? `&${params.join("&")}` : "";
  } catch {
    return "";
  }
}

/**
 * Extract meaningful error message from API errors
 */
function extractErrorMessage(error: any): string {
  // Check for direct axios response data first (our direct axios calls)
  if (error?.response?.data) {
    const data = error.response.data;
    if (typeof data === "string") return data;
    if (data.exceptionMessage) return data.exceptionMessage; // Agility API format
    if (data.message) return data.message;
    if (data.error) return data.error;
    if (data.Message) return data.Message;
    if (data.Error) return data.Error;
    if (data.title) return data.title;
  }
  // Check for SDK-wrapped axios response data
  if (error?.innerError?.response?.data) {
    const data = error.innerError.response.data;
    if (typeof data === "string") return data;
    if (data.exceptionMessage) return data.exceptionMessage;
    if (data.message) return data.message;
    if (data.error) return data.error;
    if (data.Message) return data.Message;
    if (data.Error) return data.Error;
  }
  // Fall back to error message
  return error?.message || error?.innerError?.message || String(error);
}

export async function pushAssets(
  sourceData: mgmtApi.Media[], // TODO: Type these
  targetData: mgmtApi.Media[], // TODO: Type these
  onProgress?: (processed: number, total: number, status?: "success" | "error") => void
): Promise<PusherResult> {
  resetRetryBreaker();
  // Extract data from sourceData - unified parameter pattern
  const assets: mgmtApi.Media[] = sourceData || [];

  // Get state values and logger
  const { sourceGuid, targetGuid, locale, preview: isPreview } = state;
  const logger = getLoggerForGuid(sourceGuid);

  if (!assets || assets.length === 0) {
    logger.log("INFO", "No assets found to process.");
    console.log("No assets found to process.");
    return { status: "success", successful: 0, failed: 0, skipped: 0 };
  }

  const apiClient = getApiClient();

  // Initialize reference mapper and asset mapper
  // const referenceMapper = new ReferenceMapperV2();
  const referenceMapper = new AssetMapper(sourceGuid, targetGuid);

  // PROD-2627: earlier versions appended a second record instead of repointing, so a source asset
  // could be mapped to two target assets (or two sources to one target). Collapse those first,
  // using the pulled data to pick the live, same-path pair. Scoped runs (--models, --pages,
  // --containers) only see part of the source assets, so they can't judge and leave records alone.
  const isScopedRun = !!(state.models || state.modelsWithDeps || state.pages || state.pageScope || state.containers);
  if (!isScopedRun) {
    const removedRecords = referenceMapper.resolveDuplicateRecords(assets, targetData || []);
    if (removedRecords > 0) {
      logger.log("INFO", `Removed ${removedRecords} duplicate asset mapping record(s) left by an earlier sync`);
    }
  }

  let defaultContainer: mgmtApi.assetContainer | null = null;
  try {
    defaultContainer = await apiClient.assetMethods.getDefaultContainer(targetGuid);
  } catch (err: any) {
    console.error("✗ Error fetching default asset container:", err.message);
    return { status: "error", successful: 0, failed: 0, skipped: 0 };
  }

  const totalAssets = assets.length;
  let successful = 0;
  let failed = 0;
  let skipped = 0;
  let processedAssetsCount = 0;
  let overallStatus: "success" | "error" = "success";
  const failureDetails: FailureDetail[] = [];

  const fileOps = new fileOperations(sourceGuid);
  const basePath = fileOps.getDataFolderPath();

  for (const media of assets) {
    let currentStatus: "success" | "error" = "success";
    // PROD-3449: whether the target already has a copy content can use if this asset fails
    let hasUsableTargetAsset = false;
    try {
      // null when the path isn't inside the assets folder; refused below if the asset needs an upload
      const absoluteLocalFilePath = resolveAssetFile(fileOps.getDataFolderPath("assets"), media.originUrl);

      // Extract container folder path from asset's originUrl (not local path)
      const assetRelativePath = getAssetFilePath(media.originUrl); // e.g., "folder/file.jpg" or "file.jpg"
      const containerFolderPath = path.dirname(assetRelativePath); // e.g., "folder" or "."

      // root level folder needs to be "/", otherwise the variable is OK to use.
      let folderPath = containerFolderPath === "." ? "/" : containerFolderPath;

      // Use simplified change detection pattern
      const existingMapping = referenceMapper.getAssetMapping(media, "source");

      // Also check if asset already exists in target by originKey (path+filename)
      const targetAssetByOriginKey = targetData.find((t) => t.originKey === media.originKey);

      // Debug logging for asset matching (verbose mode)
      if (state.verbose && !existingMapping && !targetAssetByOriginKey) {
        // Show first few target originKeys for comparison
        const sampleTargetKeys = targetData.slice(0, 3).map((t) => t.originKey);
      }

      // If no mapping but asset exists by originKey in target, create mapping and skip
      if (!existingMapping && targetAssetByOriginKey) {
        referenceMapper.addMapping(media, targetAssetByOriginKey);
        logger.asset.skipped(media, "already exists in target by path", targetGuid);
        preflightReport.record({
          phase: "Assets",
          action: "skip",
          name: media.fileName,
          detail: "already exists in target by path",
        });
        skipped++;
        continue;
      }

      // get the target asset, check if the source and targets need updates
      let targetAsset: mgmtApi.Media =
        targetData.find((targetAsset) => targetAsset.mediaID === existingMapping?.targetMediaID) || null;

      // PROD-2627: an asset upload is path-based, so pushing to a target asset that is missing or sits
      // at a different path creates a second copy instead of updating it. Resolve those cases first.
      hasUsableTargetAsset = !!targetAsset;
      let recreate = false;
      let recreateReason = "";
      let moveToFolder: string | null = null;
      let conflictReason: string | null = null;

      if (existingMapping && !targetAsset) {
        const sameKeyOwner = targetAssetByOriginKey
          ? referenceMapper.getAssetMapping(targetAssetByOriginKey, "target")
          : null;
        if (targetAssetByOriginKey && !sameKeyOwner) {
          // the mapped target asset is gone but an unmapped asset sits at the same path: relink to it
          referenceMapper.relinkTarget(existingMapping, targetAssetByOriginKey);
          targetAsset = targetAssetByOriginKey;
          // relinked to a live target copy, which content can use even if the upload below fails
          hasUsableTargetAsset = true;
        } else if (state.overwrite) {
          recreate = true;
          recreateReason = `mapped target asset (ID: ${existingMapping.targetMediaID}) no longer exists on the target; recreating`;
        } else if (referenceMapper.hasSourceChanged(media)) {
          conflictReason = `Warning: mapped target asset (ID: ${existingMapping.targetMediaID}) no longer exists on the target! Add \`--overwrite\` flag to recreate it.`;
        } else {
          // deleted on the target and unchanged on the source: nothing to push, leave the deletion alone
          const detail = `mapped target asset (ID: ${existingMapping.targetMediaID}) was deleted on the target and the source is unchanged`;
          logger.asset.skipped(media, detail, targetGuid);
          preflightReport.record({ phase: "Assets", action: "skip", name: media.fileName, detail });
          skipped++;
          continue;
        }
      } else if (existingMapping && targetAsset) {
        const sourcePath = getAssetFilePath(media.originUrl);
        const targetPath = getAssetFilePath(targetAsset.originUrl);
        // Gallery assets live under MediaGroupings/{galleryID}/, and gallery IDs differ per instance;
        // their placement follows the gallery mapping on upload, not the folder path.
        const isGalleryPath = (p: string) => p.startsWith("MediaGroupings/");
        if (sourcePath !== targetPath && !isGalleryPath(sourcePath) && !isGalleryPath(targetPath)) {
          // Use the paths recorded at the last sync to tell which side moved.
          const recordedSourcePath = existingMapping.sourceUrl ? getAssetFilePath(existingMapping.sourceUrl) : null;
          const recordedTargetPath = existingMapping.targetUrl ? getAssetFilePath(existingMapping.targetUrl) : null;
          const sourceMoved = recordedSourcePath !== null && recordedSourcePath !== sourcePath;
          const targetMoved = recordedTargetPath === null || recordedTargetPath !== targetPath;

          if (path.basename(sourcePath) !== path.basename(targetPath)) {
            // a rename can't be moved into place; with --overwrite upload it under the source name
            if (state.overwrite) {
              recreate = true;
              recreateReason = `target asset is named ${path.basename(targetPath)}, source is ${path.basename(sourcePath)}; uploading under the source name`;
            } else {
              conflictReason = `asset is ${targetPath} on the target but ${sourcePath} on the source (renamed); use --overwrite to upload it under the source name`;
            }
          } else if ((sourceMoved && !targetMoved) || state.overwrite) {
            moveToFolder = folderPath;
          } else {
            const who = sourceMoved ? "moved on both sides" : "moved on the target";
            conflictReason = `asset is in ${path.dirname(targetPath)} on the target but ${path.dirname(sourcePath)} on the source (${who}); use --overwrite to move it to ${path.dirname(sourcePath)}`;
          }
        }
      }

      if (conflictReason) {
        logger.asset.skipped(media, conflictReason, targetGuid);
        preflightReport.record({ phase: "Assets", action: "conflict", name: media.fileName, detail: conflictReason });
        skipped++;
        continue;
      }

      if (moveToFolder !== null) {
        const moveDetail = `move from ${path.dirname(getAssetFilePath(targetAsset.originUrl))} to ${moveToFolder}`;
        if (state.preflight) {
          preflightReport.record({ phase: "Assets", action: "update", name: media.fileName, detail: moveDetail });
        } else {
          await apiClient.assetMethods.moveFile(targetAsset.mediaID, moveToFolder, targetGuid);
          // the target asset now sits at the source path, so the upload replaces it in place
          const updatedAsset = await updateAsset(
            media,
            absoluteLocalFilePath,
            folderPath,
            apiClient,
            sourceGuid,
            targetGuid,
            referenceMapper,
            logger
          );
          referenceMapper.addMapping(media, updatedAsset);
          recordSavedTarget("asset", media.mediaID, updatedAsset, media.originKey);
          logger.asset.uploaded(media, moveDetail, targetGuid);
        }
        successful++;
        continue;
      }

      const shouldCreate = (existingMapping === null && !targetAssetByOriginKey) || recreate;

      const hasTargetChanges = existingMapping !== null && referenceMapper.hasTargetChanged(targetAsset);
      const hasSourceChanges = existingMapping !== null && referenceMapper.hasSourceChanged(media);

      // Both sides changed since the last sync: a conflict. Only the target changed: kept, with a
      // warning (see kept-target-changes.ts). Either is replaced with the source under --overwrite.
      const isConflict = existingMapping !== null && hasTargetChanges && hasSourceChanges;
      const isKeptTargetChange = existingMapping !== null && hasTargetChanges && !hasSourceChanges;
      const isOverwrite = state.overwrite;
      const shouldSkip = existingMapping !== null && !hasTargetChanges && !hasSourceChanges;
      // Update if:
      //  We have existing mapping
      //  AND We are not skipping because target AND source have no changes
      //  AND Either IF
      //       We have no conflict
      //       OR we are in overwrite mode (force update even if conflict)
      const shouldUpdate =
        existingMapping !== null && !shouldSkip && ((!isConflict && !isKeptTargetChange) || isOverwrite);

      if (absoluteLocalFilePath === null && (shouldCreate || shouldUpdate)) {
        const action = shouldCreate ? "create" : "update";
        const reason = "its path is not inside the assets folder";
        if (!state.preflight) throw new Error(`Refused to ${action} the asset: ${reason}`);
        // As for content that fails validation: "invalid" in the plan, counted as a skip, no exit code
        const detail = `would ${action} but would be refused: ${reason}`;
        logger.asset.skipped(media, detail, targetGuid);
        preflightReport.record({ phase: "Assets", action: "invalid", name: media.fileName, detail });
        skipped++;
        continue;
      }

      if (shouldCreate) {
        // Asset needs to be created (doesn't exist in target)
        if (state.preflight) {
          preflightReport.record({
            phase: "Assets",
            action: "create",
            name: media.fileName,
            ...(recreate ? { detail: recreateReason } : {}),
          });
        } else {
          const createdAsset = await createAsset(
            media,
            absoluteLocalFilePath,
            folderPath,
            apiClient,
            sourceGuid,
            targetGuid,
            referenceMapper,
            logger
          );
          referenceMapper.addMapping(media, createdAsset);
          recordSavedTarget("asset", media.mediaID, createdAsset, media.originKey);
        }
        successful++;
      } else if (shouldUpdate) {
        // Asset exists but needs updating
        if (state.preflight) {
          preflightReport.record({ phase: "Assets", action: "update", name: media.fileName });
        } else {
          const updatedAsset = await updateAsset(
            media,
            absoluteLocalFilePath,
            folderPath,
            apiClient,
            sourceGuid,
            targetGuid,
            referenceMapper,
            logger
          );
          referenceMapper.addMapping(media, updatedAsset);
          recordSavedTarget("asset", media.mediaID, updatedAsset, media.originKey);
        }
        successful++;
      } else if (shouldSkip) {
        // Asset exists and is up to date - skip
        logger.asset.skipped(media, "up to date, skipping", targetGuid);
        preflightReport.record({ phase: "Assets", action: "skip", name: media.fileName, detail: "up to date" });
        skipped++;
      } else if (isKeptTargetChange) {
        const change = {
          type: "asset" as const,
          name: media.fileName,
          sourceID: media.mediaID,
          targetID: targetAsset?.mediaID,
        };
        keptTargetChanges.record(change);
        console.warn(ansiColors.yellow(keptTargetChanges.formatLine(change)));
        logger.asset.skipped(media, "target changed since the last sync, kept", targetGuid);
        preflightReport.record({
          phase: "Assets",
          action: "skip",
          name: media.fileName,
          detail: "target changed since the last sync and the source didn't; kept the target's version",
        });
        skipped++;
      } else if (isConflict) {
        // Conflict: both sides changed since the last sync and --overwrite was not set.
        logger.asset.skipped(
          media,
          "conflict: source and target both changed since the last sync; use --overwrite to replace the target",
          targetGuid
        );
        preflightReport.record({
          phase: "Assets",
          action: "conflict",
          name: media.fileName,
          detail: "source and target both changed; use --overwrite to force",
        });
        skipped++;
      }
    } catch (error: any) {
      const errorMsg = extractErrorMessage(error);
      logger.asset.error(media, errorMsg, targetGuid);
      // PROD-3449: content using this asset must not be pushed without it (see failed-assets.ts).
      // Only for a failure a later run can clear (a 5xx/429/408 or dropped connection that outlasted
      // the retries) and only when the target has no copy to point at. An asset whose update failed
      // keeps working on the target, and a permanent failure (a 400/413/415/500 rejection, a missing or
      // 0-byte local file) fails the same way every run, so holding content back would block it for good.
      if (!hasUsableTargetAsset && isTransientError(error)) {
        failedAssets.record(media, errorMsg);
      }
      // PROD-2629: without a detail the ERROR SUMMARY and --jsonSummary `failures` carried only
      // the count ("N items failed (see details above)").
      failureDetails.push({
        name: media.fileName,
        error: errorMsg,
        type: "asset",
        mediaID: media.mediaID,
        guid: sourceGuid,
      });

      failed++;
      currentStatus = "error";
      overallStatus = "error";
    } finally {
      // Increment and call progress for each media item
      processedAssetsCount++;
      if (onProgress) {
        onProgress(processedAssetsCount, totalAssets, overallStatus);
      }
    }
  }

  console.log(
    ansiColors.yellow(`Processed ${successful}/${totalAssets} assets (${failed} failed, ${skipped} skipped)`)
  );
  return { status: overallStatus, successful, failed, skipped, failureDetails };
}

/**
 * Create a new asset in the target instance
 * Note: We make direct axios call instead of SDK because SDK doesn't include form-data headers
 */
async function createAsset(
  media: mgmtApi.Media,
  absoluteLocalFilePath: string | null,
  folderPath: string,
  apiClient: mgmtApi.ApiClient,
  sourceGuid: string,
  targetGuid: string,
  referenceMapper: AssetMapper,
  logger: Logs
): Promise<mgmtApi.Media> {
  if (absoluteLocalFilePath === null) {
    throw new Error("Refused: the asset's path is not inside the assets folder");
  }

  // Handle gallery if present
  let targetMediaGroupingID = await resolveGalleryMapping(media, apiClient, sourceGuid, targetGuid);

  const fs = require("fs");
  const pathModule = require("path");

  // Resolve to absolute path from workspace root
  const resolvedPath = pathModule.resolve(process.cwd(), absoluteLocalFilePath);

  // Check file exists and has content
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Local asset file not found: ${resolvedPath}`);
  }

  const fileStats = fs.statSync(resolvedPath);
  if (fileStats.size === 0) {
    throw new Error(`Local asset file is empty (0 bytes): ${resolvedPath}`);
  }

  const response = await postAssetUpload({
    media,
    resolvedPath,
    folderPath,
    targetMediaGroupingID,
    apiClient,
    sourceGuid,
    targetGuid,
    logger,
  });

  const uploadedMediaArray = response.data as mgmtApi.Media[];

  if (!uploadedMediaArray || uploadedMediaArray.length === 0) {
    throw new Error(`API did not return uploaded media details for ${media.fileName}`);
  }

  const uploadedMedia = uploadedMediaArray[0];

  logger.asset.uploaded(media, "uploaded", targetGuid);

  return uploadedMedia;
}

/**
 * PROD-3449: retries are per upload, and assets upload one after another, so during a long outage
 * every asset would wait out the full backoff (minutes each with Retry-After) and the run would look
 * hung for hours. After this many assets in a row fail even with retries, stop retrying for the rest
 * of the run, so it fails fast and reports them; the next upload that succeeds turns retries back on.
 */
const RETRY_BREAKER_THRESHOLD = 5;
const retryBreaker = { consecutiveFailures: 0, open: false };

function resetRetryBreaker(): void {
  retryBreaker.consecutiveFailures = 0;
  retryBreaker.open = false;
}

/**
 * POST one file to asset/upload, retrying transient failures (PROD-3449).
 * Direct axios call instead of the SDK: the SDK's executePost doesn't include form.getHeaders(),
 * which multipart uploads need. The form is rebuilt for every attempt, because a file stream can
 * only be sent once. An upload is path-based, so sending it again replaces the same asset.
 */
async function postAssetUpload(args: {
  media: mgmtApi.Media;
  resolvedPath: string;
  folderPath: string;
  targetMediaGroupingID: number;
  apiClient: mgmtApi.ApiClient;
  sourceGuid: string;
  targetGuid: string;
  logger: Logs;
}): Promise<any> {
  const { media, resolvedPath, folderPath, targetMediaGroupingID, apiClient, sourceGuid, targetGuid, logger } = args;
  const fs = require("fs");
  const axios = require("axios");

  const baseUrl = (apiClient as any)._options?.baseUrl || determineBaseUrl(targetGuid);
  const focalPointQuery = buildFocalPointQuery(media, sourceGuid);
  const apiPath = `asset/upload?folderPath=${encodeURIComponent(folderPath)}&groupingID=${targetMediaGroupingID}${focalPointQuery}`;
  const url = `${baseUrl}/api/v1/instance/${targetGuid}/${apiPath}`;

  try {
    const response = await withTransientRetry(
      async () => {
        const form = new FormData();
        const stream = fs.createReadStream(resolvedPath);
        form.append("files", stream, media.fileName);
        // Read the token on each attempt, so a token refreshed during the run is used.
        const token = (apiClient as any)._options?.token;
        try {
          return await axios.post(url, form, {
            headers: {
              ...form.getHeaders(), // Critical: include multipart boundary
              Authorization: `Bearer ${token}`,
              "Cache-Control": "no-cache",
            },
            maxContentLength: Infinity,
            maxBodyLength: Infinity,
          });
        } catch (error) {
          // A failed attempt may not have read the file; close it rather than wait for GC.
          stream.destroy();
          throw error;
        }
      },
      {
        delaysMs: retryBreaker.open ? [] : undefined,
        onRetry: (error, attempt, delayMs) =>
          logger.warning(
            `Asset ${media.fileName} upload failed (${extractErrorMessage(error)}); retry ${attempt} in ${delayMs / 1000}s`
          ),
      }
    );
    resetRetryBreaker();
    return response;
  } catch (error) {
    if (isTransientError(error)) {
      retryBreaker.consecutiveFailures++;
      if (!retryBreaker.open && retryBreaker.consecutiveFailures >= RETRY_BREAKER_THRESHOLD) {
        retryBreaker.open = true;
        logger.warning(
          `${RETRY_BREAKER_THRESHOLD} asset uploads in a row failed after retries; not retrying further uploads in this run until one succeeds.`
        );
      }
    }
    throw error;
  }
}

/**
 * Determine base URL for a GUID (fallback if not available from SDK)
 */
function determineBaseUrl(guid: string): string {
  const separator = guid.split("-");
  if (separator[1] === "d") return "https://mgmt-dev.aglty.io";
  if (separator[1] === "u") return "https://mgmt.aglty.io";
  if (separator[1] === "us2") return "https://mgmt-usa2.aglty.io";
  if (separator[1] === "c") return "https://mgmt-ca.aglty.io";
  if (separator[1] === "e") return "https://mgmt-eu.aglty.io";
  if (separator[1] === "a") return "https://mgmt-aus.aglty.io";
  return "https://mgmt.aglty.io";
}

/**
 * Update an existing asset in the target instance
 * Note: We make direct axios call instead of SDK because SDK doesn't include form-data headers
 */
async function updateAsset(
  media: mgmtApi.Media,
  absoluteLocalFilePath: string | null,
  folderPath: string,
  apiClient: mgmtApi.ApiClient,
  sourceGuid: string,
  targetGuid: string,
  referenceMapper: AssetMapper,
  logger: Logs
): Promise<mgmtApi.Media> {
  if (absoluteLocalFilePath === null) {
    throw new Error("Refused: the asset's path is not inside the assets folder");
  }

  // Handle gallery if present
  let targetMediaGroupingID = await resolveGalleryMapping(media, apiClient, sourceGuid, targetGuid);

  const fs = require("fs");
  const pathModule = require("path");

  // Resolve to absolute path from workspace root
  const resolvedPath = pathModule.resolve(process.cwd(), absoluteLocalFilePath);

  // Check file exists and has content
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Local asset file not found: ${resolvedPath}`);
  }

  const fileStats = fs.statSync(resolvedPath);
  if (fileStats.size === 0) {
    throw new Error(`Local asset file is empty (0 bytes): ${resolvedPath}`);
  }

  const response = await postAssetUpload({
    media,
    resolvedPath,
    folderPath,
    targetMediaGroupingID,
    apiClient,
    sourceGuid,
    targetGuid,
    logger,
  });

  const uploadedMediaArray = response.data as mgmtApi.Media[];

  if (!uploadedMediaArray || uploadedMediaArray.length === 0) {
    throw new Error(`API did not return uploaded media details for ${media.fileName}`);
  }

  const uploadedMedia = uploadedMediaArray[0];

  logger.asset.uploaded(media, "uploaded", targetGuid);

  return uploadedMedia;
}

/**
 * Resolve gallery mapping for an asset
 * Returns the target gallery ID or -1 if no gallery
 */
async function resolveGalleryMapping(
  media: mgmtApi.Media,
  apiClient: mgmtApi.ApiClient,

  sourceGuid: string,
  targetGuid: string
  // referenceMapper: AssetMapper,
): Promise<number> {
  let targetMediaGroupingID = -1;

  // we need to get the gallery from the media
  const galleryName = media.mediaGroupingName;

  const referenceMapper = new GalleryMapper(sourceGuid, targetGuid);

  if (media.mediaGroupingID > 0 && media.mediaGroupingName) {
    try {
      // Check mapper first for existing gallery mapping
      const galleryMapping = referenceMapper.getGalleryMappingByMediaGroupingID(media.mediaGroupingID, "source");
      if (galleryMapping) {
        targetMediaGroupingID = galleryMapping.targetMediaGroupingID;
      } else {
        // Fallback: Check API directly if not in mapper
        // TODO: use local target instance files to get the gallery
        const gallery = await apiClient.assetMethods.getGalleryByName(targetGuid, media.mediaGroupingName);
        if (gallery) {
          targetMediaGroupingID = gallery.mediaGroupingID;
        }
      }
    } catch (error: any) {
      // Gallery doesn't exist - this is normal, asset will upload without gallery
      console.log(
        `[Asset] Gallery ${media.mediaGroupingName} not found - asset will upload without gallery association`
      );
    }
  }

  return targetMediaGroupingID;
}
