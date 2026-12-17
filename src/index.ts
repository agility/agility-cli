#!/usr/bin/env node

// Enable TypeScript path mapping at runtime
const { register } = require("tsconfig-paths");
register({
  baseUrl: __dirname,
  paths: {
    "lib/*": ["lib/*"],
    "core/*": ["core/*"],
    core: ["core"],
    "types/*": ["types/*"],
  },
});

import * as yargs from "yargs";

import colors from "ansi-colors";
import inquirer from "inquirer";
import searchList from "inquirer-search-list";
inquirer.registerPrompt("search-list", searchList);

import {
  Auth,
  state,
  setState,
  resetState,
  enableReverseSync,
  primeFromEnv,
  systemArgs,
  workflowArgs,
  verifyArgs,
  normalizeProcessArgs,
  normalizeArgv,
} from "./core";
import { Pull } from "./core/pull";
import { Push } from "./core/push";
import { runVerifyCommand } from "./core/verify";
import { WorkflowOperation } from "./lib/workflows";

import { initializeLogger, getLogger, finalizeLogger } from "./core/state";
import { emitAbortSummary, resolveCliVersion } from "./core/json-summary";
import { emitRunEnd, emitRunStart, initEvents, runEnded } from "./core/events";
import { EXIT_CODES } from "./api-runtime/outcome";
import { registerManageCommand } from "./manage/command";

let auth: Auth;

// TODO: Do not hardcode this
yargs.exitProcess(false);

// The API commands keep stdout for their result, so `agility manage ... | jq` works.
const API_COMMANDS = ["manage"];
if (API_COMMANDS.indexOf(process.argv[2]) === -1) {
  console.log(colors.yellow("Welcome to Agility CLI."));
}

// Default command - shows instructions when no command is provided
yargs.command({
  command: "$0",
  describe: "Default command - shows available commands",
  handler: function () {
    console.log(colors.cyan("\nAvailable commands:"));
    console.log(colors.white("  pull              - Pull your Agility instance locally"));
    console.log(colors.white("  push              - Push your instance to a target instance"));
    console.log(colors.white("  sync              - Sync your instance (alias for push with updates enabled)"));
    console.log(
      colors.white("  reverse-sync      - Sync the target back to the source, reusing the original mapping files")
    );
    console.log(
      colors.white("  verify            - Compare a synced target against its source and report every difference")
    );
    console.log(
      colors.white("  workflowOperation - Perform workflow operations (publish, unpublish, approve, decline)")
    );
    console.log(
      colors.white("  manage            - Call the Management API directly: agility manage <resource> <action>")
    );
    console.log(colors.white("\nFor more information, use: --help"));
    console.log("");
  },
});

yargs.command({
  command: "login",
  describe: "Login to Agility.",
  builder: {
    ...systemArgs,
    // Add any login-specific args here if needed
  },
  handler: async function (argv) {
    resetState(); // Clear any previous command state

    // Normalize argv to handle rich text editor character conversions
    argv = normalizeArgv(argv);

    // Prime state from .env file before applying command line args
    const envPriming = primeFromEnv();
    if (envPriming.hasEnvFile && envPriming.primedValues.length > 0) {
      console.log(colors.cyan(`📄 Found .env file, primed: ${envPriming.primedValues.join(", ")}`));
    }

    setState(argv);
    // PROD-3590: login is the browser sign-in, so --headless (which makes runs fail fast instead of
    // opening one) must not stop it.
    state.headless = false;
    auth = new Auth();
    const isAuthorized = await auth.init();
    if (!isAuthorized) {
      console.log(colors.red("You are not authorized to login."));
      return;
    } else {
      console.log(
        colors.green(
          "You are now logged in, you can now use the CLI commands such as 'pull', 'push', 'sync', 'genenv', etc."
        )
      );
      process.exit(0);
    }
  },
});

