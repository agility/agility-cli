import * as path from "path";
import { resetState } from "core/state";
import {
  getAssetFilePath,
  getAssetUrlPath,
  extractFocalPointFromHeaders,
  isSafeAssetRelativePath,
  resolveAssetFile,
} from "lib/assets/asset-utils";

beforeEach(() => {
  resetState();
  jest.spyOn(console, "log").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

// ─── getAssetFilePath ─────────────────────────────────────────────────────────

describe("getAssetFilePath", () => {
  describe("full URLs with /assets/ segment", () => {
    it("extracts the path after /assets/ from a cdn.agilitycms.com URL", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/folder/file.jpg");
      expect(result).toBe("folder/file.jpg");
    });

    it("extracts the path after /assets/ from an aglty.io URL", () => {
      const result = getAssetFilePath("https://cdn-usa2.aglty.io/guid/assets/images/hero.png");
      expect(result).toBe("images/hero.png");
    });

    it("extracts a deeply nested path after /assets/", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/2024/01/docs/report.pdf");
      expect(result).toBe("2024/01/docs/report.pdf");
    });

    it("strips query parameters from URLs with /assets/", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/image.jpg?w=800&h=600");
      expect(result).toBe("image.jpg");
    });

    it("handles a filename directly under /assets/ (no subdirectory)", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/logo.svg");
      expect(result).toBe("logo.svg");
    });
  });

  describe("path-style URLs (no scheme)", () => {
    it("removes the first segment (instance name) and returns the rest", () => {
      const result = getAssetFilePath("/instance-name/folder/file.jpg");
      expect(result).toBe("folder/file.jpg");
    });

    it("returns the filename when there is only one segment after the instance name", () => {
      const result = getAssetFilePath("/instance-name/file.jpg");
      expect(result).toBe("file.jpg");
    });

    it("strips query parameters from path-style URLs", () => {
      const result = getAssetFilePath("/instance-name/image.png?foo=bar");
      expect(result).toBe("image.png");
    });

    it("handles deeply nested path-style URLs", () => {
      const result = getAssetFilePath("/my-instance/a/b/c/file.txt");
      expect(result).toBe("a/b/c/file.txt");
    });
  });

  describe("URLs with spaces / encoded characters", () => {
    it("decodes percent-encoded characters in full URLs", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/my%20file.jpg");
      expect(result).toBe("my file.jpg");
    });

    it("handles spaces in full URL by encoding them before parsing", () => {
      const result = getAssetFilePath("https://cdn.agilitycms.com/guid/assets/my file.jpg");
      expect(result).toBe("my file.jpg");
    });
  });

  describe("edge / error cases", () => {
    it('returns "unknown-asset" for an empty string and logs a warning', () => {
      const warnSpy = jest.spyOn(console, "warn");
      const result = getAssetFilePath("");
      expect(result).toBe("unknown-asset");
      expect(warnSpy).toHaveBeenCalled();
    });

    it('returns "error-parsing-asset-path" for a non-URL, non-path string and logs an error', () => {
      const errorSpy = jest.spyOn(console, "error");
      const result = getAssetFilePath("not-a-url-or-path");
      expect(result).toBe("error-parsing-asset-path");
      expect(errorSpy).toHaveBeenCalled();
    });

    it("handles a path that is just a single slash (empty segments)", () => {
      const warnSpy = jest.spyOn(console, "warn");
      const result = getAssetFilePath("/");
      // path.split('/').filter(x => x !== '') yields [] — falls into warn + 'unknown-asset'
      expect(result).toBe("unknown-asset");
      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe("table-driven: known URL patterns", () => {
    it.each([
      ["https://cdn-eu.aglty.io/abc123/assets/photos/cat.jpg", "photos/cat.jpg"],
      ["https://origin.aglty.io/abc123/assets/videos/intro.mp4", "videos/intro.mp4"],
      ["/my-guid/subfolder/document.pdf", "subfolder/document.pdf"],
    ])("getAssetFilePath(%s) === %s", (input, expected) => {
      expect(getAssetFilePath(input)).toBe(expected);
    });
  });
});

// ─── paths that leave the assets folder (PROD-3807) ───────────────────────────

const UNSAFE_ORIGIN_URLS = [
  "https://cdn.example.test/instance/..%2F..%2Fx.txt",
  "https://cdn.example.test/instance/%2e%2e%2f%2e%2e%2fx.txt",
  "https://cdn.example.test/instance/..%5C..%5Cx.txt",
  "https://cdn.example.test/instance/folder%2F..%2F..%2Fx.txt",
  "https://cdn.example.test/instance/%252Ftmp%252Fx.txt",
  "https://cdn.example.test/instance/..%252F..%252F..%252Fcanary.txt",
  "https://cdn.example.test/instance/x%00.txt",
  "https://cdn.agilitycms.com/guid/assets/..%2F..%2Fx.txt",
  "https://cdn.agilitycms.com/guid/assets/%2e%2e%2f%2e%2e%2fx.txt",
  "https://cdn.agilitycms.com/guid/assets/..%252F..%252Fx.txt",
  "https://cdn.agilitycms.com/guid/assets/..%5C..%5Cx.txt",
  "/instance/../../x.txt",
  "/instance/..%2F..%2Fx.txt",
  "/guid/assets/../../x.txt",
];

// What 2.0.1 returned. File names on disk depend on it, so a change here moves customers' files.
const UNCHANGED_FROM_2_0_1 = [
  ["https://cdn.agilitycms.com/guid/assets/folder/file.jpg", "folder/file.jpg"],
  ["https://cdn.agilitycms.com/guid/assets/folder/my%20file.jpg", "folder/my file.jpg"],
  ["https://cdn.agilitycms.com/guid/assets/my%2520file.jpg", "my file.jpg"],
  ["https://cdn.agilitycms.com/guid/assets/100%25.jpg", "error-parsing-asset-path"],
  ["https://cdn.agilitycms.com/guid/assets/100%.jpg", "error-parsing-asset-path"],
  ["https://cdn.agilitycms.com/guid/assets/..foo.jpg", "..foo.jpg"],
  ["/instance/folder/my%20file.jpg", "folder/my file.jpg"],
  ["/instance/folder/100%.jpg", "error-parsing-asset-path"],
  ["", "unknown-asset"],
  ["not-a-url-or-path", "error-parsing-asset-path"],
  ["/", "unknown-asset"],
  ["https://cdn.example.test/", "unknown-asset"],
  ["https://cdn.agilitycms.com/guid/assets/", ""],
];

describe("getAssetFilePath — unchanged from 2.0.1", () => {
  it.each(UNCHANGED_FROM_2_0_1)("getAssetFilePath(%j) === %j", (input, expected) => {
    expect(getAssetFilePath(input)).toBe(expected);
  });
});

describe("getAssetUrlPath — the unchecked path, for comparing", () => {
  it.each(UNCHANGED_FROM_2_0_1)("getAssetUrlPath(%j) === %j", (input, expected) => {
    expect(getAssetUrlPath(input)).toBe(expected);
  });

  it("keeps a parent segment, which getAssetFilePath and resolveAssetFile refuse", () => {
    expect(getAssetUrlPath("https://example.com/assets/..%2Fcanary.txt")).toBe("../canary.txt");
  });
});

describe("getAssetFilePath — refuses unsafe paths (PROD-3807)", () => {
  it.each(UNSAFE_ORIGIN_URLS)("returns the error placeholder for %s", (originUrl) => {
    expect(getAssetFilePath(originUrl)).toBe("error-parsing-asset-path");
  });
});

describe("isSafeAssetRelativePath", () => {
  it.each(["file.jpg", "folder/file.jpg", "..foo.jpg", "a/..foo/b..jpg", "...", "..%2Fx.txt"])("allows %s", (p) => {
    expect(isSafeAssetRelativePath(p)).toBe(true);
  });

  it.each(["..", ".", "../x", "a/../b", "a\\..\\b", "a/./b", "a/..", "/x", "a\0b"])("refuses %j", (p) => {
    expect(isSafeAssetRelativePath(p)).toBe(false);
  });

  describe("drive prefixes", () => {
    function loadWithPath(platformPath: path.PlatformPath): typeof import("lib/assets/asset-utils") {
      let loaded: any;
      jest.isolateModules(() => {
        jest.doMock("path", () => platformPath);
        loaded = require("lib/assets/asset-utils");
      });
      jest.dontMock("path");
      return loaded;
    }

    it.each(["A: plan.pdf", "C:notes.txt"])("are part of the file name on macOS and Linux: %s", (name) => {
      const posix = loadWithPath(path.posix);
      const originUrl = `https://cdn.agilitycms.com/guid/assets/${name}`;
      expect(posix.isSafeAssetRelativePath(name)).toBe(true);
      expect(posix.resolveAssetFile("/out/assets", originUrl)).toBe(`/out/assets/${name}`);
    });

    it.each(["C:\\x.txt", "C:x.txt", "\\x.txt"])("are refused on Windows, as is a rooted path: %s", (name) => {
      const win32 = loadWithPath(path.win32);
      const originUrl = `https://cdn.agilitycms.com/guid/assets/${encodeURIComponent(name)}`;
      expect(win32.isSafeAssetRelativePath(name)).toBe(false);
      expect(win32.resolveAssetFile("C:\\out\\assets", originUrl)).toBeNull();
    });
  });
});

describe("resolveAssetFile", () => {
  const root = path.join("out", "guid", "assets");

  it.each(UNCHANGED_FROM_2_0_1)("joins what getAssetFilePath returns to the root for %j", (originUrl, relativePath) => {
    expect(resolveAssetFile(root, originUrl)).toBe(path.join(root, relativePath));
  });

  it("keeps an absolute root absolute", () => {
    const absoluteRoot = path.resolve(root);
    expect(resolveAssetFile(absoluteRoot, "/instance/file.jpg")).toBe(path.join(absoluteRoot, "file.jpg"));
  });

  it.each(UNSAFE_ORIGIN_URLS)("returns null for %s", (originUrl) => {
    expect(resolveAssetFile(root, originUrl)).toBeNull();
  });
});

// ─── extractFocalPointFromHeaders ─────────────────────────────────────────────

describe("extractFocalPointFromHeaders", () => {
  it("reads the CDN focal point headers (agility-focal-x/-y)", () => {
    const result = extractFocalPointFromHeaders({
      "agility-focal-x": "0.25",
      "agility-focal-y": "0.75",
    });
    expect(result).toEqual({ focalX: "0.25", focalY: "0.75" });
  });

  it("ignores blob/S3 object-metadata headers (only trusts the CDN headers)", () => {
    const result = extractFocalPointFromHeaders({
      "x-ms-meta-focalx": "10",
      "x-ms-meta-focaly": "20",
      "x-amz-meta-focalx": "5",
      "x-amz-meta-focaly": "6",
    });
    expect(result).toEqual({});
  });

  it("returns only the axis that is present", () => {
    const result = extractFocalPointFromHeaders({ "agility-focal-x": "0.4" });
    expect(result).toEqual({ focalX: "0.4" });
  });

  it("ignores blank / whitespace-only header values", () => {
    const result = extractFocalPointFromHeaders({ "agility-focal-x": "  ", "agility-focal-y": "" });
    expect(result).toEqual({});
  });

  it("trims surrounding whitespace from values", () => {
    const result = extractFocalPointFromHeaders({ "agility-focal-x": " 0.3 " });
    expect(result).toEqual({ focalX: "0.3" });
  });

  it("takes the first entry when a header arrives as an array", () => {
    const result = extractFocalPointFromHeaders({ "agility-focal-x": ["0.1", "0.9"] as any });
    expect(result).toEqual({ focalX: "0.1" });
  });

  it("returns an empty object when there are no focal headers", () => {
    expect(extractFocalPointFromHeaders({ "content-type": "image/png" })).toEqual({});
  });

  it("returns an empty object for undefined/null headers", () => {
    expect(extractFocalPointFromHeaders(undefined)).toEqual({});
    expect(extractFocalPointFromHeaders(null)).toEqual({});
  });
});
