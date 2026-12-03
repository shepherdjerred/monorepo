import type { Lane } from "#src/model/riot/lane.ts";
import type { MetaBracket, MetaRole } from "#src/meta/meta-serving.ts";

/**
 * The words the public champion pages and the app use for the meta API's
 * queue, bracket and role values, so a figure reads the same everywhere.
 */

const QUEUE_LABELS: Record<string, string> = {
  ranked_solo: "Ranked Solo/Duo",
  ranked_flex: "Ranked Flex",
  normal_draft: "Normal Draft",
};

const BRACKET_LABELS: Record<MetaBracket, string> = {
  all: "all ranks",
  low: "Iron to Silver",
  mid: "Gold to Platinum",
  high: "Emerald to Diamond",
  master_plus: "Master and above",
};

/** A queue the meta API does not name is a broken contract. */
export function metaQueueLabel(queue: string): string {
  const label = QUEUE_LABELS[queue];
  if (label === undefined) {
    throw new Error(`Unknown meta queue label ${queue}`);
  }
  return label;
}

export function metaBracketLabel(bracket: MetaBracket): string {
  return BRACKET_LABELS[bracket];
}

/** The meta API's role for each lane Scout names. */
export const META_ROLE_BY_LANE: Record<Lane, MetaRole> = {
  top: "TOP",
  jungle: "JUNGLE",
  middle: "MIDDLE",
  adc: "BOTTOM",
  support: "UTILITY",
};
