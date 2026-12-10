package com.shepherdjerred.thestorm.titles.domain;

/**
 * Unlock metadata for a {@link TitleDefinition}.
 *
 * @param source progression source that grants the title
 * @param requirementHint human-readable unlock requirement shown in menus and errors
 * @param requirementKey source-specific key (skill id, track id, or permission node; empty if
 *     global)
 * @param threshold numeric threshold required to unlock
 */
public record TitleMeta(
    TitleSource source, String requirementHint, String requirementKey, int threshold) {

  public TitleMeta {
    if (threshold < 0) {
      throw new IllegalArgumentException("threshold must be >= 0: " + threshold);
    }
  }
}
