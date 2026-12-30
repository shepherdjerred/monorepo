import { STYLE_CARD_REL_PATH_PATTERN } from "@shepherdjerred/glitter-context/schema";

const GLITTER_GENERATION_STATE_PATH = "generation-state.json";
const GLITTER_RELATIONSHIPS_PATH = "relationships.json";

export function isAllowedGlitterContextRefreshPath(relPath: string): boolean {
  return (
    relPath === GLITTER_GENERATION_STATE_PATH ||
    relPath === GLITTER_RELATIONSHIPS_PATH ||
    STYLE_CARD_REL_PATH_PATTERN.test(relPath)
  );
}
