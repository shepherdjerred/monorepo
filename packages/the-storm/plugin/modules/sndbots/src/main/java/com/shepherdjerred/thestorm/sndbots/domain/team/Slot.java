package com.shepherdjerred.thestorm.sndbots.domain.team;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Optional;

/**
 * One position of a team's playbook.
 *
 * @param key a name stable across deals (such as {@code lane-0}), so a bot can keep its slot
 * @param kind what kind of position it is
 * @param role the role its holder plays
 * @param pos where to stand; for an escort, where the wedge point was when dealt
 * @param watch the point to keep an eye on from there
 * @param lane the team lane the slot lies on and routes along, or -1
 * @param pair slots sharing a pair number bound forward together, one moving while the other holds;
 *     -1 when unpaired
 * @param bomb the bomb a planter arms
 * @param side for an escort, the signed sideways offset from the planter (or the teammate it
 *     accompanies) in blocks; else 0
 */
public record Slot(
    String key,
    SlotKind kind,
    Role role,
    Vec3 pos,
    Vec3 watch,
    int lane,
    int pair,
    Optional<BombId> bomb,
    double side) {

  /**
   * The prefix of a support slot's key ({@link HumanSupport}): {@code support-<human>-<n>} is the
   * {@code n}th slot that accompanies the human teammate {@code <human>}.
   */
  public static final String SUPPORT = "support-";

  /**
   * The prefix of the key of a slot meant for one bot: {@code own-<bot>-<position>} goes to the bot
   * {@code <bot>} and nobody else.
   */
  public static final String OWN = "own-";

  /** The key of the slot at {@code position} that only {@code bot} may hold. */
  public static String ownKey(CombatantId bot, String position) {
    return OWN + bot.value() + "-" + position;
  }

  /** The key of the {@code n}th support slot accompanying {@code human}. */
  public static String supportKey(CombatantId human, int n) {
    return SUPPORT + human.value() + "-" + n;
  }

  public Slot {
    if (key.isBlank()) {
      throw new IllegalArgumentException("a slot needs a key");
    }
    if (lane < -1 || pair < -1) {
      throw new IllegalArgumentException("lane and pair are -1 or an index");
    }
    if (kind == SlotKind.PLANT && bomb.isEmpty()) {
      throw new IllegalArgumentException("a plant slot names its bomb");
    }
    if (!Double.isFinite(side) || (kind != SlotKind.ESCORT && side != 0)) {
      throw new IllegalArgumentException("only escorts stand to the side of the planter");
    }
    if (position(key).startsWith(SUPPORT) && kind != SlotKind.ESCORT) {
      throw new IllegalArgumentException("only an escort slot accompanies a teammate");
    }
  }

  /**
   * For a support slot, the human teammate it accompanies, named by its key; the slot moves with
   * them instead of with the planter.
   */
  public Optional<CombatantId> buddy() {
    return named(SUPPORT, position(key));
  }

  /** The bot this slot is meant for; empty when whoever suits it best may hold it. */
  public Optional<CombatantId> owner() {
    return named(OWN, key);
  }

  /**
   * Whether the human it accompanies leads its holder: a slot of a player's own squad, which stays
   * out of their way, rather than help sent to them.
   */
  public boolean led() {
    return key.startsWith(OWN) && buddy().isPresent();
  }

  /** {@code key} without the bot it is meant for. */
  private static String position(String key) {
    return key.startsWith(OWN) ? key.substring(key.indexOf('-', OWN.length()) + 1) : key;
  }

  /** The combatant named after {@code prefix} in {@code key}, if it starts with that. */
  private static Optional<CombatantId> named(String prefix, String key) {
    if (!key.startsWith(prefix)) return Optional.empty();
    var named = key.substring(prefix.length());
    var end = named.indexOf('-');
    if (end <= 0) throw new IllegalStateException("the slot's key names nobody: " + key);
    return Optional.of(new CombatantId(Integer.parseInt(named.substring(0, end))));
  }

  public boolean paired() {
    return pair >= 0;
  }
}
