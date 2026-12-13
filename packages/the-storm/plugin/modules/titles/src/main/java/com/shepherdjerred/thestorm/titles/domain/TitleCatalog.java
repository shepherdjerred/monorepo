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

/** Static catalog of every unlockable chat title and pure unlock evaluation rules. */
public final class TitleCatalog {

  public static final String DEFAULT_ID = "newcomer";

  /** The legacy title a holder may reword with {@link CustomTitleText}. */
  public static final String OG_ID = "og";

  private static final List<TitleDefinition> BUILT_IN = buildCatalog();
  private static volatile List<TitleDefinition> ALL = BUILT_IN;
  private static volatile Map<String, TitleDefinition> BY_ID = indexById(ALL);
  private static volatile Set<String> PERMISSION_NODES = permissionNodes(ALL);
  private static final TitleDefinition DEFAULT_TITLE =
      requireNonNull(BY_ID.get(DEFAULT_ID), "missing default title");

  private TitleCatalog() {}

  /** Installs configured permanent grants while retaining built-in and dynamic titles. */
  public static synchronized void configure(List<GrantedTitle> granted) {
    var definitions = new ArrayList<>(BUILT_IN);
    granted.forEach(title -> definitions.add(title.definition()));
    var indexed = indexById(definitions);
    ALL = List.copyOf(definitions);
    BY_ID = indexed;
    PERMISSION_NODES = permissionNodes(definitions);
  }

  public static List<TitleDefinition> all() {
    return ALL;
  }

  public static TitleDefinition defaultTitle() {
    return DEFAULT_TITLE;
  }

  public static Optional<TitleDefinition> byId(String id) {
    var normalized = id.toLowerCase(Locale.ROOT);
    var known = BY_ID.get(normalized);
    return known == null ? seasonal(normalized, null) : Optional.of(known);
  }

  public static Optional<TitleDefinition> byId(
      String id, @org.jspecify.annotations.Nullable String displayName) {
    var normalized = id.toLowerCase(Locale.ROOT);
    var known = BY_ID.get(normalized);
    return known == null ? seasonal(normalized, displayName) : Optional.of(known);
  }

  private static Optional<TitleDefinition> seasonal(
      String id, @org.jspecify.annotations.Nullable String displayName) {
    var match =
        java.util.regex.Pattern.compile("seasonal_([a-z][a-z0-9_]{0,31})_([0-9]{4})").matcher(id);
    if (!match.matches()) {
      return Optional.empty();
    }
    var words = new java.util.StringTokenizer(match.group(1), "_");
    var name = new StringBuilder();
    while (words.hasMoreTokens()) {
      var word = words.nextToken();
      if (!name.isEmpty()) {
        name.append(' ');
      }
      name.append(Character.toUpperCase(word.charAt(0))).append(word.substring(1));
    }
    if (displayName != null) {
      if (displayName.isBlank()) return Optional.empty();
      name = new StringBuilder(displayName);
    }
    name.append(' ').append(match.group(2));
    var display = name.toString();
    var escaped = display.replace("\\", "\\\\").replace("<", "\\<");
    return Optional.of(
        new TitleDefinition(
            id,
            display,
            "<gold>" + escaped + "</gold>",
            new TitleMeta(TitleSource.GRANTED, "Complete " + display, "", 0)));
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
      case GRANTED -> false;
      case LEGACY -> snapshot.legacy();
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
    return (definition.meta().source() == TitleSource.GRANTED && recorded.contains(definition.id()))
        || isUnlocked(definition, snapshot)
        || (!snapshot.knows(definition.meta().source()) && recorded.contains(definition.id()));
  }

  /** Every title id {@link #holds held} with {@code snapshot} and {@code recorded}. */
  public static Set<String> heldIds(TitleProgressSnapshot snapshot, Set<String> recorded) {
    var held = new LinkedHashSet<String>();
    for (var definition : ALL) {
      if (holds(definition, snapshot, recorded)) {
        held.add(definition.id());
      }
    }
    for (var id : recorded) {
      byId(id)
          .filter(definition -> definition.meta().source() == TitleSource.GRANTED)
          .ifPresent(definition -> held.add(definition.id()));
    }
    return Set.copyOf(held);
  }

  /** Returns the ordered set of all title ids unlocked by {@code snapshot}. */
  public static Set<String> unlockedIds(TitleProgressSnapshot snapshot) {
    var unlocked = new LinkedHashSet<String>();
    for (var definition : ALL) {
      if (isUnlocked(definition, snapshot)) {
        unlocked.add(definition.id());
      }
    }
    return Set.copyOf(unlocked);
  }

