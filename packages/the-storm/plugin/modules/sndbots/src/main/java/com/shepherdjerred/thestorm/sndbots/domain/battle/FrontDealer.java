package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotKind;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamBrain;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * Deals a side's orders as positions in the chunks they name. Most bots sent to take a chunk stand
 * in it, and every third one hunts the enemy from there, so an even standoff inside a chunk does
 * not last. An order that names its bots is carried out by those and no others, and when it names a
 * leader they go along with that player instead of standing anywhere. Orders arrive on the main
 * thread and are read on the think workers.
 */
public final class FrontDealer implements SlotDealer {

  /** One in this many of an assault's bots hunts instead of standing its ground. */
  static final int HUNTER_EVERY = 3;

  private final Map<Cell, List<Vec3>> posts;
  private final Function<UUID, CombatantId> ids;
  private final Map<TeamId, List<Told>> orders = new ConcurrentHashMap<>();

  /**
   * @param posts where bots may stand in each chunk
   * @param ids who the bots and leaders that orders name are; asked on the main thread only
   */
  public FrontDealer(Map<Cell, List<Vec3>> posts, Function<UUID, CombatantId> ids) {
    this.posts = Map.copyOf(posts);
    this.ids = ids;
  }

  /** An order, and the bots and the leader it names. */
  private record Told(Order order, List<CombatantId> bots, Optional<CombatantId> leader) {}

  /** Replaces {@code side}'s orders, most important first; each must name ground with posts. */
  public void orders(TeamId side, List<Order> next) {
    for (var order : next) {
      if (!posts.containsKey(order.cell())) {
        throw new IllegalArgumentException("nobody can stand in " + order.cell());
      }
    }
    orders.put(
        side,
        next.stream()
            .map(order -> {
              var troops = order.troops();
              return new Told(
                  order, troops.named().stream().map(ids).toList(), troops.leader().map(ids));
            })
            .toList());
  }

  @Override
  public List<Slot> deal(
      Blackboard board, TeamBrain.TeamSituation situation, List<CombatantView> alive) {
    var wanted = orders.getOrDefault(board.team(), List.of());
    if (wanted.isEmpty()) return muster(alive);
    var used = new HashMap<Cell, Integer>();
    var slots = named(wanted, alive, used);
    var any = wanted.stream().filter(told -> told.bots().isEmpty()).map(Told::order).toList();
    for (var order : any) {
      for (var n = 0; n < order.bots() && slots.size() < alive.size(); n++) {
        slots.add(slot(order, used));
      }
    }
    for (var n = 0; slots.size() < alive.size(); n++) {
      slots.add(slot(wanted.get(n % wanted.size()).order(), used));
    }
    return slots;
  }

  /** A slot of its own for each of {@code alive} that an order names, in the first that does. */
  private List<Slot> named(List<Told> wanted, List<CombatantView> alive, Map<Cell, Integer> used) {
    var slots = new ArrayList<Slot>();
    var waiting =
        alive.stream().map(CombatantView::id).collect(Collectors.toCollection(HashSet::new));
    for (var told : wanted) {
      for (var bot : told.bots()) {
        if (told.leader().isPresent()) {
          if (waiting.remove(bot)) slots.add(follow(told, bot));
          continue;
        }
        // The fallen keep their places, so the others do not all shift round when one drops.
        var index = used.merge(told.order().cell(), 1, Integer::sum) - 1;
        if (waiting.remove(bot)) slots.add(slot(told.order(), index, Optional.of(bot)));
      }
    }
    return slots;
  }

  /** A slot for {@code bot} that goes wherever the leader of {@code told} does. */
  private static Slot follow(Told told, CombatantId bot) {
    var watch = told.order().watch();
    var towards = new Vec3(watch.x(), watch.y(), watch.z());
    return new Slot(
        Slot.ownKey(bot, Slot.supportKey(told.leader().orElseThrow(), 0)),
        SlotKind.ESCORT,
        Role.ESCORT,
        told.order().beside().map(at -> new Vec3(at.x(), at.y(), at.z())).orElse(towards),
        towards,
        -1,
        -1,
        Optional.empty(),
        0);
  }

  private Slot slot(Order order, Map<Cell, Integer> used) {
    return slot(order, used.merge(order.cell(), 1, Integer::sum) - 1, Optional.empty());
  }

  private Slot slot(Order order, int index, Optional<CombatantId> owner) {
    var ground = ground(order);
    var watch = new Vec3(order.watch().x(), order.watch().y(), order.watch().z());
    var position = "cell-" + order.cell().x() + "." + order.cell().z() + "-" + index;
    return stand(
        owner.map(bot -> Slot.ownKey(bot, position)).orElse(position),
        kind(order, index),
        ground.get(index % ground.size()),
        watch);
  }

  /** The chunk's posts, the nearest first when the order is to keep close to something. */
  private List<Vec3> ground(Order order) {
    var ground = posts.getOrDefault(order.cell(), List.of());
    if (order.beside().isEmpty()) return ground;
    var beside = order.beside().orElseThrow();
    var at = new Vec3(beside.x(), beside.y(), beside.z());
    return ground.stream().sorted(Comparator.comparingDouble(at::distanceSquared)).toList();
  }

  private static SlotKind kind(Order order, int index) {
    if (!order.assault()) return SlotKind.ANCHOR;
    return index % HUNTER_EVERY == HUNTER_EVERY - 1 ? SlotKind.SWEEP : SlotKind.LANE;
  }

  /** With nothing ordered yet, everyone stays where they stand. */
  private static List<Slot> muster(List<CombatantView> alive) {
    return alive.stream()
        .map(bot -> stand("muster-" + bot.id().value(), SlotKind.ANCHOR, bot.pos(), bot.pos()))
        .toList();
  }

  private static Slot stand(String key, SlotKind kind, Vec3 at, Vec3 watch) {
    return new Slot(key, kind, kind.role(), at, watch, -1, -1, Optional.empty(), 0);
  }
}
