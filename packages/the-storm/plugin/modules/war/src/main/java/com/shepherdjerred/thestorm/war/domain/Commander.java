package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Tells one side's squads what to do. It sends two where the enemy is weakest, keeps one back for
 * ground that has just been lost when it has the squads for that, and lets a squad carry on with
 * what it is doing unless something else is clearly better. Against nobody at all it spreads them
 * out instead ({@link Deployment}).
 */
public final class Commander {

  /** How many deaths a chunk nobody could get to counts for. */
  private static final double UNREACHED = 6;

  private static final double JUST_LOST_SECONDS = 15;
  private static final double SPREAD_SECONDS = 2;

  private final Side side;
  private final Roads roads;
  private final Rosters rosters;
  private final Deployment deployment;
  private final Danger danger = new Danger();
  private final Map<Tile, Double> lost = new HashMap<>();
  private Set<Tile> held = Set.of();
  private List<Deployment.Post> posts = List.of();
  private double spread;

  public Commander(Side side, Roads roads, WarConfig.Squads rules) {
    this.side = side;
    this.roads = roads;
    rosters = new Rosters(roads, rules);
    deployment = new Deployment(side, roads);
  }

  /**
   * What a side does now: each squad's tasks, or, when nobody is against it, numbers of automatons
   * for each chunk, whichever they are.
   *
   * @param tasks what each squad does
   * @param posts how many go where, when there are no squads
   * @param causes why each squad has the order it has
   */
  public record Plan(List<Task> tasks, List<Deployment.Post> posts, Map<Integer, Cause> causes) {}

  /** Adds an automaton to the side, before the war starts. */
  public void enlist(UUID bot, boolean archer) {
    rosters.enlist(bot, archer);
  }

  /** Where the squad of {@code bot} is coming together, for it to join them there. */
  public Optional<Tile> rally(UUID bot) {
    return rosters.squads().stream()
        .filter(squad -> squad.roster().contains(bot))
        .findFirst()
        .flatMap(Squad::rally);
  }

  /** What to do now, {@code seconds} after it was last asked. */
  public Plan plan(Scene scene, double seconds) {
    danger.watch(scene, side.other(), seconds);
    mourn(scene.conquest(), seconds);
    if (!scene.fielded(side.other())) return new Plan(List.of(), spread(scene, seconds), Map.of());
    rosters.update(scene, scene.war().army(side));
    var prospects =
        new Prospects(side, new Prospects.Ways(roads, danger), scene, Set.copyOf(lost.keySet()));
    for (var squad : rosters.squads()) advance(squad, scene, seconds);
    for (var squad : rosters.squads()) review(squad, scene, prospects);
    for (var squad : rosters.squads()) unstick(squad, scene);
    for (var squad : new Dispatch(side, rosters.squads(), prospects, scene).run()) {
      pullBack(squad, scene, prospects, squad.why());
    }
    for (var squad : rosters.squads()) {
      if (!squad.does(Job.HOLD)) continue;
      squad.hold(prospects.attacked(squad.aim().orElseThrow().tile()), seconds);
    }
    for (var squad : rosters.squads()) spread(squad, scene, prospects);
    var tasks = new ArrayList<>(company(scene));
    for (var squad : rosters.squads()) tasks.addAll(squad.tasks(scene));
    return new Plan(
        tasks,
        List.of(),
        rosters.squads().stream().collect(Collectors.toUnmodifiableMap(Squad::id, Squad::why)));
  }

  private List<Deployment.Post> spread(Scene scene, double seconds) {
    spread -= seconds;
    if (spread <= 0) {
      spread = SPREAD_SECONDS;
      posts =
          deployment.plan(scene.conquest(), scene.standing(), scene.bots().size(), scene.players());
    }
    return posts;
  }

  /** Keeps track of which chunks the side has just lost. */
  private void mourn(Conquest conquest, double seconds) {
    lost.replaceAll((tile, left) -> left - seconds);
    for (var tile : held) {
      if (!conquest.holds(side, tile)) lost.put(tile, JUST_LOST_SECONDS);
    }
    lost.entrySet()
        .removeIf(entry -> entry.getValue() <= 0 || conquest.holds(side, entry.getKey()));
    held =
        conquest.tiles().stream()
            .filter(tile -> conquest.holds(side, tile))
            .collect(Collectors.toUnmodifiableSet());
  }

  private void advance(Squad squad, Scene scene, double seconds) {
    if (squad.aim().filter(aim -> aim.job() == Job.TAKE).isEmpty()) return;
    squad.advance(scene, comrades(squad), seconds);
  }

  /** Whether another squad is still gathering for the chunk {@code squad} is to take. */
  private boolean comrades(Squad squad) {
    var target = squad.aim().map(Aim::tile);
    return others(squad)
        .anyMatch(other -> other.gathering() && other.aim().map(Aim::tile).equals(target));
  }

  private Stream<Squad> others(Squad squad) {
    return rosters.squads().stream().filter(other -> !other.equals(squad));
  }