yargs.command({
  command: "logout",
  describe: "Log out of Agility.",
  builder: {
    // System args (commonly repeated across commands)
    ...systemArgs,
  },
  handler: async function (argv) {
    resetState(); // Clear any previous command state

    // Normalize argv to handle rich text editor character conversions
    argv = normalizeArgv(argv);

    // Prime state from .env file before applying command line args
    const envPriming = primeFromEnv();
    if (envPriming.hasEnvFile && envPriming.primedValues.length > 0) {
      console.log(colors.cyan(`📄 Found .env file, primed: ${envPriming.primedValues.join(", ")}`));
    }

    setState(argv);
    auth = new Auth();
    await auth.logout();
  },
});

yargs.command({
  command: "pull",
  describe: "Pull your Agility instance locally.",
  builder: {
    // System args (commonly repeated across commands)
    ...systemArgs,
  },
  handler: async function (argv) {
    resetState(); // Clear any previous command state

    // Normalize argv to handle rich text editor character conversions
    argv = normalizeArgv(argv);

    // Prime state from .env file before applying command line args
    const envPriming = primeFromEnv();
    if (envPriming.hasEnvFile && envPriming.primedValues.length > 0) {
      console.log(colors.cyan(`📄 Found .env file, primed: ${envPriming.primedValues.join(", ")}`));
    }

    setState(argv);
    state.isPull = true;

    auth = new Auth();
    // PROD-3590: a pull that can't authenticate or can't run as asked exits non-zero (4 and 2, as
    // sync does), instead of returning and exiting 0 with nothing pulled.
    const isAuthorized = await auth.init().catch((error: any) => {
      console.log(colors.red(`\n❌ ${error?.message || error}`));
      return false;
    });
    if (!isAuthorized) {
      process.exit(EXIT_CODES[auth.failure]);
    }

    // Validate pull command requirements
    const isValidCommand = await auth.validateCommand("pull");
    if (!isValidCommand) {
      process.exit(EXIT_CODES[auth.failure]);
    }

    const pull = new Pull();
    await pull.pullInstances();
  },
});

// New 2-Pass Sync Command using the enhanced dependency system
yargs.command({
  command: "push",
  aliases: ["sync"],
  describe: "Push your instance using the new 2-pass dependency system.",
  builder: {
    // targetGuid is required, but not via yargs demandOption (PROD-3590): a missing one then goes
    // through validateCommand("push"), which exits 2 with a summary and run-end like any other
    // can't-start case, and AGILITY_TARGET_GUID from .env applies.
    targetGuid: {
      describe: "Provide the target instance GUID to push your instance to.",
      type: "string",
    },

    // System args (commonly repeated across commands)
    ...systemArgs,
  },
  handler: async function (argv) {
    const invokedAs = Array.isArray(argv._) && argv._.length > 0 ? String(argv._[0]) : "";
    await runPushCommand(argv, invokedAs === "sync" ? "sync" : "push");
  },
});

// Reverse Sync (PROD-2526): push the ORIGINAL target back to the ORIGINAL source, reusing the
// forward sync's mapping files. --sourceGuid/--targetGuid are the same pair you used for `sync`.
yargs.command({
  command: "reverse-sync",
  describe:
    "Sync the target instance back to the source instance, reusing (and updating) the mapping files from the original sync. Pass the same --sourceGuid/--targetGuid as the forward sync.",
  builder: {
    // System args first so the per-command overrides below win (a later spread would clobber them).
    // Both guids are required, but NOT via yargs demandOption: they may come from .env
    // (AGILITY_GUID / AGILITY_TARGET_GUID via primeFromEnv), and enableReverseSync() gives a
    // clear error if either is still missing after that.
    ...systemArgs,

    sourceGuid: {
      ...systemArgs.sourceGuid,
      describe:
        "The ORIGINAL source instance GUID from the forward sync (this run writes INTO it). Required; falls back to AGILITY_GUID from .env.",
    },
    targetGuid: {
      ...systemArgs.targetGuid,
      describe:
        "The ORIGINAL target instance GUID from the forward sync (this run reads FROM it). Required; falls back to AGILITY_TARGET_GUID from .env.",
    },
  },
  handler: async function (argv) {
    await runPushCommand(argv, "reverse-sync");
  },
});

