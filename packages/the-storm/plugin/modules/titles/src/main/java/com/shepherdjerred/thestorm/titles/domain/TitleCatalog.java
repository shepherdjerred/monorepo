package com.shepherdjerred.thestorm.titles.domain;

import static java.util.Objects.requireNonNull;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/** Built-in and configured chat titles and their pure unlock evaluation rules. */
public final class TitleCatalog {

  public static final String DEFAULT_ID = "newcomer";

  private static final List<TitleDefinition> BUILT_IN = buildCatalog();

  private final List<TitleDefinition> all;
  private final Map<String, TitleDefinition> byId;
  private final Set<String> permissionNodes;
  private final TitleDefinition defaultTitle;

  private TitleCatalog(List<TitleDefinition> all) {
    this.all = List.copyOf(all);
    this.byId = indexById(this.all);
    this.permissionNodes = permissionNodes(this.all);
    this.defaultTitle = requireNonNull(byId.get(DEFAULT_ID), "missing default title");
  }

  /** The built-in titles followed by configured quest and seasonal titles in menu order. */
  public static TitleCatalog of(List<GrantedTitle> granted) {
    var titles = new ArrayList<>(BUILT_IN);
    granted.forEach(title -> titles.add(title.definition()));
    return new TitleCatalog(titles);
  }

  public List<TitleDefinition> all() {
    return all;
  }

  public TitleDefinition defaultTitle() {
    return defaultTitle;
  }

  public Optional<TitleDefinition> byId(String id) {
    return Optional.ofNullable(byId.get(id.toLowerCase(Locale.ROOT)));
  }

  public boolean grantable(String id) {
    return byId(id).filter(found -> found.meta().source() == TitleSource.GRANTED).isPresent();
  }

  /**
   * Evaluates whether {@code definition} is unlocked for {@code snapshot}. A title whose source is
   * still loading is not unlocked yet.
   */
  public static boolean isUnlocked(TitleDefinition definition, TitleProgressSnapshot snapshot) {
    var meta = definition.meta();
    if (!snapshot.knows(meta.source())) {
      return false;
    }
    return switch (meta.source()) {
      case STARTER -> true;
      case SKILL -> snapshot.skills().level(meta.requirementKey()) >= meta.threshold();
      case POWER_LEVEL -> snapshot.skills().powerLevel() >= meta.threshold();
      case TRACK ->
          snapshot.trackLevels().getOrDefault(meta.requirementKey(), 0) >= meta.threshold();
      case PLAYTIME -> snapshot.activity().playtimeHours() >= meta.threshold();
      case ADVANCEMENT -> snapshot.activity().completedAdvancements() >= meta.threshold();
      case QUEST -> snapshot.activity().completedQuests() >= meta.threshold();
      case ARENA -> snapshot.activity().bestArenaWave() >= meta.threshold();
      case PERMISSION -> snapshot.permissions().contains(meta.requirementKey());
      case GRANTED -> snapshot.granted().contains(definition.id());
    };
  }

  /**
   * Whether a player may keep showing {@code definition}: it is unlocked, or its source is still
   * loading and so cannot be judged yet.
   */
  public static boolean stillHeld(TitleDefinition definition, TitleProgressSnapshot snapshot) {
    return !snapshot.knows(definition.meta().source()) || isUnlocked(definition, snapshot);
  }

  /**
   * Whether a player can equip {@code definition}: {@code snapshot} unlocks it, or it was {@code
   * recorded} earlier and its source is still loading.
   */
  public static boolean holds(
      TitleDefinition definition, TitleProgressSnapshot snapshot, Set<String> recorded) {
    return isUnlocked(definition, snapshot)
        || (!snapshot.knows(definition.meta().source()) && recorded.contains(definition.id()));
  }

  /** Every title id {@link #holds held} with {@code snapshot} and {@code recorded}. */
  public Set<String> heldIds(TitleProgressSnapshot snapshot, Set<String> recorded) {
    var held = new LinkedHashSet<String>();
    for (var definition : all) {
      if (holds(definition, snapshot, recorded)) {
        held.add(definition.id());
      }
    }
    return Set.copyOf(held);
  }

