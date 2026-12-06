package com.shepherdjerred.thestorm.skills.domain;

import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.IntFunction;

/** Authoritative catalog of constant passives and specializations for all twenty skills. */
public final class SkillPerkCatalog {

  private static final List<PerkDefinition> ALL;
  private static final Map<Skill, List<PerkDefinition>> BY_SKILL;
  private static final Map<String, PerkDefinition> BY_ID;
  private static final Map<String, IntFunction<String>> FORMATTERS;

  static {
    var entries = new ArrayList<PerkRegistrar.Entry>();
    var registrar = new PerkRegistrar(entries);
    GatheringPerks.register(registrar);
    CombatPerks.register(registrar);
    CraftUtilityPerks.register(registrar);
    AdventureArcanePerks.register(registrar);

    var allList = new ArrayList<PerkDefinition>(entries.size());
    var bySkillMutable = new EnumMap<Skill, List<PerkDefinition>>(Skill.class);
    var byIdMutable = new LinkedHashMap<String, PerkDefinition>(entries.size());
    var formattersMutable = new LinkedHashMap<String, IntFunction<String>>(entries.size());

    for (var entry : entries) {
      var def = entry.definition();
      if (byIdMutable.put(def.id(), def) != null) {
        throw new IllegalStateException("duplicate perk id: " + def.id());
      }
      allList.add(def);
      bySkillMutable.computeIfAbsent(def.skill(), ignored -> new ArrayList<>()).add(def);
      formattersMutable.put(def.id(), entry.formatter());
    }

    var immutableBySkill = new EnumMap<Skill, List<PerkDefinition>>(Skill.class);
    for (var skill : Skill.values()) {
      immutableBySkill.put(skill, List.copyOf(bySkillMutable.getOrDefault(skill, List.of())));
    }

    ALL = List.copyOf(allList);
    BY_SKILL = Map.copyOf(immutableBySkill);
    BY_ID = Map.copyOf(byIdMutable);
    FORMATTERS = Map.copyOf(formattersMutable);
  }

  private SkillPerkCatalog() {}

  /** All registered perks across every skill. */
  public static List<PerkDefinition> all() {
    return ALL;
  }

  /** All perks (constant passives and specializations) belonging to {@code skill}. */
  public static List<PerkDefinition> forSkill(Skill skill) {
    return BY_SKILL.getOrDefault(skill, List.of());
  }

  /** Always-active constant passives for {@code skill}. */
  public static List<PerkDefinition> constantFor(Skill skill) {
    return forSkill(skill).stream().filter(p -> p.kind() == PerkKind.CONSTANT).toList();
  }

  /** Specialization choices for {@code skill} in the requested tier. */
  public static List<PerkDefinition> specializationsFor(Skill skill, PerkKind kind) {
    if (kind == PerkKind.CONSTANT) {
      throw new IllegalArgumentException("use constantFor for CONSTANT perks");
    }
    return forSkill(skill).stream().filter(p -> p.kind() == kind).toList();
  }

  /** Looks up a perk definition by its stable ID. */
  public static Optional<PerkDefinition> byId(String perkId) {
    return Optional.ofNullable(BY_ID.get(perkId));
  }

  /**
   * Returns {@code true} when {@code perkId} belongs to {@code skill}, is unlocked at {@code
   * level}, and (for specializations) is currently equipped in {@code loadout}.
   */
  public static boolean isPerkActive(Skill skill, String perkId, int level, SkillLoadout loadout) {
    SkillPerks.valid(level);
    var perk = BY_ID.get(perkId);
    if (perk == null || perk.skill() != skill || level < perk.unlockLevel()) {
      return false;
    }
    return switch (perk.kind()) {
      case CONSTANT -> true;
      case SPECIALIZATION_1 -> perk.id().equals(loadout.specTier1());
      case SPECIALIZATION_2 -> perk.id().equals(loadout.specTier2());
    };
  }

  /** Formats the human-readable current bonus of {@code perkId} at {@code level}. */
  public static String formattedBonus(String perkId, int level) {
    SkillPerks.valid(level);
    var formatter = FORMATTERS.get(perkId);
    if (formatter == null) {
      throw new IllegalArgumentException("unknown perk id: " + perkId);
    }
    return formatter.apply(level);
  }
}
