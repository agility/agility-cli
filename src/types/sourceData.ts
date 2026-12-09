import * as mgmtApi from "@agility/management-sdk";

export interface PageModuleExtended extends mgmtApi.PageModule {
  title: string;
}

/**
 * Standardized source data structure for all pusher operations
 * Replaces 'any' type usage with proper TypeScript interfaces
 */
export interface SourceData {
  pages: mgmtApi.PageItem[];
  content: mgmtApi.ContentItem[];
  models: mgmtApi.Model[];
  templates: mgmtApi.PageModel[];
  lists: mgmtApi.Container[];
  containers: mgmtApi.Container[];
  assets: mgmtApi.Media[];
  galleries: mgmtApi.assetMediaGrouping[];
}

/**
 * Standardized progress callback for all pusher operations
 * Consolidates tracking into single callback pattern
 */
export type PusherProgressCallback = (
  processed: number,
  total: number,
  status: "success" | "error" | "skipped",
  itemName?: string
) => void;

/** Entity kind a FailureDetail refers to. */
export type FailureDetailType =
  | "content"
  | "page"
  | "asset"
  | "gallery"
  | "container"
  | "model"
  | "template"
  | "urlRedirection"
  | "listOrder"; // PROD-3078: a list whose target order was kept (warnings only)

/**
 * Individual failure detail with optional link metadata
 */
export interface FailureDetail {
  name: string;
  error: string;
  // Entity kind. "content"/"page" also drive the CMS link in the ERROR SUMMARY.
  type?: FailureDetailType;
  pageID?: number; // Source page ID for page links
  contentID?: number; // Source content ID for content links
  mediaID?: number; // Source media ID for asset failures
  guid?: string; // Source instance GUID
  locale?: string; // Locale code
  model?: string; // PROD-2542: model of a content item that failed client-side validation
  fields?: string[]; // PROD-2542: required fields it was missing, as "name (Type)"
  code?: string; // Stable warning code, e.g. "geoNotCopied" (PROD-2729)
}

/**
 * Standardized pusher result interface for all pusher operations
 * Replaces inline type definitions with consistent response structure
 */
export interface PusherResult {
  successful: number;
  failed: number;
  skipped: number;
  status: "success" | "error";
  publishableIds?: number[]; // Optional: target instance IDs for workflow operations (content items and pages only)
  failureDetails?: FailureDetail[]; // Individual failure details for error summary
  // PROD-2316: non-blocking notices (e.g. a page module dropped because its content couldn't be
  // resolved). Reuses the FailureDetail shape — `error` carries the warning text — so the same
  // CMS-link helpers work. These are surfaced in their own summary section and never affect the
  // failure counts or the exit code.
  warningDetails?: FailureDetail[];
}

/**
 * Pusher function signature with standardized types
 */
export type PusherFunction = (
  sourceData: SourceData,
  referenceMapper: any, // TODO: Import proper ReferenceMapper type
  onProgress?: PusherProgressCallback
) => Promise<PusherResult>;
