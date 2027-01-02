package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Callouts;
import com.shepherdjerred.thestorm.war.domain.Commander;
import com.shepherdjerred.thestorm.war.domain.Deployment;
import com.shepherdjerred.thestorm.war.domain.Scene;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Task;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Both sides' orders. A side's squads are told what to do by its {@link Commander}, as on a server;
 * a lone side is only told how many to send where, to see what squads are worth.
 */
final class Headquarters {

  private static final int STEPS_PER_LONE_ORDERS = 8;

  private final WarLab.Ground ground;
  private final War war;
  private final Map<Side, Commander> commanders = new EnumMap<>(Side.class);
  private final Map<Side, Deployment> lone = new EnumMap<>(Side.class);
  private final Callouts callouts = new Callouts();
  private Set<UUID> led = Set.of();
  private int calls;
  private final Map<Side, Observer> observers = new EnumMap<>(Side.class);

  Headquarters(WarLab.Ground ground, War war, Set<Side> lone) {
    this.ground = ground;
    this.war = war;
    for (var side : Side.values()) {
      if (lone.contains(side)) {
        this.lone.put(side, new Deployment(side, ground::walk));
      } else {
        var squads = ground.rules().automatons().squads();
        commanders.put(side, new Commander(side, ground::walk, squads));
        observers.put(side, new Observer(side, squads));
      }
    }
  }

  void enlist(UUID bot, Side side, boolean archer) {
    Optional.ofNullable(commanders.get(side)).ifPresent(chief -> chief.enlist(bot, archer));
  }

  /** Where {@code bot}'s squad gathers, if it has one. */
  Optional<Tile> rally(Side side, UUID bot) {
    return Optional.ofNullable(commanders.get(side)).flatMap(chief -> chief.rally(bot));
  }

  /** The automatons whom players have led since the last orders. */
  Set<UUID> led() {
    return led;
  }

  /** How much has been called out to players. */
  int calls() {
    return calls;
  }

  Teamwork teamwork() {
    return Teamwork.of(observers.values());
  }

  /** What {@code side} is to do from {@code step} on, when it is told anything then. */
  Optional<List<Order>> orders(Side side, Scene scene, int step) {
    var alone = lone.get(side);
    if (alone != null) {
      if (step % STEPS_PER_LONE_ORDERS != 1) return Optional.empty();
      var posts = alone.plan(war.conquest(), scene.standing(), scene.bots().size());
      return Optional.of(posts.stream().map(post -> order(side, post)).toList());
    }
    var plan =
        Optional.ofNullable(commanders.get(side)).orElseThrow().plan(scene, WarLab.STEP_SECONDS);
    if (side == Guest.SIDE) {
      led =
          plan.tasks().stream()
              .filter(task -> task.order().leader().isPresent())
              .flatMap(task -> task.bots().stream())
              .collect(Collectors.toUnmodifiableSet());
      calls += callouts.listen(plan, scene, WarLab.STEP_SECONDS).size();
    }
    Optional.ofNullable(observers.get(side))
        .orElseThrow()
        .watch(plan, scene, step * WarLab.STEP_SECONDS);
    return Optional.of(
        Stream.concat(
                plan.tasks().stream().map(task -> order(side, task)),
                plan.posts().stream().map(post -> order(side, post)))
            .toList());
  }

  private Order order(Side side, Deployment.Post post) {
    return new Order(to(side, post.tile()), post.bots(), post.assault(), Optional.empty());
  }

  private Order order(Side side, Task task) {
    return new Order(
        to(side, task.tile()),
        new Order.Troops(task.bots().size(), task.bots(), task.order().leader()),
        task.assault(war.conquest(), side),
        task.facing().map(target -> nearest(task.tile(), target)));
  }

  /** The post in {@code tile} nearest the middle of {@code target}. */
  private Spot nearest(Tile tile, Tile target) {
    var x = target.minBlockX() + 8;
    var z = target.minBlockZ() + 8;
    return ground.posts(tile).stream()
        .min(Comparator.comparingDouble(spot -> Math.hypot(spot.x() - x, spot.z() - z)))
        .orElseThrow();
  }

  /** {@code tile}, watching the nearest enemy ground from there, or the enemy's base. */
  private Order.Ground to(Side side, Tile tile) {
    var watch =
        tile.neighbours().stream()
            .filter(next -> war.conquest().holds(side.other(), next))
            .map(next -> ground.posts(next).getFirst())
            .findFirst()
            .orElseGet(() ->
                Optional.ofNullable(ground.town().field().bases().get(side.other().key()))
                    .orElseThrow());
    return new Order.Ground(new Cell(tile.x(), tile.z()), watch);
  }
}
