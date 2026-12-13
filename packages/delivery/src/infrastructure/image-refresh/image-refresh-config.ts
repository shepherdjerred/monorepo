import { readFile } from "node:fs/promises";
import { DeliveryError } from "#domain/error.ts";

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