// Verify (PROD-2552): full pull of both instances, then an independent comparison of the target
// against the source. Exit 0 = match, 1 = differences found, 2 = could not verify.
yargs.command({
  command: "verify",
  describe:
    "Compare a synced target instance against its source (fresh full pull of both) and report every difference. Exit code 0 = match, 1 = differences found, 2 = could not verify. Never writes to either instance or to the mapping files. After a reverse-sync, add --reverse with the same GUIDs.",
  builder: {
    ...verifyArgs,
  },
  handler: async function (argv) {
    const exitCode = await runVerifyCommand(argv);
    process.exit(exitCode);
  },
});

/**
 * Shared handler for push / sync / reverse-sync.
 *
 * Order matters for reverse-sync: enableReverseSync() must run after setState() (so it sees the
 * original pair) and before auth.init()/validateCommand() (which pin the Management API base URL
 * and API keys to state.targetGuid — i.e. the instance being written to).
 */
async function runPushCommand(argv: any, mode: "push" | "sync" | "reverse-sync"): Promise<void> {
  resetState(); // Clear any previous command state

  // Normalize argv to handle rich text editor character conversions
  argv = normalizeArgv(argv);

  // Prime state from .env file before applying command line args
  const envPriming = primeFromEnv();
  if (envPriming.hasEnvFile && envPriming.primedValues.length > 0) {
    console.log(colors.cyan(`📄 Found .env file, primed: ${envPriming.primedValues.join(", ")}`));
  }

  setState(argv);

  const runStartedAt = new Date();

  // PROD-3590: progress events for a hosted runner or UI. The file is started before anything can
  // fail, so a reader always gets run-start and, unless the process is killed, run-end.
  initEvents(state.events);
  // run-start names the direction the run really writes in, so for reverse-sync it's emitted after
  // enableReverseSync() swaps the pair (below). An abort before that still gets a run-end.
  const startEvent = () =>
    emitRunStart({
      command: mode,
      source: state.sourceGuid,
      target: state.targetGuid,
      cliVersion: resolveCliVersion(),
      options: {
        preflight: state.preflight === true,
        overwrite: state.overwrite === true,
        syncDeletes: state.syncDeletes === true,
        elements: state.elements,
        locales: state.locale,
      },
    });

  // An abort with zero work done: write the summary and the last event, then exit with its own code
  // (2 = the request can't run as given, 4 = authentication). PROD-2310: never exit 0 here.
  const abort = (exitCode: number, reason: string): never => {
    emitAbortSummary(state, reason, runStartedAt, exitCode);
    emitRunEnd({ success: false, exitCode, operationErrors: [reason], elapsedMs: Date.now() - runStartedAt.getTime() });
    process.exit(exitCode);
  };

  // mark whether this invocation is a sync, a reverse sync, or a push
  if (mode === "reverse-sync") {
    try {
      enableReverseSync();
    } catch (error: any) {
      console.log(colors.red(`\n❌ ${error.message}`));
      abort(EXIT_CODES.usage, error.message);
    }
  } else if (mode === "sync") {
    state.isSync = true;
  } else {
    state.isPush = true;
  }
  startEvent();

  auth = new Auth();
  let isAuthorized = false;
  try {
    isAuthorized = await auth.init();
  } catch (error: any) {
    // The browser sign-in times out by throwing; that's an auth failure too, not a crash.
    console.log(colors.red(`\n❌ ${error?.message || error}`));
  }
  if (!isAuthorized) {
    if (auth.failure === "usage") {
      abort(
        EXIT_CODES.usage,
        "The sync can't run as asked — see the message above (for example, a requested locale the target doesn't have)."
      );
    }
    if (auth.failure === "error") {
      abort(
        EXIT_CODES.error,
        "Could not read the instances' API keys or locales — see the message above. It may be temporary."
      );
    }
    abort(
      EXIT_CODES.auth,
      "Authentication failed — not logged in, the token was refused, or no access to one of the instances."
    );
  }

  // Validate sync command requirements
  const isValidCommand = await auth.validateCommand("push");
  if (!isValidCommand) {
    // A failed precondition (e.g. a missing GUID), lost access, or an API error: auth.failure says which.
    abort(EXIT_CODES[auth.failure], "Command validation failed — see the message above.");
  }

  const push = new Push();
  try {
    // PROD-2310: honor the sync result. The handler previously ignored the returned
    // { success }, so a sync with failed items or failed auto-publish still exited 0.
    const result = await push.pushInstances();
    if (!result.success) {
      // PROD-3590: keep a code pushInstances already set and reported (3 for preflight conflicts),
      // so the process exit matches the summary and the run-end event.
      process.exit(typeof process.exitCode === "number" && process.exitCode !== 0 ? process.exitCode : 1);
    }
  } catch (error: any) {
    // PROD-2310: a hard-stop abort (e.g. model-validation failure) throws out of
    // pushInstances. The error is already logged inside pushInstances; exit non-zero
    // here rather than relying on unhandled-rejection behavior for the exit code.
    // PROD-3590: a throw before pushInstances reached its own reporting (a failed pull, a missing
    // GUID) has written no summary or run-end yet, so write them here.
    if (!runEnded()) abort(EXIT_CODES.error, error?.message || String(error));
    process.exit(1);
  }
}

