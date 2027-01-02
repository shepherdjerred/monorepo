package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.sndbots.app.battle.Order;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Army;
import com.shepherdjerred.thestorm.war.domain.Commander;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Deployment;
import com.shepherdjerred.thestorm.war.domain.Headcount;
import com.shepherdjerred.thestorm.war.domain.Scene;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Task;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Stream;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Wolf;
import org.jspecify.annotations.Nullable;

/** One demo war: the rules, both armies' automatons and the players fighting beside them. */
final class DemoWar {

  /** How often the rules move on. */
  static final double STEP_SECONDS = 0.25;

  private static final int STEPS_PER_BORDERS = 2;
  private static final int STEPS_PER_BEASTS = 2;
  private static final int STEPS_PER_REPORT = 40;
  private static final double WATCH_HEIGHT = 30;

  private final Setup setup;
  private final War war;
  private final BattleBots.Battle battle;
  private final Battlefield field;
  private final Soldiers soldiers;
  private final Recruits recruits;
  private final Voices voices;
  private final Map<Side, Commander> commanders = new EnumMap<>(Side.class);
  private final WarDisplay display;
  private final Arsenal arsenal;
  private final Map<Side, Location> goals = new EnumMap<>(Side.class);
  private final WarLog log;
  private int step;
  private boolean closed;

  DemoWar(Setup setup) {
    this.setup = setup;
    field = new Battlefield(setup);
    var squads = setup.automatons().squads();
    for (var side : Side.values()) commanders.put(side, new Commander(side, field::walk, squads));
    var size = setup.forces().size();
    var cap = Army.liveCap(size);
    war =
        new War(
            field.conquest(),
            new Army(setup.forces().of(Side.ATTACKERS), cap),
            new Army(setup.forces().of(Side.DEFENDERS), cap),
            setup.config().rules().length().seconds(size));
    display = new WarDisplay(setup.context().hud());
    battle = setup.bots().open(setup.site().survey());
    soldiers = new Soldiers(setup, battle);
    recruits = new Recruits(setup);
    voices = new Voices(soldiers, recruits);
    arsenal = new Arsenal(setup, new Roll(), battle);
    log = new WarLog(setup.context().logger(), war, battle, arsenal);
    var ready = false;
    try {
      raise(cap);
      ready = true;
    } finally {
      // Nobody gets to close a war that never began.
      if (!ready) battle.close();
    }
  }

  /** Raises both armies, {@code cap} bodies each, or only the attackers' in a drill. */
  private void raise(int cap) {
    for (var n = 0; n < cap; n++) {
      enlist(Side.ATTACKERS, n);
      if (!setup.forces().drill()) enlist(Side.DEFENDERS, n);
    }
    if (!setup.forces().drill()) fortify();
  }

  private void enlist(Side side, int number) {
    var soldier = soldiers.enlist(side, number);
    commander(side).enlist(soldier.id(), soldier.hands().bow().isPresent());
  }

  private Commander commander(Side side) {
    return Optional.ofNullable(commanders.get(side)).orElseThrow();
  }

  /** Gives the defenders their turrets, in chunks of their own picked at random. */
  private void fortify() {
    var tiles = new ArrayList<>(war.conquest().tiles());
    var random = setup.context().random();
    var wanted = setup.config().arms().turret().fielded().defenders();
    while (arsenal.turrets().count(Side.DEFENDERS) < wanted && !tiles.isEmpty()) {
      var spots = field.posts(tiles.remove(random.nextInt(tiles.size())));
      if (spots.isEmpty()) continue;
      arsenal.turrets().place(Side.DEFENDERS, field.location(spots.getLast()).getBlock());
    }
  }

  Arsenal arsenal() {
    return arsenal;
  }

  /** Who is fighting, for the weapons. */
  private final class Roll implements Ranks {

    @Override
    public List<LivingEntity> of(Side side) {
      var fighters = new ArrayList<LivingEntity>(arsenal.beasts().of(side));
      fighters.addAll(soldiers.of(side));
      fighters.addAll(recruits.of(side));
      return fighters;
    }

