import { fileURLToPath } from "node:url";
import {
  loadGlitterContextFromDir,
  loadGlitterGraphFromDir,
  type GlitterContextBundle,
  type GlitterGraphBundle,
} from "./index.ts";

export const SYNTHETIC_FIXTURES_DIR = fileURLToPath(
  new URL("../test/fixtures", import.meta.url),
);

export async function loadSyntheticGlitterContext(): Promise<GlitterContextBundle> {
  return await loadGlitterContextFromDir(SYNTHETIC_FIXTURES_DIR);
}

export async function loadSyntheticGlitterGraph(): Promise<GlitterGraphBundle> {
  return await loadGlitterGraphFromDir(SYNTHETIC_FIXTURES_DIR);
}
