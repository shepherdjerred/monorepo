import { readFile } from "node:fs/promises";
import { FlagsProvider } from "@shepherdjerred/feature-flags/providers/flags.ts";
import { DeliveryError } from "#domain/error.ts";

/** A fresh main/prod answer is required; absence is never interpreted as v1. */
export async function imageRefreshRegistryMode(
  flagsUrl: string,
  factory: (
    url: string,
  ) => Pick<
    FlagsProvider,
    "initialize" | "resolveBooleanEvaluation" | "onClose"
  > = (url) =>
    new FlagsProvider({
      url,
      deployment: "woodpecker/prod",
      pollIntervalSeconds: 0,
    }),
) {
  const provider = factory(flagsUrl);
  try {
    await provider.initialize();
    const result = await provider.resolveBooleanEvaluation(
      "woodpecker-delivery-catalog-v2-enabled",
      false,
      { targetingKey: "main", stage: "prod" },
    );
    if (result.errorCode !== undefined || typeof result.value !== "boolean")
      throw new Error("Flag unavailable");
    return result.value ? ("v2" as const) : ("v1" as const);
  } catch {
    throw new DeliveryError(
      "PAUSED",
      "Publication catalog flag is unavailable",
    );
  } finally {
    await provider.onClose();
  }
}

/** This file is GitOps-controlled and must match the admission policy's exact pinned runner. */
export async function approvedImageRefreshRunner(path: string) {
  let image: string;
  try {
    const contents = await readFile(path, "utf8");
    image = contents.trim();
  } catch {
    return;
  }
  if (!/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u.test(image))
    throw new DeliveryError(
      "INVALID",
      "Image refresh runner trust file is invalid",
    );
  return image;
}
