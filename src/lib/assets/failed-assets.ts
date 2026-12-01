/**
 * PROD-3449: the source assets whose upload failed in this run.
 *
 * When an asset upload fails (e.g. a 503), the asset gets no mapping. A content item that uses it
 * was still pushed: the field mapper's container-prefix fallback rewrites the URL to the target
 * container, where no such asset exists, and the target saved the item without the image. The
 * item's mapping then recorded its source version, so later runs skipped it and never repaired it.
 *
 * The asset pusher records each failed upload here; the content batch processor fails any item that
 * references one, so it gets no new mapping version and the next run pushes it again.
 *
 * Only assets that failed in THIS run are recorded. An item that points at an asset deleted from
 * the source behaves as before. A process-level singleton, reset at the start of each push.
 */
import type * as mgmtApi from "@agility/management-sdk";

export interface FailedAsset {
  mediaID: number;
  fileName: string;
  error: string;
}

export interface FailedAssetReference {
  /** Dotted field path inside the content item's fields, e.g. "bannerImage.url". */
  path: string;
  asset: FailedAsset;
}

class FailedAssets {
  private byUrl = new Map<string, FailedAsset>();
  // PROD-3497: the same file is reached through other hosts and protocol-relative URLs in rich text,
  // so a failed asset is also known by its path (container + folders + file name).
  private byPath = new Map<string, FailedAsset>();

  reset(): void {
    this.byUrl.clear();
    this.byPath.clear();
  }

  get size(): number {
    return this.byUrl.size;
  }

  /** Record a source asset whose upload failed, under every URL content may use for it. */
  record(media: Pick<mgmtApi.Media, "mediaID" | "fileName" | "edgeUrl" | "originUrl">, error: string): void {
    const entry: FailedAsset = { mediaID: media.mediaID, fileName: media.fileName, error };
    for (const url of [media.edgeUrl, media.originUrl]) {
      const key = normalize(url);
      if (key) this.byUrl.set(key, entry);
      const path = pathKey(url);
      if (path) this.byPath.set(path, entry);
    }
  }

  /** The failed asset a URL points at, if any. */
  find(url: string): FailedAsset | undefined {
    const key = normalize(url);
    return key ? this.byUrl.get(key) : undefined;
  }

  /**
   * Every place in a content item's fields that uses a failed asset: an attachment's `url`, a
   * field whose value is the asset URL, or a string (e.g. rich text) that contains it.
   */
  findReferences(fields: any): FailedAssetReference[] {
    if (this.byUrl.size === 0 || !fields || typeof fields !== "object") return [];
    const refs: FailedAssetReference[] = [];
    const seen = new Set<string>();

    const visit = (value: any, path: string) => {
      if (typeof value === "string") {
        const add = (asset: FailedAsset) => {
          const key = `${path}\u0000${asset.mediaID}`;
          if (!seen.has(key)) {
            seen.add(key);
            refs.push({ path, asset });
          }
        };
        const lower = value.toLowerCase();
        this.byUrl.forEach((asset, url) => {
          if (containsUrl(lower, url)) add(asset);
        });
        if (this.byPath.size > 0 && value.includes("//")) {
          for (const match of value.match(URL_IN_TEXT) || []) {
            const asset = this.byPath.get(pathKey(match) || "");
            if (asset) add(asset);
          }
        }
        return;
      }
      if (Array.isArray(value)) {
        value.forEach((item, i) => visit(item, `${path}[${i}]`));
        return;
      }
      if (value && typeof value === "object") {
        for (const [key, child] of Object.entries(value)) visit(child, path ? `${path}.${key}` : key);
      }
    };

    visit(fields, "");
    return refs;
  }
}

/** `url` occurs in `text` as a whole URL, not as the start of a longer one (logo.svg vs logo.svg.png). */
function containsUrl(text: string, url: string): boolean {
  for (let i = text.indexOf(url); i !== -1; i = text.indexOf(url, i + 1)) {
    const next = text.charAt(i + url.length);
    if (next === "" || /[?#"'()<>\s]/.test(next)) return true;
  }
  return false;
}

// Any URL in text, with or without a scheme, up to a character that ends it in HTML or prose.
const URL_IN_TEXT = /(?:https?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?\/[^\s"'<>\\[\]{}|^`]*/gi;

/** Lower-cased, decoded path of a URL (no host, query, fragment, trailing punctuation or entity). */
function pathKey(url: string | undefined | null): string | null {
  if (!url || typeof url !== "string") return null;
  try {
    const trimmed = url.trim().replace(/&(?:[a-z]+|#\d+|#x[0-9a-f]+);.*$/i, "").replace(/[.,;:!]+$/, "");
    const parsed = new URL(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed);
    let path = parsed.pathname;
    try {
      path = decodeURI(path);
    } catch {
      // keep the encoded form
    }
    return path && path !== "/" ? path.toLowerCase() : null;
  } catch {
    return null;
  }
}

function normalize(url: string | undefined | null): string | null {
  if (!url || typeof url !== "string") return null;
  const trimmed = url.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export const failedAssets = new FailedAssets();
