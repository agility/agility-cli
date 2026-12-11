import * as fs from "fs";
import * as path from "path";
import { renderManageReference } from "../reference";
import { registry } from "../registry";

describe("docs/manage-commands.md", () => {
  it("is up to date with the registry (run `npm run docs:manage` to regenerate)", () => {
    const file = path.join(__dirname, "..", "..", "..", "docs", "manage-commands.md");
    expect(fs.readFileSync(file, "utf8")).toBe(renderManageReference());
  });

  it("lists every registry command", () => {
    const doc = renderManageReference();
    for (const e of registry) expect(doc).toContain(`agility manage ${e.resource} ${e.action}`);
  });
});