    @Override
    public boolean played(UUID fighter) {
      return recruits.has(fighter);
    }

    @Override
    public Optional<Side> side(UUID fighter) {
      return DemoWar.this.side(fighter);
    }
  }

  War war() {
    return war;
  }

  World world() {
    return setup.world();
  }

  /** Adds {@code player} to {@code side}, or as a spectator when it is null. */
  void join(Player player, @Nullable Side side) {
    var recruit = recruits.add(player, side);
    display.show(player);
    if (side == null) {
      var bases = setup.config().demo().bases();
      var from = field.location(bases.attackers()).toVector();
      var middle = from.add(field.location(bases.defenders()).toVector()).multiply(0.5);
      player.teleport(middle.toLocation(setup.world()).add(0, WATCH_HEIGHT, 0));
      player.setGameMode(GameMode.SPECTATOR);
      return;
    }
    battle.join(player.getUniqueId(), side.key());
    recruits.muster(recruit, side, field.muster(war.conquest(), side, standing()));
  }

  /** Takes {@code player} out of the war and gives them back what they came with. */
  void leave(Player player) {
    recruits
        .remove(player)
        .ifPresent(recruit -> {
          battle.leave(player.getUniqueId());
          arsenal.beasts().dismiss(player);
          display.hide(player);
          recruit.goHome();
        });
  }

  boolean has(UUID fighter) {
    return soldiers.has(fighter) || recruits.has(fighter);
  }

  /** The side {@code entity} fights for, or that fired it. */
  Optional<Side> side(Entity entity) {
    var marked = setup.kits().tags().side(entity);
    if (marked.isPresent()) return marked;
    if (entity instanceof Projectile shot) {
      return shot.getShooter() instanceof Entity shooter
          ? side(shooter.getUniqueId())
          : Optional.empty();
    }
    return side(entity.getUniqueId());
  }

  /** The side of a fighter: a player, an automaton or a creature. */
  Optional<Side> side(UUID fighter) {
    return soldiers
        .side(fighter)
        .or(() -> recruits.side(fighter))
        .or(() -> arsenal.beasts().side(fighter));
  }

  boolean automaton(UUID fighter) {
    return soldiers.has(fighter);
  }

  void fall(Player player) {
    recruits.fall(player);
  }

  /** Moves the war on by {@link #STEP_SECONDS}; says how it ended, if it has. */
  Optional<War.Ending> step() {
    step++;
    soldiers.bury(war, arsenal, STEP_SECONDS);
    var standing = standing();
    announce(war.advance(standing, STEP_SECONDS));
    var ending = war.ending();
    if (ending.isPresent()) return ending;
    var conquest = war.conquest();
    soldiers.reinforce(
        war, (side, bot) -> field.muster(conquest, side, standing, commander(side).rally(bot)));
    recruits.reinforce(
        STEP_SECONDS,
        (side, player) -> field.rejoin(conquest, side, standing, commander(side).rally(player)));
    fight(standing);
    order(Side.ATTACKERS, standing);
    order(Side.DEFENDERS, standing);
    show(standing);
    if (step % STEPS_PER_REPORT == 0) report();
    return Optional.empty();
  }

  /** Moves the sappers, turrets and creatures on. */
  private void fight(Map<Tile, Headcount> standing) {
    soldiers.work(war, arsenal, STEP_SECONDS);
    battle.avoid(arsenal.blasts().dangers(setup.world()));
    arsenal.turrets().step(STEP_SECONDS);
    if (setup.forces().drill()) return;
    for (var side : Side.values()) {
      arsenal.beasts().reinforce(side, STEP_SECONDS, field.muster(war.conquest(), side, standing));
    }
    if (step % STEPS_PER_BEASTS == 0) arsenal.beasts().step(goals);
  }

