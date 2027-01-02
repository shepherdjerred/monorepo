package com.shepherdjerred.thestorm.arena.domain.duel;

import static java.util.Locale.ROOT;

import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Event;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Fighter;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Point;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport.Round;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/** One ledger per match, independent of the mutable roster and restored inventories. */
public final class DuelTally {
  private static final int MAX_EVENTS = 4000;
  private final InstantSource clock;
  private final Map<UUID, Fighter> fighters = new LinkedHashMap<>();
  private final Map<UUID, Long> alive = new HashMap<>();
  private final Map<UUID, Set<UUID>> attackers = new HashMap<>();
  private final Map<UUID, Integer> streak = new HashMap<>();
  private final Set<UUID> viewers = new HashSet<>();
  private final Set<UUID> present = new HashSet<>();
  private final List<Event> events = new ArrayList<>();
  private final List<Round> rounds = new ArrayList<>();
  private long start;
  private long roundStart;
  private int round;
  private int peak;
  private boolean firstBlood;
  private boolean forfeited;
  private long end;
  private String reason = "";

  public DuelTally(InstantSource clock) {
    this.clock = clock;
  }

  public void roster(Duel game, Function<UUID, String> names) {
    game.players()
        .forEach((id, team) ->
            fighters.put(
                id,
                new Fighter(id, names.apply(id), team.name().toLowerCase(ROOT), new HashMap<>())));
  }

  public void fight(Duel game) {
    roundStart = clock.millis();
    round = game.round();
    if (round == 1) start = roundStart;
    game.players().keySet().forEach(id -> alive.put(id, roundStart));
  }

  public void watch(UUID id) {
    viewers.add(id);
    present.add(id);
    peak = Math.max(peak, present.size());
  }

  public void unwatch(UUID id) {
    present.remove(id);
  }

  public void count(UUID id, String key, double amount) {
    var fighter = fighters.get(id);
    if (fighter != null && reason.isEmpty() && Double.isFinite(amount) && amount > 0)
      fighter.stats().merge(key, amount, Double::sum);
  }

  public void best(UUID id, String key, double value) {
    if (fighters.containsKey(id) && Double.isFinite(value))
      fighters.get(id).stats().merge(key, value, Math::max);
  }

  public record Action(String kind, String item, double value) {}

  public void event(Action action, UUID actor, UUID target, Point at) {
    if (!fighters.containsKey(actor) || !fighters.containsKey(target) || !reason.isEmpty()) return;
    if (events.size() < MAX_EVENTS)
      events.add(
          new Event(
              new DuelReport.Moment(Math.max(0, clock.millis() - start), round, actor, target),
              action,
              at));
    else count(actor, "omittedEvents", 1);
  }

  public void hit(UUID attacker, UUID victim, Action attack, Point at) {
    double damage = attack.value();
    count(victim, "damageTaken", damage);
    if (damage <= 0 || !fighters.containsKey(attacker) || attacker.equals(victim)) return;
    count(attacker, "hits", 1);
    count(attacker, "damageDealt", damage);
    count(attacker, attack.kind(), damage);
    count(attacker, "damage_" + attack.item(), damage);
    attackers.computeIfAbsent(victim, _ -> new HashSet<>()).add(attacker);
    event(new Action("hit", attack.item(), damage), attacker, victim, at);
  }

  private void stopLife(UUID id) {
    var since = alive.remove(id);
    if (since != null) count(id, "aliveMs", (double) (clock.millis() - since));
  }

  public void respawn(UUID id, Point at) {
    alive.put(id, clock.millis());
    count(id, "respawns", 1);
    event(new Action("respawn", "", 0), id, id, at);
  }

