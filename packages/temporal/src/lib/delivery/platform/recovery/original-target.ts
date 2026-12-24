import path from "node:path";
import { z } from "zod";
import {
  RecordTofuPlanSchema,
  type TofuPlanReceipt,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  privateProviderJson,
  type DeliveryTofuContext,
} from "homelab/scripts/tofu/delivery-stack.ts";
import { deliveryRequest } from "#lib/delivery/client.ts";
import { decryptDeliveryPlan } from "#lib/delivery/platform/plan-crypto.ts";
import { frozenTofuBinary } from "./frozen-tofu.ts";
import { proveOriginalDiscordTarget } from "./tofu-original.ts";

/** The approved plan of a started apply, and the deployment that saved it. */
export type OriginalPlan = { deploymentId: string; plan: TofuPlanReceipt };

/** Settles nothing itself: proves the provider still matches the approved plan's pre-apply state. */
export async function inspectOriginalTarget(
  tofu: DeliveryTofuContext,
  frozenTofu: typeof frozenTofuBinary | undefined,
  original: OriginalPlan,
  observed: {
    before: Awaited<ReturnType<DeliveryTofuContext["state"]>>;
    plan: unknown;
  },
) {
  const { before } = observed;
  const saved = await deliveryRequest(
    `platform/plans/${encodeURIComponent(original.deploymentId)}`,
    RecordTofuPlanSchema,
  );
  if (canonicalJson(saved.receipt) !== canonicalJson(original.plan))
    throw new Error(
      "Original approved plan receipt differs from the frozen apply",
    );
  const originalPath = path.join(tofu.workspace, "original.tfplan");
  await Bun.write(
    originalPath,
    decryptDeliveryPlan(
      saved,
      z.string().parse(Bun.env["DELIVERY_PLAN_ENCRYPTION_PASSPHRASE"]),
    ),
    { mode: 0o600 },
  );
  const shown = await tofu.command(
    ["show", "-json", originalPath],
    [0],
    await (frozenTofu ?? frozenTofuBinary)(
      original.plan.sourceRevision,
      tofu.workspace,
    ),
  );
  const { baseline, forgotten } = await proveOriginalDiscordTarget(
    privateProviderJson(shown.stdout),
    observed.plan,
  );
  if (canonicalJson(await tofu.state()) !== canonicalJson(before))
    throw new Error("Remote state changed during original-baseline inspection");
  return {
    state: "original",
    observedAt: new Date().toISOString(),
    proofSummary: `Original target from authenticated saved plan ${original.plan.planDigest}; same lineage ${before.lineage}, original serial ${String(original.plan.state.serial)}, stable current serial ${String(before.serial)}; complete managed before and independent application values match baseline ${baseline};${forgotten.length === 0 ? "" : ` ${forgotten.join(", ")} planned only a state forget, which has no provider effect;`} state history and acceptance unchanged by this settlement`,
  };
}
