import nodePath from "node:path";

const SCRIPT_DIRECTORY = import.meta.dir;

export const ASSETS_DIR = nodePath.resolve(
  SCRIPT_DIRECTORY,
  "../src/data-dragon/assets",
);
export const IMG_DIR = `${ASSETS_DIR}/img`;
// oxfmt rejects paths containing parent-directory segments.
export const CHANGELOG_FILE = nodePath.resolve(
  SCRIPT_DIRECTORY,
  "../../frontend/src/data/changelog.tsx",
);
// Structured patch changeset consumed by Explore (bundled asset).
export const PATCH_NOTES_ASSET = `${ASSETS_DIR}/patch-notes.json`;
export const PATCH_NOTES_HISTORY_ASSET = `${ASSETS_DIR}/patch-notes-history.json`;
// scout-for-lol/packages/data/scripts → monorepo root (for resolving oxfmt).
export const MONOREPO_ROOT = nodePath.resolve(
  SCRIPT_DIRECTORY,
  "../../../../..",
);

export const BASE_URL = "https://ddragon.leagueoflegends.com";
export const BYTES_PER_MIB = 1024 * 1024;

export const MAX_LOADING_SCREEN_IMAGE_BYTES = 1 * BYTES_PER_MIB;
// Splash art is higher-resolution than loading art (centered CDragon ~85 KB,
// Data Dragon splash ~180 KB), so it gets a slightly larger ceiling.
export const MAX_SPLASH_IMAGE_BYTES = 2 * BYTES_PER_MIB;

export function getCommunityDragonVersion(dataDragonVersion: string): string {
  const parts = dataDragonVersion.split(".");
  return `${parts[0]}.${parts[1]}`;
}
