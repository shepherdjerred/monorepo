#!/usr/bin/env bun
import { z } from "zod";
import {
  ReconcileMainCatalogResultSchema,
  type ReconcileMainCatalogResult,
} from "@shepherdjerred/delivery/model-contract";
import { createRetryingDeliveryFetch } from "../lib/delivery/retry-fetch.ts";
import { requireEnv } from "../lib/run.ts";

const CommitShaSchema = z.string().regex(/^[a-f0-9]{40}$/u);

export function parseMainPipelineCoordinates(
  env: Readonly<Record<string, string | undefined>>,
): { pipelineNumber: number; commitSha: string } {
  const rawNumber = env["CI_PIPELINE_NUMBER"]?.trim() ?? "";
  if (!/^[1-9]\d*$/u.test(rawNumber))
    throw new Error(
      `CI_PIPELINE_NUMBER must be a positive safe integer, got ${JSON.stringify(rawNumber)}`,
    );
  const pipelineNumber = Number(rawNumber);
  if (!Number.isSafeInteger(pipelineNumber))
    throw new TypeError(
      `CI_PIPELINE_NUMBER must be a positive safe integer, got ${rawNumber}`,
    );
  const rawSha = env["CI_COMMIT_SHA"]?.trim() ?? "";
  const commitSha = CommitShaSchema.parse(rawSha);
  return { pipelineNumber, commitSha };
}

type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export async function reconcileMainCatalog(options: {
  deliveryUrl: string;
  token: string;
  pipelineNumber: number;
  commitSha: string;
  fetch?: FetchLike;
}): Promise<ReconcileMainCatalogResult> {
  const transport = options.fetch ?? createRetryingDeliveryFetch();
  const endpoint = `${options.deliveryUrl.replace(/\/+$/u, "")}/api/v1/catalog/reconcile-main`;
  const response = await transport(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${options.token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      pipelineNumber: options.pipelineNumber,
      commitSha: options.commitSha,
    }),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(
      `Delivery catalog reconcile-main failed (${String(response.status)}): ${body.slice(0, 500)}`,
    );
  }
  return ReconcileMainCatalogResultSchema.parse(await response.json());
}

if (import.meta.main) {
  const deliveryUrl = requireEnv("DELIVERY_URL");
  const token = requireEnv("DELIVERY_API_TOKEN");
  const { pipelineNumber, commitSha } = parseMainPipelineCoordinates(Bun.env);
  const result = await reconcileMainCatalog({
    deliveryUrl,
    token,
    pipelineNumber,
    commitSha,
  });
  if (result.status === "skipped-stale") {
    console.log(
      `Delivery catalog reconcile skipped (stale pipeline ${String(result.pipelineNumber)} < ${String(result.lastReconciledPipelineNumber)} at ${result.lastReconciledCommitSha})`,
    );
  } else {
    console.log(
      `Delivery catalog reconciled at pipeline ${String(result.pipelineNumber)} (${result.commitSha.slice(0, 10)}) -> ${result.catalogRevision}: +${String(result.created.services)} services, +${String(result.created.environments)} envs, +${String(result.created.recipes)} recipes, +${String(result.created.configurations)} configs, ${String(result.unchanged)} unchanged, ${String(result.refused.length)} refused`,
    );
    // Per-entity refusals (S3/C4/D8, e.g. a component-list or lifecycle change
    // deferred while an unrelated service has an owned deployment) intentionally
    // commit the rest of the catalog and warn rather than failing the main
    // pipeline for unrelated services; Delivery keeps the refused service's
    // prior lineage/contract until the next reconcile after ownership clears.
    for (const refused of result.refused) {
      console.warn(`  refused ${refused.id}: ${refused.reason}`);
    }
  }
}