  /** Titles {@code snapshot} unlocks that are not among {@code recorded}, in catalog order. */
  public static List<TitleDefinition> newlyUnlocked(
      TitleProgressSnapshot snapshot, Set<String> recorded) {
    var unlocked = new ArrayList<TitleDefinition>();
    for (var definition : ALL) {
      if (!recorded.contains(definition.id()) && isUnlocked(definition, snapshot)) {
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
  public static UnlockPlan plan(
      TitleProgressSnapshot snapshot, Set<String> recorded, boolean restoring) {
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
        throw new IllegalStateException("Duplicate title id: " + def.id());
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
    addAchievementTitles(titles);
    addSkillTitles(titles);
    addPermissionTitles(titles);
    titles.add(
        globalTitle(
            OG_ID,
            "OG",
            "<gold><bold>OG</bold></gold>",
            new TitleMeta(TitleSource.LEGACY, "Played on The Storm before 2026", "", 0)));
    return List.copyOf(titles);
  }

  private static void addAchievementTitles(List<TitleDefinition> titles) {
    achievement(titles, "archivist", "Archivist", "Collect all 20 field notes");
    achievement(titles, "explorer", "Explorer", "Visit all four survival worlds");
    achievement(titles, "wayfarer", "Wayfarer", "Complete 50 Stargate journeys");
    achievement(titles, "barterer", "Barterer", "Buy and sell at other players' shops");
    achievement(titles, "market_regular", "Market Regular", "Trade with ten different merchants");
    achievement(titles, "provisioner", "Provisioner", "Trade 20 different materials");
    achievement(titles, "merchant", "Merchant", "Complete 50 trades at your shops");
    achievement(titles, "decorator", "Decorator", "Copy a sign and change a painting");
    achievement(titles, "organizer", "Organizer", "Sort a container and deposit items to shelves");
    achievement(titles, "engineer", "Engineer", "Use a lift, bridge, door, and gate");
    achievement(titles, "campfounder", "Campfounder", "Found a camp");
    achievement(titles, "founder", "Founder", "Charter a camp into a town");
    achievement(titles, "steward", "Steward", "Invite a player who joins your town");
    achievement(titles, "polymath", "Polymath", "Reach level 50 in ten skills");
    achievement(titles, "arcanist", "Arcanist", "Cast 20 distinct spells");
    achievement(titles, "spellbinder", "Spellbinder", "Bind 20 distinct spell focuses");
    achievement(titles, "shardforged", "Shardforged", "Upgrade a weapon and armor with shards");
    achievement(
        titles, "monster_hunter", "Monster Hunter", "Defeat 10 levelled monsters in fair combat");
    achievement(titles, "stormbane", "Stormbane", "Defeat 100 levelled monsters in fair combat");
    achievement(titles, "harvest_keeper", "Harvest Keeper", "Complete The Shared Harvest");
    achievement(titles, "sewer_inspector", "Sewer Inspector", "Complete The Open Inspection");
    achievement(titles, "archive_keeper", "Archive Keeper", "Complete The Open Archive");
    achievement(titles, "mine_foreman", "Mine Foreman", "Complete The Line Handover");
    achievement(titles, "hearthkeeper", "Hearthkeeper", "Complete The Memorial Promise");
    achievement(titles, "road_warden", "Road Warden", "Complete The Fair Exchange");
    achievement(titles, "harbourmaster", "Harbourmaster", "Complete A River Welcome");
    achievement(titles, "wilds_warden", "Wilds Warden", "Complete The Watch Handover");
    achievement(titles, "storykeeper", "Storykeeper", "Complete all eight regional finales");
    achievement(
        titles, "demolitionist", "Demolitionist", "Detonate 10 bombs in Search and Destroy");
    achievement(titles, "defuser", "Defuser", "Defuse 10 bombs in Search and Destroy");
    achievement(titles, "cartographer", "Cartographer", "Play five Search and Destroy maps");
    achievement(titles, "tactician", "Tactician", "Win with three Search and Destroy kits");
    achievement(titles, "colosseum_champion", "Colosseum Champion", "Clear the Colosseum");
    achievement(titles, "versatile", "Versatile", "Clear arena wave 30 with three classes");
    achievement(titles, "search_regular", "Search Regular", "Play 10 Search and Destroy matches");
    achievement(titles, "search_veteran", "Search Veteran", "Play 50 Search and Destroy matches");
    achievement(titles, "search_legend", "Search Legend", "Play 100 Search and Destroy matches");
  }

  private static void achievement(
      List<TitleDefinition> titles, String id, String name, String hint) {
    titles.add(
        globalTitle(
            id,
            name,
            "<gold>" + name + "</gold>",
            new TitleMeta(TitleSource.GRANTED, hint, "", 0)));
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
            "questkeeper",
            "Questkeeper",
            "<light_purple>Questkeeper</light_purple>",
            new TitleMeta(TitleSource.QUEST, "Complete 50 quests", "", 50)));
    titles.add(
        globalTitle(
            "gladiator",
            "Gladiator",
            "<red>Gladiator</red>",
            new TitleMeta(TitleSource.ARENA, "Reach Arena Wave 10", "", 10)));
    titles.add(
        globalTitle(
            "arena_veteran",
            "Arena Veteran",
            "<gold>Arena Veteran</gold>",
            new TitleMeta(TitleSource.ARENA, "Reach Arena Wave 25", "", 25)));
    titles.add(
        globalTitle(
            "arena_champion",
            "Arena Champion",
            "<gradient:#ff5555:#ffd700>Arena Champion</gradient>",
            new TitleMeta(TitleSource.ARENA, "Reach Arena Wave 50", "", 50)));
  }

  /** Permission nodes of every permission title, which a snapshot reads from the player. */
  public static Set<String> permissionNodes() {
    return PERMISSION_NODES;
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
