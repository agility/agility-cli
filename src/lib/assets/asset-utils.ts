import * as path from "path";

const UNPARSEABLE_ASSET_PATH = "error-parsing-asset-path";

/**
 * True when a decoded asset path can be joined to the assets folder without leaving it:
 * no NUL, no `.` or `..` segment (with either slash), and not absolute.
 */
export function isSafeAssetRelativePath(p: string): boolean {
  if (p.includes("\0")) return false;
  if (path.isAbsolute(p)) return false;
  // A drive prefix is only special on Windows; elsewhere "A: plan.pdf" is an ordinary file name.
  if (path.sep === "\\" && /^[a-zA-Z]:/.test(p)) return false;
  return !p.split(/[\\/]/).some((segment) => segment === "." || segment === "..");
}

// Helper to get base file path (relative to assets folder)
// Handles different URL structures:
// 1. https://cdn.agilitycms.com/guid/assets/folder/file.jpg -> folder/file.jpg
// 2. /instance-name/folder/file.jpg -> folder/file.jpg
// 3. /instance-name/file.jpg -> file.jpg
// Never returns a path that leaves the assets folder; an unsafe one becomes "error-parsing-asset-path".
export function getAssetFilePath(originUrl: string): string {
  return parseAssetPath(originUrl).relativePath;
}

/**
 * Local file for an asset inside `assetsRoot`, or null when its originUrl is empty, can't be parsed,
 * or resolves outside that folder. Use this, not a join, before reading, writing or deleting the file.
 */
export function resolveAssetFile(assetsRoot: string, originUrl: string): string | null {
  const { relativePath, usable } = parseAssetPath(originUrl);
  if (!usable) return null;

  const fromRoot = path.relative(path.resolve(assetsRoot), path.resolve(assetsRoot, relativePath));
  // Not a bare startsWith(".."): a file may be named "..foo.jpg".
  const isOutside =
    fromRoot === "" || fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot);
  return isOutside ? null : path.join(assetsRoot, relativePath);
}

// `usable` is false when relativePath is a placeholder rather than the asset's own path.
function parseAssetPath(originUrl: string): { relativePath: string; usable: boolean } {
  try {
    if (!originUrl) {
      console.warn("[Asset Utils] Empty originUrl provided to getAssetFilePath");
      return { relativePath: "unknown-asset", usable: false };
    }

    let pathname: string;
    try {
      // Try parsing as a full URL first, encoding any spaces/special chars that make URL() throw
      const safeUrl = originUrl.replace(/\s+/g, "%20");
      const url = new URL(safeUrl);
      // Still percent-encoded here; it is decoded once, at the end
      pathname = url.pathname;
    } catch (e) {
      // If not a full URL, assume it's a path like /instance-name/folder/file.jpg
      if (typeof originUrl === "string" && originUrl.startsWith("/")) {
        pathname = originUrl.split("?")[0]; // Use the path directly, remove query params
      } else {
        console.error(
          `[Asset Utils] Cannot parse originUrl: ${originUrl}. It is not a full URL and does not start with /.`
        );
        return { relativePath: UNPARSEABLE_ASSET_PATH, usable: false };
      }
    }

    const assetsMarker = "/assets/";
    const assetsIndex = pathname.indexOf(assetsMarker);

    let relativePath: string;

    if (assetsIndex !== -1) {
      // Case 1: Found "/assets/", extract path after it
      relativePath = pathname.substring(assetsIndex + assetsMarker.length);
    } else if (pathname.startsWith("/")) {
      // Case 2 & 3: Path starts with '/', assume /instance-name/... structure
      const pathParts = pathname.split("/").filter((part) => part !== ""); // Split and remove empty parts
      if (pathParts.length > 1) {
        // Remove the first part (instance-name or guid) and join the rest
        // This assumes the first part is a segment NOT part of the asset's actual path in the container
        relativePath = pathParts.slice(1).join("/");
      } else if (pathParts.length === 1) {
        // Only one part after splitting, likely just the filename at the root level of the implicit container
        relativePath = pathParts[0];
      } else {
        console.warn(`[Asset Utils] Could not determine relative path from pathname: ${pathname}`);
        return { relativePath: "unknown-asset", usable: false };
      }
    } else {
      // This case should ideally not be reached if the initial try/catch for URL parsing and path check works
      console.warn(
        `[Asset Utils] Unexpected pathname format (not starting with '/' after URL parse failed): ${pathname}. Using it directly.`
      );
      relativePath = pathname; // Fallback
    }

    // Decode URI components and remove potential leading/trailing slashes
    const decodedPath = decodeURIComponent(relativePath.replace(/^\/+|\/+$/g, ""));
    if (!isSafeAssetRelativePath(decodedPath)) {
      return { relativePath: UNPARSEABLE_ASSET_PATH, usable: false };
    }
    return { relativePath: decodedPath, usable: true };
  } catch (e: any) {
    console.error(`[Asset Utils] Error parsing originUrl: ${originUrl}`, e);
    return { relativePath: UNPARSEABLE_ASSET_PATH, usable: false };
  }
}

export interface FocalPoint {
  focalX?: string;
  focalY?: string;
}

/**
 * Extract focal point (focalX/focalY) from an image's response headers.
 *
 * Agility surfaces focal point via the CDN media endpoint as the
 * `agility-focal-x` / `agility-focal-y` headers. These are the only headers we
 * trust: the raw blob/S3 object-metadata headers are not a reliable source, so
 * an image must be served through the CDN for its focal point to be captured.
 *
 * Node lower-cases all incoming header names, so we look up lower-cased keys.
 */
export function extractFocalPointFromHeaders(headers: Record<string, any> | undefined | null): FocalPoint {
  if (!headers) return {};

  const readHeader = (name: string): string | undefined => {
    const value = headers[name];
    if (value === undefined || value === null) return undefined;
    // Node may hand back a string[] for repeated headers; take the first entry.
    const raw = Array.isArray(value) ? value[0] : value;
    const trimmed = `${raw}`.trim();
    return trimmed !== "" ? trimmed : undefined;
  };

  const focal: FocalPoint = {};
  const focalX = readHeader("agility-focal-x");
  const focalY = readHeader("agility-focal-y");
  if (focalX !== undefined) focal.focalX = focalX;
  if (focalY !== undefined) focal.focalY = focalY;
  return focal;
}