  /** How many of each side stand in each chunk; golems count, wolves and turrets do not. */
  private Map<Tile, Headcount> standing() {
    var standing = new HashMap<Tile, Headcount>();
    var ranks = new Roll();
    for (var side : Side.values()) {
      for (var fighter : ranks.of(side)) {
        if (fighter instanceof Wolf) continue;
        var at = requireNonNull(fighter.getLocation());
        standing.compute(
            Tile.at(at.getBlockX(), at.getBlockZ()),
            (ignored, count) -> (count == null ? Headcount.NOBODY : count).plus(side));
      }
    }
    return standing;
  }

  private void announce(List<Conquest.Capture> taken) {
    for (var capture : taken) {
      var conquest = war.conquest();
      arsenal.turrets().taken(capture.tile(), capture.by());
      log.taken(capture.by());
      var held = String.valueOf(conquest.held(Side.ATTACKERS));
      var needed = String.valueOf(conquest.needed());
      tell(
          capture.by() == Side.ATTACKERS
              ? WarCopy.captured(held, needed)
              : WarCopy.retaken(held, needed));
    }
  }

  private void order(Side side, Map<Tile, Headcount> standing) {
    if (war.army(side).live() == 0) return;
    var players = recruits.spots(side);
    var tiles = new LinkedHashMap<UUID, Tile>();
    players.forEach((player, at) ->
        war.conquest().nearest(tile(at)).ifPresent(tile -> tiles.put(player, tile)));
    var scene = new Scene(war, standing, soldiers.tiles(side), tiles);
    var plan = commander(side).plan(scene, STEP_SECONDS);
    voices.pass(side, plan, scene, STEP_SECONDS);
    var orders =
        Stream.concat(
                plan.tasks().stream().map(task -> order(side, task, players)),
                plan.posts().stream().map(post -> order(side, post, players.values())))
            .toList();
    if (orders.isEmpty()) return;
    goals.put(side, field.location(field.posts(goal(orders)).getFirst()));
    battle.orders(side.key(), orders);
    log.orders(side, orders, standing);
  }

  private Order order(Side side, Deployment.Post post, Collection<Spot> players) {
    return new Order(
        ground(side, post.tile()),
        post.bots(),
        post.assault(),
        players.stream().filter(at -> tile(at).equals(post.tile())).findFirst());
  }

  private Order order(Side side, Task task, Map<UUID, Spot> players) {
    var leader = task.order().leader();
    var beside =
        leader
            .map(players::get)
            .or(() -> task.facing().map(target -> field.edge(task.tile(), target)));
    return new Order(
        ground(side, task.tile()),
        new Order.Troops(task.bots().size(), task.bots(), leader),
        task.assault(war.conquest(), side),
        beside);
  }

  private Order.Ground ground(Side side, Tile tile) {
    return new Order.Ground(Battlefield.cell(tile), field.watch(war.conquest(), tile, side));
  }

  /** Where a side's creatures head: the first chunk it is taking, or else its first order. */
  private static Tile goal(List<Order> orders) {
    return Battlefield.tile(
        orders.stream().filter(Order::assault).findFirst().orElseGet(orders::getFirst).cell());
  }

  private static Tile tile(Spot at) {
    return Tile.at((int) Math.floor(at.x()), (int) Math.floor(at.z()));
  }

  private void show(Map<Tile, Headcount> standing) {
    display.update(war);
    for (var recruit : recruits.all()) {
      var side = recruit.side();
      if (side != null && !recruit.down()) {
        display.underfoot(recruit.player(), side, war, standing);
      }
      if (step % STEPS_PER_BORDERS == 0) display.borders(recruit.player(), war);
    }
  }

  void tell(String text) {
    recruits.tell(text);
  }

  /** Logs how the war stands, for whoever is tuning it. */
  void report() {
    log.write();
  }

  void close() {
    if (closed) return;
    closed = true;
    // Whatever goes wrong with one, the rest still goes.
    try {
      dismiss(recruits.all().iterator());
    } finally {
      try {
        arsenal.beasts().clear();
      } finally {
        battle.close();
      }
    }
  }

  private void dismiss(Iterator<Recruit> recruits) {
    if (!recruits.hasNext()) return;
    try {
      leave(recruits.next().player());
    } finally {
      dismiss(recruits);
    }
  }
}
