import { parseArgs } from "node:util";
import { z } from "zod/v4";
import { handlePromotionAbsence } from "./promotion-absence.ts";
import { handlePromotionAiAllocationCommand } from "./promotion-ai-allocation.ts";
import {
  PROMOTION_NEWS_USAGE,
  promotionNewsRequest,
  requestPromotionNews,
} from "./promotion-news.ts";

const USAGE = `toolkit promotion <status|preview|run|pause|resume|reconcile> [target] [--json] [--dry-run]

status, pause and resume accept an omitted target for all known destinations.
resume TARGET --not-before UTC_ISO resumes one paused standalone Reddit target
with a future publication deadline and preserves any longer cooldown.
preview, run and reconcile require one exact target ID.
All commands address the production Temporal namespace. Manual runs retain
the same posting limits and buffered cooldown as scheduled runs.
reconcile inspects an uncertain prior attempt and never submits a new post.
resolve-absence TARGET --evidence-file FILE --evidence-sha256 SHA --resolution-id UUID
  plans a reviewed absence resolution from native bump or Reddit composer evidence;
  --apply also requires
  --expected-state-etag ETAG. Resolution records no-action and pauses the target.
resolve-bump-receipt TARGET --evidence-file FILE --evidence-sha256 SHA --resolution-id UUID
  verifies a reviewed MinecraftServer.Buzz or BuiltByBit bump and pauses the target.
  --apply also requires --expected-state-etag ETAG.
allocate-ai --file FILE plans conservative budget allocation for one closed
  execution with unknown exact AI usage. --apply uses the native reviewed plan.
news list|show|revise|approve|reject|resume-scan reviews exact weekly news drafts.
--dry-run prints the non-secret native invocation without starting a Workflow.`;

function validateResumeDeadline(
  subcommand: string,
  target: string | undefined,
  notBefore: string | undefined,
) {
  if (notBefore === undefined) return;
  if (subcommand !== "resume" || target?.startsWith("reddit-") !== true)
    throw new Error(
      "--not-before requires resume and one standalone Reddit target",
    );
  if (!z.iso.datetime().safeParse(notBefore).success)
    throw new Error("--not-before must be an ISO UTC timestamp");
}

export function promotionInvocation(
  subcommand: string,
  target: string | undefined,
  json: boolean,
  notBefore?: string,
): string[] {
  const agentOperation =
    subcommand === "run" ||
    subcommand === "preview" ||
    subcommand === "reconcile";
  if (!agentOperation && !["status", "pause", "resume"].includes(subcommand))
    throw new Error(`Unknown promotion command: ${subcommand}`);
  if (target !== undefined && !/^[a-z0-9-]+$/.test(target))
    throw new Error("Expected an exact promotion target ID");
  if (agentOperation && target === undefined)
    throw new Error(`${subcommand} requires a target`);
  validateResumeDeadline(subcommand, target, notBefore);
  const workflowId = agentOperation
    ? `storm-promotion/${target ?? ""}`
    : `storm-promotion/control/${crypto.randomUUID()}`;
  const input = agentOperation
    ? { targetId: target, mode: subcommand }
    : {
        operation: subcommand,
        ...(target === undefined ? {} : { targetId: target }),
        ...(notBefore === undefined ? {} : { notBefore }),
      };
  return [
    "temporal",
    "--namespace",
    "prod",
    "workflow",
    "execute",
    "--workflow-id",
    workflowId,
    "--type",
    agentOperation ? "runStormPromotion" : "manageStormPromotion",
    "--task-queue",
    "monorepo-workflows",
    "--id-conflict-policy",
    "Fail",
    "--execution-timeout",
    agentOperation ? "6h" : "5m",
    "--input",
    JSON.stringify(input),
    ...(json ? ["--output", "json"] : []),
  ];
}

type PromotionCommandRuntime = {
  write: (text: string) => void;
  run: (args: string[]) => Promise<number>;
};

const commandRuntime: PromotionCommandRuntime = {
  write: (text) => {
    console.log(text);
  },
  run: async (args) => {
    const child = Bun.spawn(args, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    });
    return await child.exited;
  },
};

export async function handlePromotionCommand(
  subcommand: string | undefined,
  args: string[],
  runtime: PromotionCommandRuntime = commandRuntime,
): Promise<void> {
  if (subcommand === "news") {
    if (args.length === 0 || args[0] === "--help" || args[0] === "-h") {
      runtime.write(PROMOTION_NEWS_USAGE);
      return;
    }
    const request = await promotionNewsRequest(args);
    if (request.dryRun) {
      runtime.write(
        JSON.stringify({ url: request.url, input: request.input }, null, 2),
      );
      return;
    }
    runtime.write(await requestPromotionNews(request));
    return;
  }
  if (
    subcommand === "resolve-absence" ||
    subcommand === "resolve-bump-receipt"
  ) {
    await handlePromotionAbsence(args, undefined, subcommand);
    return;
  }
  if (subcommand === "allocate-ai") {
    await handlePromotionAiAllocationCommand(args);
    return;
  }
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "-h"
  ) {
    runtime.write(USAGE);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "not-before": { type: "string" },
    },
  });
  if (positionals.length > 1) throw new Error(USAGE);
  const invocation = promotionInvocation(
    subcommand,
    positionals[0],
    values.json,
    values["not-before"],
  );
  if (values["dry-run"]) {
    runtime.write(
      JSON.stringify({ command: "toolkit", arguments: invocation }, null, 2),
    );
    return;
  }
  // The established wrapper resolves Temporal credentials; no S3, browser or
  // solver credential is needed on the operator's workstation.
  const exitCode = await runtime.run(["toolkit", ...invocation]);
  if (exitCode !== 0)
    throw new Error(`Promotion command failed (${String(exitCode)})`);
}