  /** Returns the ordered set of all title ids unlocked by {@code snapshot}. */
  public Set<String> unlockedIds(TitleProgressSnapshot snapshot) {
    var unlocked = new LinkedHashSet<String>();
    for (var definition : all) {
      if (isUnlocked(definition, snapshot)) {
        unlocked.add(definition.id());
      }
    }
    return Set.copyOf(unlocked);
  }

  /** Newly held progression titles in catalog order. Grants record their own unlocks. */
  public List<TitleDefinition> newlyUnlocked(TitleProgressSnapshot snapshot, Set<String> recorded) {
    var unlocked = new ArrayList<TitleDefinition>();
    for (var definition : all) {
      if (definition.meta().source() != TitleSource.GRANTED
          && !recorded.contains(definition.id())
          && isUnlocked(definition, snapshot)) {
        unlocked.add(definition);
      }
    }
    return List.copyOf(unlocked);
  }

  /**
   * What to record after checking {@code snapshot} against the player's {@code recorded} unlocks.
   * Titles found on the player's first check (nothing recorded yet) or while {@code restoring}
   * saved progress were already held, so they are recorded quietly as backfilled. Otherwise they
   * were just earned and are announced.
   */
  public UnlockPlan plan(TitleProgressSnapshot snapshot, Set<String> recorded, boolean restoring) {
    return new UnlockPlan(newlyUnlocked(snapshot, recorded), !restoring && !recorded.isEmpty());
  }

  private static Set<String> permissionNodes(List<TitleDefinition> list) {
    var nodes = new LinkedHashSet<String>();
    for (var def : list) {
      if (def.meta().source() == TitleSource.PERMISSION) {
        nodes.add(def.meta().requirementKey());
      }
    }
    return Set.copyOf(nodes);
  }

  private static Map<String, TitleDefinition> indexById(List<TitleDefinition> list) {
    var map = new LinkedHashMap<String, TitleDefinition>();
    for (var def : list) {
      if (map.put(def.id(), def) != null) {
        throw new IllegalArgumentException("Duplicate title id: " + def.id());
      }
    }
    return Map.copyOf(map);
  }

  private static List<TitleDefinition> buildCatalog() {
    var titles = new ArrayList<TitleDefinition>();
    titles.add(
        new TitleDefinition(
            DEFAULT_ID,
            "Newcomer",
            "<gray>Newcomer</gray>",
            new TitleMeta(TitleSource.STARTER, "Unlocked by default", "", 0)));
    addPowerLevelTitles(titles);
    addTrackTitles(titles);
    addPlaytimeTitles(titles);
    addAdvancementTitles(titles);
    addQuestAndArenaTitles(titles);
    addSkillTitles(titles);
    addPermissionTitles(titles);
    return List.copyOf(titles);
  }

