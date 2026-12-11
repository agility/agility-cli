import { Endpoint } from "./types";
import { registry, resources } from "./registry";
import { MANAGE_GLOBAL_OPTIONS } from "./command";

/**
 * Renders docs/manage-commands.md from the registry, so the command reference can't drift from the
 * code. `npm run docs:manage` writes it; a test fails when the checked-in file is out of date.
 */
export function renderManageReference(endpoints: Endpoint[] = registry): string {
  const lines: string[] = [];
  lines.push("# `agility manage` command reference");
  lines.push("");
  lines.push("<!-- Generated from src/manage/registry by `npm run docs:manage`. Do not edit by hand. -->");
  lines.push("");
  lines.push(
    "How `manage` works (output, the `--json` result document, exit codes, confirmation) is in the README's " +
      "[Manage Command](../README.md#manage-command) section. This page lists every command."
  );
  lines.push("");
  lines.push("## Flags every command takes");
  lines.push("");
  lines.push("| Flag | Type | Default | Description |");
  lines.push("|---|---|---|---|");
  for (const [name, opt] of Object.entries(MANAGE_GLOBAL_OPTIONS)) {
    const type = opt.choices ? (opt.choices as string[]).join("\\|") : String(opt.type);
    const def = opt.default === undefined ? "" : `\`${JSON.stringify(opt.default)}\``;
    lines.push(`| \`--${name}\` | ${type} | ${def} | ${String(opt.describe).replace(/\|/g, "\\|")} |`);
  }
  lines.push("");

  const reads = endpoints.filter((e) => e.effect === "read").length;
  const writes = endpoints.filter((e) => e.effect === "write").length;
  const deletes = endpoints.filter((e) => e.effect === "delete").length;
  lines.push(
    `${endpoints.length} commands: ${reads} reads, ${writes} writes, ${deletes} deletes, plus \`manage request\`.`
  );
  lines.push("");

  const order = resources().filter((r) => endpoints.some((e) => e.resource === r));
  lines.push(order.map((r) => `[${r}](#${r})`).join(" · "));
  lines.push("");

  for (const resource of order) {
    lines.push(`## ${resource}`);
    lines.push("");
    lines.push("| Command | Effect | Arguments | Description |");
    lines.push("|---|---|---|---|");
    for (const e of endpoints.filter((x) => x.resource === resource)) {
      const positionals = e.args.filter((a) => a.kind === "positional").map((a) => `<${a.name}>`);
      const usage = ["agility manage", e.resource, e.action, ...positionals].join(" ");
      const flags = e.args
        .filter((a) => a.kind === "flag")
        .map((a) => {
          const bits = [`\`--${a.name}\``, a.type];
          if (a.required) bits.push("required");
          if (a.choices) bits.push(a.choices.join("|"));
          if (a.default !== undefined) bits.push(`default ${JSON.stringify(a.default)}`);
          return `${bits[0]} (${bits.slice(1).join(", ")})`;
        });
      const pos = e.args.filter((a) => a.kind === "positional").map((a) => `\`${a.name}\` (${a.type}): ${a.describe}`);
      const notes: string[] = [];
      if (e.needsLocale) notes.push("needs a locale");
      if (e.paged) notes.push("paged");
      if (e.batched) notes.push("waits for its batch (`--timeout`, `--no-wait`)");
      const args = [...pos, ...flags, ...notes.map((n) => `*${n}*`)].join("<br>") || "";
      lines.push(
        `| \`${usage}\` | ${e.effect} | ${args.replace(/\|/g, "\\|")} | ${e.describe.replace(/\|/g, "\\|")} |`
      );
    }
    lines.push("");
  }

  lines.push("## request");
  lines.push("");
  lines.push("| Command | Effect | Arguments | Description |");
  lines.push("|---|---|---|---|");
  lines.push(
    "| `agility manage request <method> <path>` | any | `method`: GET, POST, PUT or DELETE<br>`path`: relative to `/api/v1/instance/<guid>/`, e.g. `roles`<br>`--data` (json) | A raw Management API call, for routes the SDK doesn't wrap. POST, PUT and DELETE are treated as writes. |"
  );
  lines.push("");
  return lines.join("\n");
}
