package com.shepherdjerred.thestorm.arena.domain.duel;

import static java.util.Objects.requireNonNull;

import java.util.Collections;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** One hosted match. The roster locks once both teams are full and accept the current rules. */
public final class Duel {
  public enum Size {
    ONE(1),
    TWO(2);

    private final int playersPerTeam;

    Size(int playersPerTeam) {
      this.playersPerTeam = playersPerTeam;
    }

    public int playersPerTeam() {
      return playersPerTeam;
    }
  }

  public enum Gear {
    BYO,
    FAIR,
    CUSTOM
  }

  public enum Team {
    RED,
    BLUE;

    Team other() {
      return this == RED ? BLUE : RED;
    }
  }

  public enum Visibility {
    PUBLIC,
    PRIVATE
  }

  public enum Phase {
    LOBBY,
    PREPARING,
    COUNTDOWN,
    FIGHTING,
    FINISHED
  }

  private final UUID host;
  private final Map<UUID, Team> players = new LinkedHashMap<>();
  private final Set<UUID> invited = new HashSet<>();
  private final Set<UUID> ready = new HashSet<>();
  private final Map<UUID, Integer> lives = new HashMap<>();
  private final Set<UUID> awaitingRespawn = new HashSet<>();
  private final Map<Team, Integer> scores = new EnumMap<>(Team.class);
  private DuelRules rules;
  private Phase phase = Phase.LOBBY;
  private Optional<Team> winner = Optional.empty();
  private int round = 1;
  private int draws;

  public Duel(UUID host, Size size, Gear gear) {
    this(host, DuelRules.defaults(size, gear));
  }

  public Duel(UUID host, DuelRules rules) {
    this.host = host;
    this.rules = rules;
    players.put(host, Team.RED);
  }

  public UUID host() {
    return host;
  }

  public boolean contains(UUID player) {
    return players.containsKey(player);
  }

  public Size size() {
    return rules.size();
  }

  public Gear gear() {
    return rules.gear();
  }

  public DuelRules rules() {
    return rules;
  }

  public Phase phase() {
    return phase;
  }

  /** Remaining players in join order, safe to iterate while removing or restoring them. */
  public Map<UUID, Team> players() {
    return Collections.unmodifiableMap(new LinkedHashMap<>(players));
  }

  public Optional<Team> winner() {
    return winner;
  }

  public int score(Team team) {
    return scores.getOrDefault(team, 0);
  }

  public int round() {
    return round;
  }

  /** A size change must fit both existing teams. Going private keeps everyone already seated. */
  public boolean configure(DuelRules next) {
    if (phase != Phase.LOBBY) {
      return false;
    }
    for (var team : Team.values()) {
      if (Collections.frequency(players.values(), team) > next.size().playersPerTeam()) {
        return false;
      }
    }
    if (!rules.equals(next)) {
      rules = next;
      ready.clear();
    }
    return true;
  }

  public boolean invite(UUID player) {
    return phase == Phase.LOBBY && !contains(player) && invited.add(player);
  }

  public boolean invited(UUID player) {
    return invited.contains(player);
  }

  public boolean join(UUID player, Team team) {
    if (phase != Phase.LOBBY
        || players.get(player) == team
        || (rules.visibility() == Visibility.PRIVATE && !contains(player) && !invited(player))
        || Collections.frequency(players.values(), team) >= size().playersPerTeam()) {
      return false;
    }
    players.put(player, team);
    ready.clear();
    return true;
  }

  /** Returns true only when this player completed a full, ready roster. */
  public boolean ready(UUID player) {
    if (phase != Phase.LOBBY || !contains(player) || !ready.add(player)) {
      return false;
    }
    if (ready.size() != 2 * size().playersPerTeam()) {
      return false;
    }
    phase = Phase.PREPARING;
    return true;
  }

  public boolean unready(UUID player) {
    return phase == Phase.LOBBY && ready.remove(player);
  }

  public boolean isReady(UUID player) {
    return ready.contains(player);
  }

  /** First round only, after all snapshots and teleports have succeeded. */
  public void countdown() {
    if (phase == Phase.PREPARING) {
      resetLives();
    }
  }

  private void resetLives() {
    phase = Phase.COUNTDOWN;
    awaitingRespawn.clear();
    players.keySet().forEach(player -> lives.put(player, rules.lives()));
  }

  public void fight() {
    if (phase == Phase.COUNTDOWN) {
      phase = Phase.FIGHTING;
    }
  }

  public int lives(UUID player) {
    return lives.getOrDefault(player, 0);
  }

  public boolean alive(UUID player) {
    return phase == Phase.FIGHTING && lives(player) > 0 && !awaitingRespawn.contains(player);
  }

  public boolean canHit(UUID attacker, UUID victim) {
    return !attacker.equals(victim)
        && alive(attacker)
        && alive(victim)
        && (rules.friendlyFire() || players.get(attacker) != players.get(victim));
  }

  /** Eliminated fighters remain enrolled for the next round. Pending respawns still count. */
  public void defeat(UUID player) {
    if (!alive(player)) {
      return;
    }
    var remaining = lives(player) - 1;
    lives.put(player, remaining);
    if (remaining > 0) {
      awaitingRespawn.add(player);
    } else {
      checkRound(requireNonNull(players.get(player)));
    }
  }

  public boolean respawn(UUID player) {
    return phase == Phase.FIGHTING && awaitingRespawn.remove(player);
  }

  /** A player can leave the celebration early without changing the outcome. */
  public void release(UUID player) {
    if (phase != Phase.FINISHED) throw new IllegalStateException("match still in progress");
    players.remove(player);
    lives.remove(player);
    awaitingRespawn.remove(player);
  }

  /** A departure forfeits all further rounds. An empty team forfeits the whole match. */
  public boolean leave(UUID player) {
    if (phase == Phase.FINISHED) return false;
    var team = players.remove(player);
    if (team == null) {
      return false;
    }
    ready.clear();
    lives.remove(player);
    awaitingRespawn.remove(player);
    if (phase == Phase.PREPARING || (phase == Phase.LOBBY && host.equals(player))) {
      cancel();
    } else if (phase == Phase.COUNTDOWN || phase == Phase.FIGHTING) {
      if (!players.containsValue(team)) {
        winner = Optional.of(team.other());
        phase = Phase.FINISHED;
      } else if (phase == Phase.FIGHTING) {
        checkRound(team);
      }
    }
    return true;
  }

  private void checkRound(Team team) {
    for (var entry : players.entrySet()) {
      if (entry.getValue() == team && lives(entry.getKey()) > 0) {
        return;
      }
    }
    var victor = team.other();
    draws = 0;
    if (scores.merge(victor, 1, Integer::sum) == rules.wins()) {
      winner = Optional.of(victor);
      phase = Phase.FINISHED;
    } else {
      round++;
      resetLives();
    }
  }

  /** A timed out round awards no point. Three draws in a row end the match. */
  public void timeout() {
    if (phase != Phase.FIGHTING) {
      return;
    }
    draws++;
    if (draws == 3) {
      cancel();
    } else {
      round++;
      resetLives();
    }
  }

  /** Failed preparation or shutdown. Keep the remaining roster for restoration. */
  public void cancel() {
    phase = Phase.FINISHED;
  }
}
