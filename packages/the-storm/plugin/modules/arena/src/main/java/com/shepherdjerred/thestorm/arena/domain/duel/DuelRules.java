package com.shepherdjerred.thestorm.arena.domain.duel;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Gear;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Size;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel.Visibility;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.stream.IntStream;

/** The complete rules every player accepts before a match starts. */
public record DuelRules(Lobby lobby, Round round, Combat combat) {
  private static final Map<String, List<String>> OPTIONS = buildOptions();

  public record Equipment(FairKit kit, Map<Integer, DuelItem> custom) {
    public Equipment {
      custom = Map.copyOf(custom);
      if (custom.keySet().stream().anyMatch(slot -> slot < 0 || slot > 40)) {
        throw new IllegalArgumentException("Invalid custom gear slot");
      }
    }
  }

  public record Lobby(Size size, Gear gear, Visibility visibility, Equipment equipment) {
    public Lobby {
      var hasCustomKit = !equipment.custom().isEmpty();
      if ((gear == Gear.CUSTOM) != hasCustomKit) {
        throw new IllegalArgumentException("Custom gear requires a nonempty loadout");
      }
    }

    public Lobby(Size size, Gear gear, Visibility visibility, FairKit kit) {
      this(size, gear, visibility, new Equipment(kit, Map.of()));
    }

    public Map<Integer, DuelItem> custom() {
      return equipment.custom();
    }
  }

  public record Round(int wins, int lives, int minutes, int respawnSeconds) {
    public Round {
      check("wins", Integer.toString(wins));
      check("lives", Integer.toString(lives));
      check("minutes", Integer.toString(minutes));
      check("respawn", Integer.toString(respawnSeconds));
    }
  }

  public record Combat(
      boolean friendlyFire, boolean regeneration, boolean skills, boolean spells) {}

  public DuelRules {
    if (lobby.gear() != Gear.BYO && (combat.skills() || combat.spells())) {
      throw new IllegalArgumentException("Only BYO supports skills or spells");
    }
  }

  public static DuelRules defaults(Size size, Gear gear) {
    return new DuelRules(
        new Lobby(size, gear, Visibility.PUBLIC, FairKit.SWORD),
        new Round(1, 1, 5, 3),
        new Combat(false, true, gear == Gear.BYO, gear == Gear.BYO));
  }

  /** Accepted host edits in display order, shared by commands and the lobby menu. */
  public static Map<String, List<String>> options() {
    return OPTIONS;
  }

  private static Map<String, List<String>> buildOptions() {
    var choices = new LinkedHashMap<String, List<String>>();
    choices.put("size", List.of("1v1", "2v2"));
    choices.put("gear", List.of("fair", "byo"));
    choices.put("kit", Arrays.stream(FairKit.values()).map(FairKit::id).toList());
    choices.put("visibility", List.of("public", "private"));
    choices.put("wins", numbers(1, 3));
    choices.put("lives", numbers(1, 5));
    choices.put("minutes", numbers(1, 10));
    choices.put("friendlyfire", List.of("on", "off"));
    choices.put("regen", List.of("on", "off"));
    choices.put("respawn", numbers(0, 10));
    choices.put("skills", List.of("on", "off"));
    choices.put("spells", List.of("on", "off"));
    return Collections.unmodifiableMap(choices);
  }

  private static List<String> numbers(int min, int max) {
    return IntStream.rangeClosed(min, max).mapToObj(Integer::toString).toList();
  }

  private static void check(String key, String value) {
    var choices = OPTIONS.get(key);
    if (choices == null || !choices.contains(value)) {
      throw new IllegalArgumentException("Invalid duel rule: " + key + "=" + value);
    }
  }

  public Size size() {
    return lobby.size();
  }

  public Gear gear() {
    return lobby.gear();
  }

  public FairKit kit() {
    return lobby.equipment().kit();
  }

  public Visibility visibility() {
    return lobby.visibility();
  }

