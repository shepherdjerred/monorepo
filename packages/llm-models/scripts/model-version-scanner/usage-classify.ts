import {
  cliAliasUpgrade,
  type Finding,
  type Replacement,
  type ScanContext,
  type Upgrade,
} from "./usage-rules.ts";

function canAutoEditGptUpgrade(
  upgrade: Upgrade,
  model: string,
  matchIndex: number,
  editableOffset: number | undefined,
): boolean {
  return (
    upgrade.canEdit &&
    matchIndex === editableOffset &&
    model.startsWith("gpt-") &&
    /^gpt-[a-z0-9.-]+$/u.test(upgrade.to)
  );
}

function classifyUpgrade(input: {
  base: { path: string; line: number; model: string; replacement?: string };
  upgrade: Upgrade;
  model: string;
  matchIndex: number;
  editableOffset: number | undefined;
}): { finding: Finding; replacement?: Replacement } {
  const { base, upgrade, model, matchIndex, editableOffset } = input;
  if (canAutoEditGptUpgrade(upgrade, model, matchIndex, editableOffset)) {
    return {
      finding: { ...base, kind: "upgrade", reason: upgrade.reason },
      replacement: { offset: matchIndex, old: model, next: upgrade.to },
    };
  }
  return {
    finding: {
      ...base,
      kind: "review-usage",
      reason: upgrade.canEdit
        ? "Verify the caller, constraints and coupled references before migrating this use."
        : upgrade.reason,
    },
  };
}

export function classifyFinding(input: {
  ctx: ScanContext;
  filePath: string;
  line: number;
  model: string;
  matchIndex: number;
  before: string;
  historicalReference: boolean;
  editableOffset: number | undefined;
}): { finding: Finding; replacement?: Replacement } | undefined {
  const { ctx, filePath, line, model, matchIndex, before } = input;
  const upgrade = Object.hasOwn(ctx.upgrades, model)
    ? ctx.upgrades[model]
    : undefined;
  const base = {
    path: filePath,
    line,
    model,
    ...(upgrade === undefined ? {} : { replacement: upgrade.to }),
  };

  if (input.historicalReference) {
    return {
      finding: {
        ...base,
        kind: "historical",
        reason:
          "Reference in docs, comments, fixtures, generated data or historical files.",
      },
    };
  }
  const pin = ctx.pins.get(`${filePath}\0${model}`);
  if (pin !== undefined && pin.expiresAt > ctx.date) {
    return {
      finding: {
        ...base,
        kind: "pinned",
        reason: `Pinned until ${pin.expiresAt}: ${pin.reason}`,
      },
    };
  }
  if (!ctx.catalog.has(model)) {
    const alias =
      upgrade === undefined
        ? cliAliasUpgrade(model, before, ctx.upgrades)
        : undefined;
    return {
      finding:
        alias === undefined
          ? {
              ...base,
              kind: "uncataloged-id",
              reason:
                "Model ID is absent from the shared catalog; verify its route and metadata.",
            }
          : {
              ...base,
              kind: "review-usage",
              replacement: alias.to,
              reason:
                "The CLI model ID encodes reasoning effort. Verify the harness-specific alias for the successor.",
            },
    };
  }
  return upgrade === undefined
    ? undefined
    : classifyUpgrade({
        base,
        upgrade,
        model,
        matchIndex,
        editableOffset: input.editableOffset,
      });
}
