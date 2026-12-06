// Ported from libraryaddict's Red Warfare
// (redwarfare-arcade/src/me/libraryaddict/arcade/game/searchanddestroy/killstreak/
// KillstreakManager.java, StreakBase.java and streaks/*.java); see packages/the-storm/NOTICE.
package com.shepherdjerred.thestorm.rwf.domain.killstreak;

import com.shepherdjerred.thestorm.rwf.domain.RwfCopy;
import java.util.List;
import java.util.Optional;

/**
 * Red Warfare's killstreak rewards, in the order its manager handed them out. Each is earned at a
 * whole step of a combatant's killstreak (one per kill plus each assist's share), once per life
 * when the reward is selected in their loadout. All but the compass are delivered from the sky: the
 * item is used on a block, and its reward lands there from far above.
 */
public enum Killstreak {
  /** A compass that points at the nearest enemy. */
  COMPASS(RwfCopy.killstreakCompassTitle(), 2, "COMPASS", Optional.empty()),
  /** A chest of food, ender pearls and perhaps a diamond chestplate. */
  SUPPLY_CRATE(RwfCopy.killstreakSupplyCrateTitle(), 4, "REDSTONE", Optional.of("OAK_PLANKS")),
  /** Three attack dogs that fight for the team. */
  WOLVES(RwfCopy.killstreakWolvesTitle(), 4, "WOLF_SPAWN_EGG", Optional.of("WHITE_WOOL")),
  /** An iron golem that fights for the team. */
  IRON_GOLEM(
      RwfCopy.killstreakIronGolemTitle(), 8, "IRON_GOLEM_SPAWN_EGG", Optional.of("IRON_BLOCK")),
  /** A firebomb that sets the area alight. */
  NAPALM(RwfCopy.killstreakNapalmTitle(), 11, "TNT", Optional.of("TNT"));

  private final String title;
  private final int kills;
  private final String item;
  private final Optional<String> falling;

  Killstreak(String title, int kills, String item, Optional<String> falling) {
    this.title = title;
    this.kills = kills;
    this.item = item;
    this.falling = falling;
  }

  /**
   * How Red Warfare's item for a reward looked. Its {@code ItemBuilder} turned a title with no
   * colour of its own grey, and wrapped lore at 50 characters ({@code LineFormat.LORE}), so the
   * lore is kept here as it was shown, one line per entry.
   *
   * @param name its name
   * @param color the name's colour, as Adventure names it
   * @param bold whether the name is bold
   * @param lore the lore lines, in order
   * @param loreColor the lore's colour
   */
  public record Look(String name, String color, boolean bold, List<String> lore, String loreColor) {

    public Look {
      lore = List.copyOf(lore);
    }
  }

  /** How the reward's item looks. */
  public Look look() {
    return switch (this) {
      case COMPASS -> new Look(RwfCopy.killstreakCompassName(), "green", true, List.of(), "green");
      case SUPPLY_CRATE ->
          new Look(
              RwfCopy.killstreakSupplyCrateName(),
              "red",
              false,
              RwfCopy.killstreakSupplyCrateLore(),
              "gray");
      case WOLVES -> new Look(RwfCopy.killstreakWolvesName(), "gray", false, List.of(), "gray");
      case IRON_GOLEM ->
          new Look(RwfCopy.killstreakIronGolemName(), "gray", false, List.of(), "gray");
      case NAPALM ->
          new Look(
              RwfCopy.killstreakNapalmName(),
              "dark_red",
              false,
              RwfCopy.killstreakNapalmLore(),
              "red");
    };
  }

  /** How Red Warfare named the reward: "Given a tracking compass!". */
  public String title() {
    return title;
  }

  /** The kills it takes. */
  public int kills() {
    return kills;
  }

  /** The item that carries the reward, as {@code TNT}. */
  public String item() {
    return item;
  }

  /** The block that falls to deliver the reward; none for the compass, which is held. */
  public Optional<String> falling() {
    return falling;
  }

  /** Whether the reward is dropped from the sky by using its item on a block. */
  public boolean dropped() {
    return falling.isPresent();
  }

  /** Whether a killstreak of {@code streak} whole steps earns this. */
  public boolean earnedAt(int streak) {
    return streak == kills;
  }

  /**
   * What a killstreak climbing from {@code before} to {@code after} whole steps earns, step by step
   * and in Red Warfare's order within a step.
   */
  public static List<Earned> earned(int before, int after) {
    return StreakLoadout.DEFAULT.earned(before, after);
  }

  /**
   * The reward whose item is {@code material}, if any. Red Warfare matched a held item to its
   * reward by material alone, so any compass tracks and any TNT is napalm.
   */
  public static Optional<Killstreak> byItem(String material) {
    for (var streak : values()) {
      if (streak.item().equals(material)) {
        return Optional.of(streak);
      }
    }
    return Optional.empty();
  }

  /**
   * A reward and the killstreak that earned it.
   *
   * @param streak the reward
   * @param kills the whole killstreak steps reached
   */
  public record Earned(Killstreak streak, int kills) {}
}