// Management API command - every SDK call as `agility manage <resource> <action>`
registerManageCommand(yargs);

// Workflow operation command - performs workflow operations on content/pages from existing mappings
yargs.command({
  command: "workflows",
  aliases: ["workflow"],
  describe:
    "Perform workflow operations (publish, unpublish, approve, decline, requestApproval) on content and pages from existing mappings.",
  builder: {
    sourceGuid: {
      describe: "Source instance GUID (from the original sync).",
      demandOption: true,
      type: "string",
    },
    targetGuid: {
      describe: "Target instance GUID to perform workflow operation on.",
      demandOption: true,
      type: "string",
    },
    list: {
      describe: "List available mapping pairs instead of running operation.",
      type: "boolean",
      default: false,
    },
    // Workflow operation type for batch workflow operations
    operationType: {
      describe:
        "Workflow operation to perform: publish, unpublish, approve, decline, or requestApproval. Used with workflowOperation command.",
      type: "string" as const,
      alias: ["operation-type", "operationType", "OperationType", "OPERATION_TYPE", "op", "type"],
      choices: ["publish", "unpublish", "approve", "decline", "requestApproval"],
      // default: "publish",
      coerce: (value: string) => {
        if (!value) return "publish";
        const lower = String(value).toLowerCase();
        // Normalize various input formats
        switch (lower) {
          case "publish":
          case "pub":
            return "publish";
          case "unpublish":
          case "unpub":
            return "unpublish";
          case "approve":
          case "app":
            return "approve";
          case "decline":
          case "dec":
            return "decline";
          case "requestapproval":
          case "request-approval":
          case "request_approval":
          case "req":
            return "requestApproval";
          default:
            return "publish";
        }
      },
    },
    // System args (commonly repeated across commands)
    ...systemArgs,
    // Explicit content/page ID overrides — only meaningful for workflow operations (PROD-2230)
    ...workflowArgs,
  },
  handler: async function (argv) {
    resetState(); // Clear any previous command state

    // Normalize argv to handle rich text editor character conversions
    argv = normalizeArgv(argv);

    // Prime state from .env file before applying command line args
    const envPriming = primeFromEnv();
    if (envPriming.hasEnvFile && envPriming.primedValues.length > 0) {
      console.log(colors.cyan(`📄 Found .env file, primed: ${envPriming.primedValues.join(", ")}`));
    }

    setState(argv);

    // If --list flag, just list available mappings
    if (argv.list) {
      const workflowOp = new WorkflowOperation();
      workflowOp.listMappings();
      return;
    }

    auth = new Auth();
    const isAuthorized = await auth.init();
    if (!isAuthorized) {
      return;
    }

    // Validate command requirements
    const isValidCommand = await auth.validateCommand("push");
    if (!isValidCommand) {
      return;
    }

    const workflowOp = new WorkflowOperation();
    const result = await workflowOp.executeFromMappings();

    if (!result.success) {
      process.exit(1);
    }
  },
});

// Normalize process.argv to handle rich text editor character conversions
// (e.g., em dashes, curly quotes from Word/Notepad)
normalizeProcessArgs();

yargs.parse();
