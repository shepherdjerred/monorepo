import { homedir } from "node:os";
import path from "node:path";
import {
  extractEmailAddress,
  extractMessageIds,
} from "@shepherdjerred/antispam/engine/header-utils.ts";
import { classifyAndRouteEmail } from "@shepherdjerred/antispam/engine/pipeline.ts";
import { evaluateStage0Safety } from "@shepherdjerred/antispam/engine/stage0-safety.ts";
import {
  computeSprayFingerprint,
  evaluateStage1Signals,
} from "@shepherdjerred/antispam/engine/stage1-signals.ts";
import {
  createRuntimeModelClassifier,
  DEFAULT_TIER1_MODEL,
  DEFAULT_TIER2_MODEL,
  shouldStartDirectAtTier2,
} from "@shepherdjerred/antispam/engine/stage2-classifier.ts";
import type {
  MailboxActionPort,
  ModelClassifyFn,
  PipelineContext,
  PipelineRuntimeFlags,
} from "@shepherdjerred/antispam/engine/types.ts";
import {
  createLlmRuntime,
  providerCredentialsFromEnv,
} from "@shepherdjerred/llm-runtime";
import {
  parseRawEmlToIncomingEmail,
  type EvalGroundTruth,
  type EvalResultItem,
} from "./eml-loader.ts";
import {
  buildSentIndex,
  discoverMailmateFiles,
  getOrCreateSet,
  type DiscoveredEml,
  type SentIndex,
} from "./mailmate-discovery.ts";
import {
  formatMailmateReport,
  hasPublicAlias,
  selectBalancedSamples,
  takeEvenlySpaced,
  type LoadedSample,
  type SanitizedSummaryRow,
} from "./mailmate-report.ts";

const DEFAULT_LIMIT = 40;

type CliOptions = {
  readonly dryRun: boolean;
  readonly limit: number;
  readonly mailmateDir: string;
  readonly tier1Model: string;
  readonly tier2Model: string;
};

const READ_ONLY_ACTION_PORT: MailboxActionPort = {
  moveMessage: () =>
    Promise.reject(new Error("mailmate-eval is strictly read-only")),
};

function parseCliArgs(argv: readonly string[]): CliOptions {
  const values = new Map<string, string>();
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg?.startsWith("--") === true && argv[i + 1] !== undefined) {
      values.set(arg, argv[i + 1] ?? "");
      i += 1;
    }
  }
  const parsedLimit = Number.parseInt(values.get("--limit") ?? "", 10);
  return {
    dryRun,
    limit:
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? parsedLimit
        : DEFAULT_LIMIT,
    mailmateDir:
      values.get("--mailmate-dir") ??
      path.join(
        homedir(),
        "Library",
        "Application Support",
        "MailMate",
        "Messages",
        "IMAP",
      ),
    tier1Model: values.get("--tier1") ?? DEFAULT_TIER1_MODEL,
    tier2Model: values.get("--tier2") ?? DEFAULT_TIER2_MODEL,
  };
}

async function loadCandidateSamples(
  files: readonly DiscoveredEml[],
  groundTruth: EvalGroundTruth,
  maxToRead: number,
): Promise<LoadedSample[]> {
  const loaded: LoadedSample[] = [];
  let seq = 1n;
  for (const discovered of takeEvenlySpaced(files, maxToRead)) {
    try {
      const rawBytes = await Bun.file(discovered.absolutePath).bytes();
      const email = parseRawEmlToIncomingEmail(rawBytes, {
        id: `${discovered.sanitizedAccount}:${String(seq)}`,
        accountId: discovered.sanitizedAccount,
        folderPath: discovered.folderDisplay,
        eventSeq: seq,
      });
      seq += 1n;
      loaded.push({
        discovered,
        email,
        groundTruth,
        isPublicAlias: hasPublicAlias(email),
      });
    } catch {
      continue;
    }
  }
  return loaded;
}

function buildSprayIndex(
  samples: readonly LoadedSample[],
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const sample of samples) {
    const deliveredTo =
      extractEmailAddress(sample.email.deliveredTo) ??
      extractEmailAddress(sample.email.toAddresses[0]);
    if (deliveredTo !== null) {
      const fp = computeSprayFingerprint(
        sample.email.subject,
        sample.email.fromAddress,
      );
      getOrCreateSet(index, fp).add(deliveredTo);
    }
  }
  return index;
}

