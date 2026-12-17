package com.shepherdjerred.thestorm.core.protection;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.Services;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Counts protection refusals by what was refused, why and on what kind of land, so staff can see
 * how often claims stop players without asking them. Counts only: no player, place or time. The
 * towns module records each refusal it tells a player about; the stats module records refused
 * pickups and item transfers it observes, and exports the totals to Prometheus and storm-stats.
 * Published by the plugin as a core service; safe from any thread. Wire ids are part of the
 * storm-stats ingest contract ({@code protectionActions}, {@code protectionReasons}, {@code
 * protectionLands}).
 */
public final class ProtectionDenials {

  public static final String METRIC = "thestorm_protection_denials_total";

  /** What the player or mechanism tried to do. */
  public enum Act {
    BUILD,
    BREAK,
    INTERACT,
    OPEN_CONTAINER,
    USE_REDSTONE,
    DAMAGE_ENTITY,
    INTERACT_ENTITY,
    PLACE_ENTITY,
    ATTACK_PLAYER,
    TELEPORT_INTO,
    SET_HOME,
    LOCK,
    PICKUP,
    ITEM_TRANSFER;

    public String wire() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  /** Why it was refused. {@code CANCELLED} is a refusal observed without its rule. */
  public enum Reason {
    CLAIM,
    REGION,
    PVP_OFF_HERE,
    ATTACKER_PVP_OFF,
    VICTIM_PVP_OFF,
    OTHERS_PET,
    LOCKED,
    CANCELLED;

    public String wire() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  /** The land whose rule refused it; {@code NONE} when the rule is not land (PvP, pets, locks). */
  public enum Land {
    TOWN,
    CAMP,
    REGION,
    NONE,
    UNKNOWN;

    public String wire() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  /** One aggregation key. */
  public record Key(Act act, Reason reason, Land land) {}

  private final GameMetrics.Counter counter;

  public ProtectionDenials(GameMetrics metrics) {
    this.counter =
        metrics.counter(
            METRIC,
            "Protection refusals by action, reason and land kind.",
            List.of("action", "reason", "land"));
  }

  /** Counts one refusal. */
  public void record(Act act, Reason reason, Land land) {
    counter.increment(act.wire(), reason.wire(), land.wire());
  }

  /** The running total of every key refused at least once. */
  public Map<Key, Long> totals() {
    var totals = new HashMap<Key, Long>();
    counter
        .values()
        .forEach((labels, count) ->
            totals.put(
                new Key(
                    Act.valueOf(labels.get(0).toUpperCase(Locale.ROOT)),
                    Reason.valueOf(labels.get(1).toUpperCase(Locale.ROOT)),
                    Land.valueOf(labels.get(2).toUpperCase(Locale.ROOT))),
                count));
    return Map.copyOf(totals);
  }

  /** Counts one refusal through the published service, when the plugin publishes one. */
  public static void record(Services services, Act act, Reason reason, Land land) {
    services.find(ProtectionDenials.class).ifPresent(denials -> denials.record(act, reason, land));
  }
}
