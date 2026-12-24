import { fileOperations } from "../../core/fileOperations";
import { getApiClient, getState, state, getLoggerForGuid, startTimer, endTimer } from "../../core/state";
import ansiColors from "ansi-colors";
import fs from "fs";
import path from "path";
import { resolveAssetFile, extractFocalPointFromHeaders } from "../assets/asset-utils";
import { getAllChannels } from "../shared/get-all-channels";

export async function downloadAllAssets(guid: string): Promise<void> {
  const fileOps = new fileOperations(guid);
  const apiClient = getApiClient();
  const logger = getLoggerForGuid(guid); // Use GUID-specific logger

  if (!logger) {
    console.warn(`⚠️  No logger found for GUID ${guid}, skipping asset logging`);
    return;
  }

  logger.startTimer();
  // Note: Using shared resolveAssetFile utility for consistent filename handling
  // This ensures URL decoding is consistent between download and processing phases

  // Helper function to get local asset metadata
  function getLocalAssetInfo(filePath: string): { dateModified?: string; exists: boolean } {
    try {
      if (!fs.existsSync(filePath)) {
        return { exists: false };
      }
      const content = JSON.parse(fs.readFileSync(filePath, "utf8"));
      return {
        dateModified: content.dateModified,
        exists: true,
      };
    } catch (error) {
      return { exists: false };
    }
  }

  // Helper function to check if asset needs download based on dateModified
  function shouldDownloadAsset(
    apiAsset: any,
    localInfo: { dateModified?: string; exists: boolean },
    binaryExists: boolean
  ): { shouldDownload: boolean; reason: string } {
    if (!localInfo.exists) {
      return { shouldDownload: true, reason: "new file" };
    }

    // Guard against a poisoned cache: metadata JSON exists but its binary was
    // never written (e.g. an interrupted pull). Change detection would
    // otherwise skip forever, and a later push fails with "asset file not found".
    if (!binaryExists) {
      return { shouldDownload: true, reason: "missing binary" };
    }

    if (!localInfo.dateModified || !apiAsset.dateModified) {
      return { shouldDownload: true, reason: "missing date info" };
    }

    const apiDate = new Date(apiAsset.dateModified);
    const localDate = new Date(localInfo.dateModified);

    if (apiDate > localDate) {
      return { shouldDownload: true, reason: "content changed" };
    }

    return { shouldDownload: false, reason: "unchanged" };
  }

  // Helper function to format file size
  function formatFileSize(bytes: number): string {
    if (bytes === 0) return "0B";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + sizes[i];
  }

  let pageSize = 250;
  let recordOffset = 0;
  let index = 1;
  let totalSuccessfullyDownloaded = 0;
  let totalSkippedAssets = 0;
  let totalAttemptedToProcess = 0;
  let totalRecords = 0;
  const startTime = Date.now();
  let unProcessedAssets: { [key: number]: string } = {};

  try {
    // Phase 1: Collect all asset metadata from all pages
    let allAssets: any[] = [];
    let initialRecords = await apiClient.assetMethods.getMediaList(pageSize, recordOffset, guid);

    totalRecords = initialRecords.totalCount;

    fileOps.createFolder("assets/json");

    // Export first page of JSON
    fileOps.exportFiles("assets/json", index, initialRecords);
    allAssets.push(...initialRecords.assetMedias);
    index++;

    let iterations = Math.ceil(totalRecords / pageSize);
    if (iterations === 0 && totalRecords > 0) iterations = 1;
    else if (totalRecords === 0) iterations = 0;

    // Fetch remaining pages if needed
    if (totalRecords > pageSize) {
      console.log(`📋 Fetching ${iterations - 1} additional pages of asset metadata...`);

      for (let iter = 1; iter < iterations; iter++) {
        recordOffset += pageSize;

        let assetsPage = await apiClient.assetMethods.getMediaList(pageSize, recordOffset, guid);

        fileOps.exportFiles("assets/json", index, assetsPage);
        allAssets.push(...assetsPage.assetMedias);
        index++;
      }
    }

    // PROD-2614: reconcile the local asset cache against the complete media list. Metadata JSON lives
    // at assets/{mediaID}.json (binaries under sub-folders, page dumps under assets/json/), so a root
    // .json whose mediaID is not in the list belongs to an asset deleted upstream: remove its binary
    // (path derived from its own originUrl) and then the JSON. Only when every page was fetched —
    // a partial list must never trigger deletes.
    if (allAssets.length >= totalRecords) {
      const assetsRoot = fileOps.getDataFolderPath("assets");
      const liveMediaIds = new Set(allAssets.map((a) => String(a.mediaID)));
      if (fs.existsSync(assetsRoot)) {
        for (const file of fs.readdirSync(assetsRoot) || []) {
          // Media files that are themselves JSON (translation files, config mocks, ...) live at this
          // same root under their own names. Only a `{digits}.json` whose content carries that mediaID
          // is metadata; anything else is a binary and must be left alone.
          const match = /^(\d+)\.json$/.exec(file);
          if (!match) continue;
          const mediaId = match[1];
          if (liveMediaIds.has(mediaId)) continue;
          const jsonPath = path.join(assetsRoot, file);
          let stale: any;
          try {
            stale = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
          } catch {
            continue; // not parseable as metadata: not ours to delete
          }
          if (!stale || typeof stale !== "object" || String(stale.mediaID) !== mediaId) continue;
          if (stale.originUrl) {
            const binaryPath = resolveAssetFile(assetsRoot, stale.originUrl);
            if (binaryPath === null) {
              logger.warning(
                `Kept the binary of deleted asset ${mediaId}. Refused: the asset's path is not inside the assets folder`
              );
            } else if (fs.existsSync(binaryPath)) {
              fs.unlinkSync(binaryPath);
            }
          }
          fs.unlinkSync(jsonPath);
          logger.info(`Removed deleted asset file: ${file}`);
        }
      }
      // Paged metadata dumps (assets/json/N.json) beyond the pages written by this run are stale.
      const pagesDir = path.join(assetsRoot, "json");
      if (fs.existsSync(pagesDir)) {
        for (const file of fs.readdirSync(pagesDir) || []) {
          const n = Number(file.replace(/\.json$/, ""));
          if (file.endsWith(".json") && Number.isInteger(n) && n >= index) {
            fs.unlinkSync(path.join(pagesDir, file));
          }
        }
      }
    }

    // Group assets by downloadable batches
    const downloadableAssets = [];
    const skippableAssets = [];

    for (const asset of allAssets) {
      const assetJsonPath = path.join(fileOps.getDataFolderPath("assets"), `${asset.mediaID}.json`);
      const localInfo = getLocalAssetInfo(assetJsonPath);
      // Assets with an originUrl have a binary on disk; verify it exists so a
      // metadata-only cache entry doesn't cause a permanent skip.
      const binaryPath = asset.originUrl
        ? resolveAssetFile(fileOps.getDataFolderPath("assets"), asset.originUrl)
        : null;
      const binaryExists = asset.originUrl ? binaryPath !== null && fs.existsSync(binaryPath) : true;
      const downloadDecision = shouldDownloadAsset(asset, localInfo, binaryExists);

      if (downloadDecision.shouldDownload) {
        downloadableAssets.push({ asset, reason: downloadDecision.reason });
      } else {
        logger.asset.skipped(asset);
        skippableAssets.push({ asset, reason: downloadDecision.reason });
      }
    }

    if (skippableAssets.length > 0) {
      logger.changeDetectionSummary("asset", downloadableAssets.length, skippableAssets.length);
    }

    // Phase 3: Download only the assets that need updating
    if (downloadableAssets.length === 0) {
      return;
    }

    // Batch processing for downloads
    const CONCURRENT_BATCH_SIZE = 10;
    const batches = [];

    for (let i = 0; i < downloadableAssets.length; i += CONCURRENT_BATCH_SIZE) {
      batches.push(downloadableAssets.slice(i, i + CONCURRENT_BATCH_SIZE));
    }

    // Process each batch concurrently
    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex];

      // Create download promises for this batch
      const downloadPromises = batch.map(async (item) => {
        const { asset, reason } = item;
        try {
          // Download actual file if it has an originUrl
          if (asset.originUrl) {
            const assetFilesPath = resolveAssetFile(fileOps.getDataFolderPath("assets"), asset.originUrl);
            if (assetFilesPath === null) {
              // Reported by the catch below, like any other failed download
              throw new Error("Refused: the asset's path is not inside the assets folder");
            }
            const success = await fileOps.downloadFile(asset.originUrl, assetFilesPath);

            if (success) {
              // Capture focal point from the image response headers so it can be
              // synced through to the target on push (the Media list API does not
              // return focal point, only the served image headers do).
              const focal = extractFocalPointFromHeaders(success.headers);
              if (focal.focalX !== undefined) asset.focalX = focal.focalX;
              if (focal.focalY !== undefined) asset.focalY = focal.focalY;

              // Write the metadata JSON only after the binary lands on disk, so
              // an interrupted pull can't leave a metadata-only (poisoned) entry.
              fileOps.exportFiles(`assets`, asset.mediaID.toString(), asset);
              const sizeDisplay = asset.size ? formatFileSize(asset.size) : "";
              logger.asset.downloaded(asset);
              return { success: true, asset };
            } else {
              logger.asset.error(asset, "Download failed");
              throw new Error("Download failed");
            }
          } else {
            // Asset without downloadable file - just metadata, safe to write now
            fileOps.exportFiles(`assets`, asset.mediaID.toString(), asset);
            logger.warning("Asset without downloadable file", asset);
            // logger.asset.downloaded(asset);
            return { success: true, asset };
          }
        } catch (error: any) {
          logger.asset.error(asset, error.message || "Unknown error");
          unProcessedAssets[asset.mediaID] = asset.fileName;
          return { success: false, asset, error };
        }
      });

      // Wait for this batch to complete
      const results = await Promise.all(downloadPromises);

      // Update counters
      for (const result of results) {
        totalAttemptedToProcess++;
        if (result.success) {
          totalSuccessfullyDownloaded++;
        }
      }
    }

    // Final skipped assets processing for progress
    totalSkippedAssets = skippableAssets.length;

    // Performance and summary reporting
    logger.endTimer();
    const unprocessedCount = Object.keys(unProcessedAssets).length;

    logger.summary("pull", totalSuccessfullyDownloaded, unprocessedCount, totalSkippedAssets);
  } catch (error: any) {
    console.error("Error in downloadAllAssets:", error);
    throw error;
  }
}