function tryCreateStage2Classifier(dryRun: boolean): ModelClassifyFn | null {
  if (dryRun) {
    return null;
  }
  try {
    const credentials = providerCredentialsFromEnv(Bun.env, {
      caller: "antispam-mailmate-eval",
    });
    const hasCreds =
      credentials.gateway !== undefined ||
      credentials.openai !== undefined ||
      credentials.anthropic !== undefined ||
      credentials.google !== undefined;
    if (!hasCreds) {
      return null;
    }
    return createRuntimeModelClassifier(
      createLlmRuntime({
        credentials,
        service: "antispam-eval",
        appName: "antispam-mailmate-eval",
      }),
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(
      `Stage 2 disabled (LLM credentials unavailable): ${message}\n`,
    );
    return null;
  }
}

function makePipelineContext(
  sample: LoadedSample,
  sentIndex: SentIndex,
  sprayIndex: ReadonlyMap<string, ReadonlySet<string>>,
  classifyWithModel: ModelClassifyFn | null,
): PipelineContext {
  return {
    accountPolicy: {
      accountId: sample.discovered.sanitizedAccount,
      emailAddress: "eval@sjer.red",
      provider: "imap",
      mode: "shadow",
      targetFolder: "Suspected Spam",
      recruitingPolicy: "keep_inbox",
      referralPolicy: "keep_inbox",
      filterMarketing: false,
    },
    rules: [],
    isRescued: () => false,
    isSentRecipient: (accountId, fromAddress) => {
      const normalized = extractEmailAddress(fromAddress);
      return (
        normalized !== null &&
        (sentIndex.recipientsByAccount.get(accountId)?.has(normalized) ?? false)
      );
    },
    isRepliedThread: (accountId, inReplyTo, referencesHeader) => {
      const sentIds = sentIndex.messageIdsByAccount.get(accountId);
      if (sentIds === undefined || sentIds.size === 0) {
        return false;
      }
      return [
        ...extractMessageIds(inReplyTo),
        ...extractMessageIds(referencesHeader),
      ].some((id) => sentIds.has(id));
    },
    getSprayHits: (fingerprint) => [...(sprayIndex.get(fingerprint) ?? [])],
    getRecentFeedback: () => [],
    ...(classifyWithModel === null ? {} : { classifyWithModel }),
  };
}

async function evaluateSample(
  sample: LoadedSample,
  flags: PipelineRuntimeFlags,
  ctx: PipelineContext,
  hasStage2: boolean,
): Promise<{
  readonly row: SanitizedSummaryRow;
  readonly metricItem: EvalResultItem;
}> {
  const date = sample.email.receivedAt.slice(0, 10);
  if (hasStage2) {
    const verdict = await classifyAndRouteEmail(
      sample.email,
      flags,
      ctx,
      READ_ONLY_ACTION_PORT,
    );
    return {
      row: {
        date,
        account: sample.discovered.sanitizedAccount,
        folder: sample.discovered.folderDisplay,
        aliasClass: verdict.aliasClass,
        stage: verdict.stage,
        verdict: verdict.verdict,
        confidence: verdict.confidence,
        obfuscationFlags: verdict.obfuscationFlags,
        crossAliasSpray: verdict.crossAliasSpray,
      },
      metricItem: {
        groundTruth: sample.groundTruth,
        predictedSpam:
          verdict.actionStatus === "shadow_would_move" ||
          verdict.actionStatus === "moved",
      },
    };
  }
  const stage1 = await evaluateStage1Signals(sample.email, ctx);
  const stage0 = await evaluateStage0Safety(sample.email, ctx);
  const dryRunStage = shouldStartDirectAtTier2(stage1)
    ? "stage1_dry_run(tier2)"
    : "stage1_dry_run(tier1)";
  return {
    row: {
      date,
      account: sample.discovered.sanitizedAccount,
      folder: sample.discovered.folderDisplay,
      aliasClass: stage1.aliasClass,
      stage: stage0.bypassed ? "stage0_bypass" : dryRunStage,
      verdict: stage0.bypassed ? "ham" : "uncertain",
      confidence: stage0.bypassed ? 1 : 0,
      obfuscationFlags: stage1.obfuscation.flags,
      crossAliasSpray: stage1.crossAliasSpray,
    },
    metricItem: { groundTruth: sample.groundTruth, predictedSpam: false },
  };
}

export async function runMailmateEval(argv: readonly string[]): Promise<void> {
  const options = parseCliArgs(argv);
  const discovered = await discoverMailmateFiles(options.mailmateDir);
  const sentFiles = discovered.filter((f) => f.category === "sent");
  const spamFiles = discovered.filter((f) => f.category === "spam");
  const hamFiles = discovered.filter((f) => f.category === "ham");
  const sentIndex = await buildSentIndex(sentFiles);
  const maxPerBucket = Math.max(options.limit * 4, 200);
  const selectedSamples = selectBalancedSamples(
    await loadCandidateSamples(spamFiles, "spam", maxPerBucket),
    await loadCandidateSamples(hamFiles, "ham", maxPerBucket),
    options.limit,
  );
  const sprayIndex = buildSprayIndex(selectedSamples);
  const classifyWithModel = tryCreateStage2Classifier(options.dryRun);
  const hasStage2 = classifyWithModel !== null;
  const flags: PipelineRuntimeFlags = {
    mode: "shadow",
    tier1Model: options.tier1Model,
    tier2Model: options.tier2Model,
    confidenceThreshold: 0.85,
  };
  const summaryRows: SanitizedSummaryRow[] = [];
  const metricItems: EvalResultItem[] = [];
  for (const sample of selectedSamples) {
    const ctx = makePipelineContext(
      sample,
      sentIndex,
      sprayIndex,
      classifyWithModel,
    );
    const { row, metricItem } = await evaluateSample(
      sample,
      flags,
      ctx,
      hasStage2,
    );
    summaryRows.push(row);
    metricItems.push(metricItem);
  }
  process.stdout.write(
    formatMailmateReport({
      hasStage2,
      sentCount: sentFiles.length,
      spamCount: spamFiles.length,
      hamCount: hamFiles.length,
      evaluatedCount: selectedSamples.length,
      metricItems,
      summaryRows,
    }),
  );
}

if (import.meta.main) {
  await runMailmateEval(process.argv.slice(2));
}