  public int wins() {
    return round.wins();
  }

  public int lives() {
    return round.lives();
  }

  public int minutes() {
    return round.minutes();
  }

  public int respawnSeconds() {
    return round.respawnSeconds();
  }

  public boolean friendlyFire() {
    return combat.friendlyFire();
  }

  public boolean regeneration() {
    return combat.regeneration();
  }

  public boolean skills() {
    return combat.skills();
  }

  public boolean spells() {
    return combat.spells();
  }

  /** A single host edit, rejected before it can affect the lobby if the value is invalid. */
  public DuelRules with(String key, String value) {
    check(key, value);
    return switch (key) {
      case "size" ->
          new DuelRules(
              new Lobby(parseSize(value), gear(), visibility(), lobby.equipment()), round, combat);
      case "gear" -> changeGear(Gear.valueOf(value.toUpperCase(Locale.ROOT)));
      case "kit" -> {
        if (gear() != Gear.FAIR) throw new IllegalArgumentException("Only Fair duels use presets");
        yield new DuelRules(
            new Lobby(size(), gear(), visibility(), FairKit.fromId(value)), round, combat);
      }
      case "visibility" ->
          new DuelRules(
              new Lobby(
                  size(),
                  gear(),
                  Visibility.valueOf(value.toUpperCase(Locale.ROOT)),
                  lobby.equipment()),
              round,
              combat);
      case "wins", "lives", "minutes", "respawn" ->
          new DuelRules(lobby, changeRound(key, Integer.parseInt(value)), combat);
      case "friendlyfire", "regen", "skills", "spells" ->
          new DuelRules(lobby, round, changeCombat(key, toggle(value)));
      default -> throw new IllegalArgumentException("Unknown duel rule: " + key);
    };
  }

  public DuelRules withKit(Map<Integer, DuelItem> items) {
    return new DuelRules(
        new Lobby(size(), Gear.CUSTOM, visibility(), new Equipment(kit(), items)),
        round,
        new Combat(friendlyFire(), regeneration(), false, false));
  }

  private DuelRules changeGear(Gear next) {
    if (next == gear()) {
      return this;
    }
    return new DuelRules(
        new Lobby(size(), next, visibility(), kit()),
        round,
        new Combat(friendlyFire(), regeneration(), next == Gear.BYO, next == Gear.BYO));
  }

  private Round changeRound(String key, int value) {
    return switch (key) {
      case "wins" -> new Round(value, lives(), minutes(), respawnSeconds());
      case "lives" -> new Round(wins(), value, minutes(), respawnSeconds());
      case "minutes" -> new Round(wins(), lives(), value, respawnSeconds());
      case "respawn" -> new Round(wins(), lives(), minutes(), value);
      default -> throw new IllegalArgumentException("Unknown round rule: " + key);
    };
  }

  private Combat changeCombat(String key, boolean value) {
    if (gear() != Gear.BYO && (key.equals("skills") || key.equals("spells"))) {
      throw new IllegalArgumentException("Only BYO kits can change skills or spells");
    }
    return switch (key) {
      case "friendlyfire" -> new Combat(value, regeneration(), skills(), spells());
      case "regen" -> new Combat(friendlyFire(), value, skills(), spells());
      case "skills" -> new Combat(friendlyFire(), regeneration(), value, spells());
      case "spells" -> new Combat(friendlyFire(), regeneration(), skills(), value);
      default -> throw new IllegalArgumentException("Unknown combat rule: " + key);
    };
  }

  private static Size parseSize(String value) {
    return switch (value) {
      case "1v1" -> Size.ONE;
      case "2v2" -> Size.TWO;
      default -> throw new IllegalArgumentException("Unknown match size: " + value);
    };
  }

  private static boolean toggle(String value) {
    return switch (value) {
      case "on" -> true;
      case "off" -> false;
      default -> throw new IllegalArgumentException("Expected on or off: " + value);
    };
  }
}
