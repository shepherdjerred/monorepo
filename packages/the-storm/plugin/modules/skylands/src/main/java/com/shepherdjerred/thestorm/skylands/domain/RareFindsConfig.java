package com.shepherdjerred.thestorm.skylands.domain;

import java.util.Set;

/**
 * {@code plugins/TheStorm/rare-finds.yml}: how rare Storm Shards and spell books are outside an
 * open Skylands.
 *
 * @param elsewhere the share of the usual chance left there
 * @param kept entity types that keep their usual chance
 */
public record RareFindsConfig(double elsewhere, Set<String> kept) {
  public RareFindsConfig {
    kept = Set.copyOf(kept);
  }
}
