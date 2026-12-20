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
    var display = TitlesCopy.catalogSeasonalDisplay(name, match.group(2));
    var escaped = display.replace("\\", "\\\\").replace("<", "\\<");
    return Optional.of(
        new TitleDefinition(
            id,
            display,
            "<gold>" + escaped + "</gold>",
            new TitleMeta(TitleSource.GRANTED, TitlesCopy.catalogSeasonalHint(display), "", 0)));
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
            TitlesCopy.definitionsTitleNewcomerName(),
            TitlesCopy.definitionsTitleNewcomerMini(),
            new TitleMeta(TitleSource.STARTER, TitlesCopy.definitionsTitleNewcomerHint(), "", 0)));
    ProgressionTitles.addEarly(titles);
    AchievementTitles.add(titles);
    ProgressionTitles.addLate(titles);
    titles.add(
        new TitleDefinition(
            OG_ID,
            TitlesCopy.definitionsTitleOgName(),
            TitlesCopy.definitionsTitleOgMini(),
            new TitleMeta(TitleSource.LEGACY, TitlesCopy.definitionsTitleOgHint(), "", 0)));
    return List.copyOf(titles);
  }

  /** Permission nodes of every permission title, which a snapshot reads from the player. */
  public static Set<String> permissionNodes() {
    return PERMISSION_NODES;
  }
}