  public void death(UUID victim, UUID killer, Point at) {
    stopLife(victim);
    count(victim, "deaths", 1);
    streak.remove(victim);
    var assists = attackers.remove(victim);
    if (fighters.containsKey(killer)
        && !fighters
            .get(killer)
            .team()
            .equals(java.util.Objects.requireNonNull(fighters.get(victim)).team())) {
      count(killer, "kills", 1);
      best(killer, "streak", streak.merge(killer, 1, Integer::sum));
      if (!firstBlood) count(killer, "firstBlood", 1);
      firstBlood = true;
      if (assists != null)
        for (var id : assists) {
          if (!id.equals(killer)
              && java.util.Objects.requireNonNull(fighters.get(id))
                  .team()
                  .equals(fighters.get(killer).team())) count(id, "assists", 1);
        }
    }
    event(new Action("kill", "", 0), killer, victim, at);
  }

  public void leave(UUID id, Point at) {
    stopLife(id);
    event(new Action("leave", "", 0), id, id, at);
    count(id, "departures", 1);
    forfeited = true;
  }

  public void roundEnd(Duel game, String winner, boolean forfeit) {
    if (round == 0 || !reason.isEmpty()) return;
    long now = clock.millis();
    if (rounds.size() < round) {
      rounds.add(new Round(round, winner, Math.max(0, now - roundStart)));
      clutch(game, winner);
      for (var id : List.copyOf(alive.keySet())) stopLife(id);
      attackers.clear();
    }
    if (game.phase() == Duel.Phase.FINISHED) {
      end = now;
      reason = forfeit && forfeited ? "forfeit" : winner.equals("draw") ? "timeout" : "victory";
    }
  }

  private void clutch(Duel game, String winner) {
    if (game.size() == Duel.Size.TWO && alive.size() == 1) {
      var last = alive.keySet().iterator().next();
      if (java.util.Objects.requireNonNull(fighters.get(last)).team().equals(winner))
        count(last, "clutches", 1);
    }
  }

  public Optional<Fighter> leader() {
    return fighters.values().stream()
        .filter(p -> p.stats().containsKey("damageDealt"))
        .max(Comparator.comparingDouble(DuelTally::damageDealt));
  }

  private static double damageDealt(Fighter fighter) {
    return fighter.stats().getOrDefault("damageDealt", 0.0);
  }

  public Optional<DuelReport> report(String court, Duel game) {
    if (reason.isEmpty()) return Optional.empty();
    var rules = game.rules();
    var config =
        Map.of(
            "visibility",
            rules.visibility().name().toLowerCase(ROOT),
            "wins",
            "" + rules.wins(),
            "minutes",
            "" + rules.minutes(),
            "respawn",
            "" + rules.respawnSeconds(),
            "lives",
            "" + rules.lives(),
            "friendlyfire",
            "" + rules.friendlyFire(),
            "regen",
            "" + rules.regeneration(),
            "skills",
            "" + rules.skills(),
            "spells",
            "" + rules.spells(),
            "kitRevision",
            rules.gear() == Duel.Gear.CUSTOM
                ? Integer.toHexString(rules.lobby().custom().hashCode())
                : "1");
    var n = game.size().playersPerTeam();
    var gear = game.gear().name().toLowerCase(ROOT);
    var snapshot =
        fighters.values().stream()
            .map(p -> new Fighter(p.uuid(), p.name(), p.team(), Map.copyOf(p.stats())))
            .toList();
    var venue =
        new DuelReport.Venue(
            court, n + "v" + n, gear, game.gear() == Duel.Gear.FAIR ? rules.kit().id() : gear);
    var score =
        new DuelReport.Score(
            game.score(Duel.Team.RED),
            game.score(Duel.Team.BLUE),
            game.winner().map(t -> t.name().toLowerCase(ROOT)).orElse("draw"),
            reason);
    var result =
        new DuelReport.Outcome(start, Math.max(0, end - start), score, List.copyOf(rounds));
    var roster =
        new DuelReport.Roster(
            game.host(), config, snapshot, new DuelReport.Audience(viewers.size(), peak));
    return Optional.of(new DuelReport(venue, result, roster, List.copyOf(events)));
  }
}