  private static void addPowerLevelTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "veteran",
            "Veteran",
            "<green>Veteran</green>",
            new TitleMeta(TitleSource.POWER_LEVEL, "Reach Power Level 1,000", "", 1_000)));
    titles.add(
        globalTitle(
            "champion",
            "Champion",
            "<aqua>Champion</aqua>",
            new TitleMeta(TitleSource.POWER_LEVEL, "Reach Power Level 5,000", "", 5_000)));
    titles.add(
        globalTitle(
            "stormforged",
            "Stormforged",
            "<light_purple>Stormforged</light_purple>",
            new TitleMeta(TitleSource.POWER_LEVEL, "Reach Power Level 10,000", "", 10_000)));
    titles.add(
        globalTitle(
            "ascendant",
            "Ascendant",
            "<gradient:#4dccc4:#ffd700>Ascendant</gradient>",
            new TitleMeta(TitleSource.POWER_LEVEL, "Reach Power Level 20,000", "", 20_000)));
  }

  private static void addTrackTitles(List<TitleDefinition> titles) {
    addTrackSet(
        titles,
        "shopkeeper",
        "Shopkeeper",
        List.of(
            new TrackTier(1, "Peddler", "<yellow>Peddler</yellow>"),
            new TrackTier(3, "Trader", "<gold>Trader</gold>"),
            new TrackTier(5, "Magnate", "<gradient:#ffd700:#ffaa00>Magnate</gradient>")));
    addTrackSet(
        titles,
        "mechanic",
        "Mechanic",
        List.of(
            new TrackTier(1, "Tinker", "<yellow>Tinker</yellow>"),
            new TrackTier(3, "Artificer", "<gold>Artificer</gold>"),
            new TrackTier(5, "Machinist", "<gradient:#ffd700:#ffaa00>Machinist</gradient>")));
    addTrackSet(
        titles,
        "spellcaster",
        "Spellcaster",
        List.of(
            new TrackTier(1, "Initiate", "<light_purple>Initiate</light_purple>"),
            new TrackTier(3, "Mage", "<dark_purple>Mage</dark_purple>"),
            new TrackTier(5, "Archmage", "<gradient:#c084fc:#4dccc4>Archmage</gradient>")));
    addTrackSet(
        titles,
        "governor",
        "Governor",
        List.of(
            new TrackTier(1, "Steward", "<aqua>Steward</aqua>"),
            new TrackTier(3, "Mayor", "<dark_aqua>Mayor</dark_aqua>"),
            new TrackTier(
                5, "High Governor", "<gradient:#4dccc4:#ffd700>High Governor</gradient>")));
  }

  private static void addTrackSet(
      List<TitleDefinition> titles, String trackId, String trackName, List<TrackTier> tiers) {
    for (var tier : tiers) {
      titles.add(
          new TitleDefinition(
              trackId + "_" + tier.level(),
              tier.displayName(),
              tier.miniMessage(),
              new TitleMeta(
                  TitleSource.TRACK,
                  "Reach " + trackName + " Lv " + tier.level(),
                  trackId,
                  tier.level())));
    }
  }

  private static void addPlaytimeTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "traveler",
            "Traveler",
            "<gray>Traveler</gray>",
            new TitleMeta(TitleSource.PLAYTIME, "Play for 5 hours", "", 5)));
    titles.add(
        globalTitle(
            "settler",
            "Settler",
            "<green>Settler</green>",
            new TitleMeta(TitleSource.PLAYTIME, "Play for 25 hours", "", 25)));
    titles.add(
        globalTitle(
            "elder",
            "Elder",
            "<gold>Elder</gold>",
            new TitleMeta(TitleSource.PLAYTIME, "Play for 100 hours", "", 100)));
    titles.add(
        globalTitle(
            "timeless",
            "Timeless",
            "<gradient:#4dccc4:#ffffff>Timeless</gradient>",
            new TitleMeta(TitleSource.PLAYTIME, "Play for 250 hours", "", 250)));
  }

  private static void addAdvancementTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "trailblazer",
            "Trailblazer",
            "<green>Trailblazer</green>",
            new TitleMeta(TitleSource.ADVANCEMENT, "Complete 10 advancements", "", 10)));
    titles.add(
        globalTitle(
            "completionist",
            "Completionist",
            "<gold>Completionist</gold>",
            new TitleMeta(TitleSource.ADVANCEMENT, "Complete 50 advancements", "", 50)));
    titles.add(
        globalTitle(
            "legend",
            "Legend",
            "<gradient:#ffd700:#ff55ff>Legend</gradient>",
            new TitleMeta(TitleSource.ADVANCEMENT, "Complete 100 advancements", "", 100)));
  }

  private static void addQuestAndArenaTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "adventurer",
            "Adventurer",
            "<green>Adventurer</green>",
            new TitleMeta(TitleSource.QUEST, "Complete 5 quests", "", 5)));
    titles.add(
        globalTitle(
            "loremaster",
            "Loremaster",
            "<gold>Loremaster</gold>",
            new TitleMeta(TitleSource.QUEST, "Complete 20 quests", "", 20)));
    titles.add(
        globalTitle(
            "gladiator",
            "Gladiator",
            "<red>Gladiator</red>",
            new TitleMeta(TitleSource.ARENA, "Reach Arena Wave 10", "", 10)));
    titles.add(
        globalTitle(
            "arena_champion",
            "Arena Champion",
            "<gradient:#ff5555:#ffd700>Arena Champion</gradient>",
            new TitleMeta(TitleSource.ARENA, "Reach Arena Wave 50", "", 50)));
  }

  /** Permission nodes of every permission title, which a snapshot reads from the player. */
  public Set<String> permissionNodes() {
    return permissionNodes;
  }

  private static void addPermissionTitles(List<TitleDefinition> titles) {
    titles.add(
        globalTitle(
            "staff",
            "Staff",
            "<gradient:#4dccc4:#ffd700>Staff</gradient>",
            new TitleMeta(TitleSource.PERMISSION, "Storm staff", "thestorm.titles.staff", 0)));
  }

  private static void addSkillTitles(List<TitleDefinition> titles) {
    List<SkillEntry> skills =
        List.of(
            new SkillEntry("mining", "Mining", "Miner"),
            new SkillEntry("woodcutting", "Woodcutting", "Lumberjack"),
            new SkillEntry("excavation", "Excavation", "Excavator"),
            new SkillEntry("herbalism", "Herbalism", "Herbalist"),
            new SkillEntry("fishing", "Fishing", "Angler"),
            new SkillEntry("swords", "Swords", "Swordsman"),
            new SkillEntry("axes", "Axes", "Axeman"),
            new SkillEntry("archery", "Archery", "Archer"),
            new SkillEntry("unarmed", "Unarmed", "Brawler"),
            new SkillEntry("taming", "Taming", "Tamer"),
            new SkillEntry("repair", "Repair", "Blacksmith"),
            new SkillEntry("alchemy", "Alchemy", "Alchemist"),
            new SkillEntry("smelting", "Smelting", "Smelter"),
            new SkillEntry("salvage", "Salvage", "Scrapper"),
            new SkillEntry("cooking", "Cooking", "Chef"),
            new SkillEntry("acrobatics", "Acrobatics", "Acrobat"),
            new SkillEntry("arcana", "Arcana", "Arcanist"),
            new SkillEntry("exploration", "Exploration", "Wayfarer"),
            new SkillEntry("seafaring", "Seafaring", "Navigator"),
            new SkillEntry("trading", "Trading", "Merchant"));
    List<SkillTierSpec> tiers =
        List.of(
            new SkillTierSpec("apprentice", "Apprentice", 100, "<green>%s</green>"),
            new SkillTierSpec("journeyman", "Journeyman", 250, "<aqua>%s</aqua>"),
            new SkillTierSpec("expert", "Expert", 500, "<light_purple>%s</light_purple>"),
            new SkillTierSpec("master", "Master", 750, "<gold>%s</gold>"),
            new SkillTierSpec(
                "grandmaster", "Grandmaster", 1000, "<gradient:#ffd700:#ff8c00>%s</gradient>"));
    for (var skill : skills) {
      for (var tier : tiers) {
        String display = tier.rankLabel() + " " + skill.noun();
        titles.add(
            new TitleDefinition(
                skill.id() + "_" + tier.suffix(),
                display,
                tier.miniTemplate().formatted(display),
                new TitleMeta(
                    TitleSource.SKILL,
                    "Reach " + skill.name() + " Lv " + tier.level(),
                    skill.id(),
                    tier.level())));
      }
    }
  }

  private static TitleDefinition globalTitle(
      String id, String displayName, String miniMessage, TitleMeta meta) {
    return new TitleDefinition(id, displayName, miniMessage, meta);
  }

  private record SkillEntry(String id, String name, String noun) {}

  private record SkillTierSpec(String suffix, String rankLabel, int level, String miniTemplate) {}

  private record TrackTier(int level, String displayName, String miniMessage) {}
}
