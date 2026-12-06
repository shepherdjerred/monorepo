package com.shepherdjerred.thestorm.skills.domain;

/** The eleven permanent skills in the launch progression set. */
public enum Skill {
  MINING,
  WOODCUTTING,
  EXCAVATION,
  HERBALISM,
  FISHING,
  SWORDS,
  AXES,
  ARCHERY,
  UNARMED,
  ACROBATICS,
  REPAIR;

  public String displayName() {
    return switch (this) {
      case MINING -> SkillsCopy.nameMining();
      case WOODCUTTING -> SkillsCopy.nameWoodcutting();
      case EXCAVATION -> SkillsCopy.nameExcavation();
      case HERBALISM -> SkillsCopy.nameHerbalism();
      case FISHING -> SkillsCopy.nameFishing();
      case SWORDS -> SkillsCopy.nameSwords();
      case AXES -> SkillsCopy.nameAxes();
      case ARCHERY -> SkillsCopy.nameArchery();
      case UNARMED -> SkillsCopy.nameUnarmed();
      case ACROBATICS -> SkillsCopy.nameAcrobatics();
      case REPAIR -> SkillsCopy.nameRepair();
    };
  }
}
