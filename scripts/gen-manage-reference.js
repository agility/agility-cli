// Writes docs/manage-commands.md from the built registry. Run `npm run docs:manage` (builds first).
const fs = require("fs");
const path = require("path");
const dist = path.join(__dirname, "..", "dist");
// Same path mapping as src/index.ts, so dist's "lib/..." imports resolve.
require("tsconfig-paths").register({
  baseUrl: dist,
  paths: { "lib/*": ["lib/*"], "core/*": ["core/*"], core: ["core"], "types/*": ["types/*"] },
});
const { renderManageReference } = require(path.join(dist, "manage", "reference"));
const out = path.join(__dirname, "..", "docs", "manage-commands.md");
fs.writeFileSync(out, renderManageReference());
console.log(`✓ wrote ${path.relative(process.cwd(), out)}`);
