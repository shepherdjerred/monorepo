package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;

/**
 * The players' own squads: the automatons nearest to each when they turned up, who go wherever that
 * player goes. The squad of a player who falls goes back to wait for them for a while; when the
 * player is back, those nearest to them by then are their squad.
 */
final class Companions {

  /** How long a squad waits for a player who has fallen or left the field. */
  private static final double WAIT_SECONDS = 10;

  /** One player's squad. */
  private static final class Party {
    private final int id;
    private final Set<UUID> bots = new LinkedHashSet<>();
    private Tile at;
    private double away;
    private boolean back;

    private Party(int id, Tile at) {
      this.id = id;
      this.at = at;
    }
  }

  private final Roads roads;
  private final WarConfig.Squads rules;
  private final Map<UUID, Party> parties = new LinkedHashMap<>();
  private int formed;

  Companions(Roads roads, WarConfig.Squads rules) {
    this.roads = roads;
    this.rules = rules;
  }

  /** Notes where the players are now; returns the squads of those who have been gone too long. */
  List<Set<UUID>> follow(Scene scene, double seconds) {
    var free = new ArrayList<Set<UUID>>();
    parties.forEach((player, party) -> {
      var at = scene.players().get(player);
      party.back = at != null && party.away > 0;
      party.away = at == null ? party.away + seconds : 0;
      if (at != null) party.at = at;
      if (party.away >= WAIT_SECONDS) free.add(party.bots);
    });
    parties.values().removeIf(party -> party.away >= WAIT_SECONDS);
    return free;
  }

  /** Whether a player has just turned up, or come back. */
  boolean wanted(Scene scene) {
    return parties.values().stream().anyMatch(party -> party.back)
        || !parties.keySet().containsAll(scene.players().keySet());
  }

  /**
   * Gives every player a squad of those nearest to them. However many players there are, some
   * automatons are left over for the side to send where it wants.
   *
   * @param others who is in no player's squad yet; whoever joins one is taken out
   * @return those let go from other players' squads so that there are enough for everybody
   */
  Set<UUID> gather(Scene scene, Set<UUID> others) {
    for (var player : scene.players().entrySet()) {
      parties.computeIfAbsent(player.getKey(), _ -> new Party(--formed, player.getValue()));
    }
    var bots = others.size() + parties.values().stream().mapToInt(party -> party.bots.size()).sum();
    var spare = bots - Math.min(rules.size() - 1, bots / 2);
    var each = Math.clamp(spare / parties.size(), 1, rules.size());
    var freed = new LinkedHashSet<UUID>();
    for (var party : parties.values()) {
      var kept = party.back ? 0 : each;
      var extra = nearest(scene, party.at, party.bots).stream().skip(kept).toList();
      extra.forEach(party.bots::remove);
      freed.addAll(extra);
    }
    // First, so that somebody's own are the first they get back.
    var open = new LinkedHashSet<>(freed);
    open.addAll(others);
    for (var party : parties.values()) {
      if (!party.bots.isEmpty()) continue;
      party.bots.addAll(nearest(scene, party.at, open).stream().limit(each).toList());
      open.removeAll(party.bots);
    }
    others.retainAll(open);
    freed.retainAll(open);
    return freed;
  }

  /** {@code bots} by how far they have to walk to {@code to}, the fallen last. */
  private List<UUID> nearest(Scene scene, Tile to, Collection<UUID> bots) {
    return bots.stream()
        .sorted(Comparator.comparingDouble(bot -> walk(scene.bots().get(bot), to)))
        .toList();
  }

  private double walk(@Nullable Tile from, Tile to) {
    return from == null ? Double.POSITIVE_INFINITY : roads.walk(from, to);
  }

  /** Strikes off everybody but {@code living}. */
  void close(Set<UUID> living) {
    parties.values().forEach(party -> party.bots.retainAll(living));
  }

  /** Where the squad of {@code fighter} is, a player or one of those with them. */
  Optional<Tile> where(UUID fighter) {
    return parties.entrySet().stream()
        .filter(led -> led.getKey().equals(fighter) || led.getValue().bots.contains(fighter))
        .findFirst()
        .map(led -> led.getValue().at);
  }

  /**
   * Has each squad go along with its player, or wait for them.
   *
   * @param back where those whose player has fallen in a chunk wait, if there is anywhere better
   */
  List<Task> tasks(Function<Tile, Optional<Tile>> back) {
    var tasks = new ArrayList<Task>();
    parties.forEach((player, party) -> {
      if (party.bots.isEmpty()) return;
      var gone = party.away > 0;
      if (gone) back.apply(party.at).ifPresent(tile -> party.at = tile);
      var leader = gone ? Optional.<UUID>empty() : Optional.of(player);
      var aim = new Aim(party.id, Job.STAY, party.at, leader);
      tasks.add(new Task(aim, Job.STAY, party.at, List.copyOf(party.bots)));
    });
    return tasks;
  }
}