  /** Ends orders that are done, and pulls back squads that have lost too many. */
  private void review(Squad squad, Scene scene, Prospects prospects) {
    if (squad.aim().isEmpty()) return;
    var aim = squad.aim().orElseThrow();
    var bots = squad.living(scene).size();
    var over = over(squad, aim, scene, prospects);
    over.ifPresent(squad::release);
    if (squad.beaten() || (squad.broken(bots) && overrun(aim, bots, prospects))) {
      pullBack(squad, scene, prospects, Cause.BEATEN);
    } else if (aim.job() == Job.REGROUP && over.isEmpty() && prospects.enemies(aim.tile()) > bots) {
      pullBack(squad, scene, prospects, Cause.CHASED);
    }
  }

  /** Why {@code aim} is over, if it is. */
  private Optional<Cause> over(Squad squad, Aim aim, Scene scene, Prospects prospects) {
    var conquest = scene.conquest();
    return switch (aim.job()) {
      case TAKE -> {
        if (conquest.holds(side, aim.tile())) yield Optional.of(Cause.TAKEN);
        yield conquest.open(side, aim.tile()) ? Optional.empty() : Optional.of(Cause.CLOSED);
      }
      case HOLD -> {
        if (!conquest.holds(side, aim.tile())) yield Optional.of(Cause.LOST);
        var matters = prospects.matters(aim.tile(), rosters.squads().size());
        yield matters ? Optional.empty() : Optional.of(Cause.BEHIND);
      }
      case REGROUP ->
          squad.ready(squad.living(scene).size()) ? Optional.of(Cause.RECOVERED) : Optional.empty();
      case STAY -> throw new IllegalStateException("only escorts stay with players");
    };
  }

  /**
   * Sees to squads that are getting nowhere. One that cannot come together tries again where most
   * of it is, and then joins another; a push that does not get to its chunk is called off.
   */
  private void unstick(Squad squad, Scene scene) {
    if (!squad.does(Job.TAKE)) return;
    if (squad.stalled()) {
      danger.blame(squad.aim().orElseThrow().tile(), UNREACHED);
      squad.release(Cause.STALLED);
    } else if (squad.stranded()) {
      squad.rally().ifPresent(at -> danger.blame(at, UNREACHED));
      if (squad.moved() && rosters.squads().size() > 1) rosters.merge(squad);
      else squad.where(scene).ifPresent(squad::move);
    }
  }

  /** Whether {@code bots} are too few to stay where {@code aim} has them. */
  private static boolean overrun(Aim aim, int bots, Prospects prospects) {
    return aim.job() != Job.REGROUP && prospects.enemies(aim.tile()) > bots;
  }

  private void pullBack(Squad squad, Scene scene, Prospects prospects, Cause cause) {
    var from = squad.where(scene);
    prospects
        .refuge(from)
        .or(() -> entry(from, prospects, scene))
        .ifPresent(tile -> squad.order(new Aim(squad.id(), Job.REGROUP, tile), tile, cause));
  }

  /** Where a side that holds nothing yet gathers: beside the ground it can take first. */
  private Optional<Tile> entry(Optional<Tile> from, Prospects prospects, Scene scene) {
    return scene.conquest().front(side).stream()
        .min(Comparator.comparingDouble(tile -> prospects.walk(from, tile)))
        .flatMap(tile -> prospects.beside(tile, from, Set.of()));
  }

  /** Has squads with nobody in their way go in at once, and to two chunks if there are two. */
  private void spread(Squad squad, Scene scene, Prospects prospects) {
    if (!squad.gathering()) return;
    var tile = squad.aim().orElseThrow().tile();
    if (prospects.enemies(tile) == 0) squad.spread(scene, other(tile, scene, prospects));
  }

  /** Another chunk nobody defends near {@code tile}, for half a squad to take meanwhile. */
  private Optional<Tile> other(Tile tile, Scene scene, Prospects prospects) {
    var busy =
        rosters.squads().stream()
            .flatMap(squad -> squad.aim().stream())
            .map(Aim::tile)
            .collect(Collectors.toUnmodifiableSet());
    return scene.conquest().front(side).stream()
        .filter(next -> !next.equals(tile) && !busy.contains(next) && prospects.enemies(next) == 0)
        .filter(next -> Double.isFinite(prospects.walk(Optional.of(tile), next)))
        .min(Comparator.comparingDouble(next -> prospects.walk(Optional.of(tile), next)));
  }

  /** Has the escorts go along with the side's players, each with one near it. */
  private List<Task> company(Scene scene) {
    var players =
        scene.players().stream()
            .sorted(Comparator.comparingInt(Tile::x).thenComparingInt(Tile::z))
            .toList();
    var tasks = new ArrayList<Task>();
    var spare = new HashSet<>(rosters.escorts());
    for (var n = 0; n < players.size() && !spare.isEmpty(); n++) {
      var tile = players.get(n);
      var bots =
          rosters.escorts().stream()
              .filter(spare::contains)
              .sorted(
                  Comparator.comparingDouble(
                      bot -> prospectiveWalk(Optional.ofNullable(scene.bots().get(bot)), tile)))
              .limit(Math.ceilDiv(spare.size(), players.size() - n))
              .toList();
      bots.forEach(spare::remove);
      tasks.add(new Task(new Aim(-1 - n, Job.STAY, tile), Job.STAY, tile, bots));
    }
    return tasks;
  }

  private double prospectiveWalk(Optional<Tile> from, Tile to) {
    return from.map(start -> roads.walk(start, to)).orElse(Double.POSITIVE_INFINITY);
  }
}
