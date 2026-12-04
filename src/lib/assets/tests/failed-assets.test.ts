import { failedAssets } from "../failed-assets";

const asset = {
  mediaID: 7,
  fileName: "banner-01.png",
  edgeUrl: "https://cdn.example.com/src/promotions/banner-01.png",
  originUrl: "https://origin.example.com/src/promotions/banner-01.png",
};

describe("failedAssets (PROD-3449)", () => {
  beforeEach(() => failedAssets.reset());

  it("finds nothing when no asset failed", () => {
    expect(failedAssets.findReferences({ img: { url: asset.edgeUrl } })).toEqual([]);
  });

  it("finds an attachment, a URL field and rich text using the asset, by edge or origin URL", () => {
    failedAssets.record(asset, "503");
    const refs = failedAssets.findReferences({
      bannerImage: { url: asset.edgeUrl, label: "x" },
      gallery: [{ url: "https://cdn.example.com/src/ok.png" }, { url: asset.originUrl }],
      link: asset.edgeUrl.toUpperCase(),
      body: `<p><img src="${asset.edgeUrl}?w=200"></p>`,
      title: "banner-01.png",
    });
    expect(refs.map((r) => r.path)).toEqual(["bannerImage.url", "gallery[1].url", "link", "body"]);
    expect(refs[0].asset).toEqual({ mediaID: 7, fileName: "banner-01.png", error: "503" });
  });

  it("doesn't match a longer URL that only starts with the failed one", () => {
    failedAssets.record({ ...asset, edgeUrl: "https://cdn.example.com/src/logo.svg", originUrl: undefined }, "503");
    expect(failedAssets.findReferences({ img: { url: "https://cdn.example.com/src/logo.svg.png" } })).toEqual([]);
    expect(failedAssets.findReferences({ img: { url: "https://cdn.example.com/src/logo.svg" } })).toHaveLength(1);
  });

  it("PROD-3497: finds rich text using the asset protocol-relative, through another host, or encoded", () => {
    failedAssets.record({ ...asset, fileName: "my banner.png", edgeUrl: "https://cdn.example.com/src/promotions/my banner.png" }, "503");
    const refs = failedAssets.findReferences({
      a: `<img src="//cdn.example.com/src/promotions/my%20banner.png">`,
      b: `<img src="https://custom-cdn.example.org/src/promotions/my%20banner.png">`,
      c: `see https://cdn.example.com/src/promotions/my%20banner.png&nbsp;here`,
      d: `<img src="https://cdn.example.com/other-container/promotions/my%20banner.png">`,
    });
    expect(refs.map((r) => r.path)).toEqual(["a", "b", "c"]);
  });

  it("forgets failures on reset", () => {
    failedAssets.record(asset, "503");
    failedAssets.reset();
    expect(failedAssets.find(asset.edgeUrl)).toBeUndefined();
    expect(failedAssets.size).toBe(0);
  });
});
