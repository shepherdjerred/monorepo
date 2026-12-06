package com.shepherdjerred.thestorm.skills.domain;

import org.jspecify.annotations.Nullable;

/** Equipped active ability and specialization choices for one skill. */
public record SkillLoadout(
    @Nullable String equippedActive, @Nullable String specTier1, @Nullable String specTier2) {

  /** Empty loadout with no active ability or specializations selected. */
  public static SkillLoadout empty() {
    return new SkillLoadout(null, null, null);
  }
}
