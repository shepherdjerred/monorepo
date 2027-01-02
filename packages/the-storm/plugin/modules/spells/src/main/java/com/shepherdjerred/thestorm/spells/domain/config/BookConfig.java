package com.shepherdjerred.thestorm.spells.domain.config;

/**
 * Spellbooks, which teach their reader one discoverable spell for good.
 *
 * @param dropChance how likely a hostile mob killed by a player leaves one, from 0 to 1
 */
public record BookConfig(double dropChance) {
  public BookConfig {
    Checks.between("items.book.dropChance", dropChance, 0, 1);
  }
}
