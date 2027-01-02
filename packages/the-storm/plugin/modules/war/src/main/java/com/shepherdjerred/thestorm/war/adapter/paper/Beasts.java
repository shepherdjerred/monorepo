package com.shepherdjerred.thestorm.war.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.sndbots.app.battle.BattleBots;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.IronGolem;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wolf;
import org.jspecify.annotations.Nullable;

/**
 * The golems and wolves fighting for each side. They go for enemies near them; otherwise they stay
 * with the player who called them, or head where their side is fighting.
 */
final class Beasts {

  private static final double HUNT = 20;
  private static final double HEEL = 6;
  private static final double FOLLOW_RANGE = 48;
  private static final double WOLF_HEALTH = 20;
  private static final double WALK = 1;
  private static final double RUN = 1.3;

  private record Beast(Mob mob, BattleBots.Beast kind, Side side, @Nullable Player owner) {}

  private final WarConfig.Beasts rules;
  private final Ranks ranks;
  private final BattleBots.Battle battle;
  private final Map<UUID, Beast> beasts = new LinkedHashMap<>();
  private final Map<Side, Double> waits = new EnumMap<>(Side.class);

  Beasts(WarConfig.Beasts rules, Ranks ranks, BattleBots.Battle battle) {
    this.rules = rules;
    this.ranks = ranks;
    this.battle = battle;
  }

  Optional<Side> side(UUID id) {
    return Optional.ofNullable(beasts.get(id)).map(Beast::side);
  }

  List<LivingEntity> of(Side side) {
    return beasts.values().stream()
        .filter(beast -> beast.side() == side && living(beast))
        .<LivingEntity>map(Beast::mob)
        .toList();
  }

  private static int number(WarConfig.Pack pack, BattleBots.Beast kind) {
    return kind == BattleBots.Beast.GOLEM ? pack.golems() : pack.wolves();
  }

  private static boolean living(Beast beast) {
    return beast.mob().isValid() && !beast.mob().isDead();
  }

  int count(Side side, BattleBots.Beast kind) {
    return (int)
        beasts.values().stream()
            .filter(beast -> beast.side() == side && beast.kind() == kind && living(beast))
            .count();
  }

  /** Brings a creature in at {@code at}; false when the side already has all it may. */
  boolean call(BattleBots.Beast kind, Side side, Location at, @Nullable Player owner) {
    var most = number(rules.most(), kind);
    if (count(side, kind) >= most) return false;
    var mob =
        switch (kind) {
          case GOLEM -> at.getWorld().spawn(at, IronGolem.class, Beasts::prepare);
          case WOLF -> at.getWorld().spawn(at, Wolf.class, wolf -> wolf(wolf, owner));
        };
    mob.customName(
        Tags.named(
            kind == BattleBots.Beast.GOLEM ? WarCopy.beastGolem() : WarCopy.beastWolf(), side));
    mob.setCustomNameVisible(true);
    beasts.put(mob.getUniqueId(), new Beast(mob, kind, side, owner));
    battle.unleash(mob.getUniqueId(), kind, side.key());
    return true;
  }

  private static void prepare(Mob mob) {
    mob.setPersistent(false);
    set(mob, Attribute.FOLLOW_RANGE, FOLLOW_RANGE);
  }

  private static void wolf(Wolf wolf, @Nullable Player owner) {
    prepare(wolf);
    wolf.setAdult();
    if (owner != null) wolf.setOwner(owner);
    set(wolf, Attribute.MAX_HEALTH, WOLF_HEALTH);
    wolf.setHealth(WOLF_HEALTH);
  }

  private static void set(Mob mob, Attribute attribute, double value) {
    var instance = mob.getAttribute(attribute);
    if (instance == null) throw new IllegalStateException(mob.getType() + " has no " + attribute);
    instance.setBaseValue(value);
  }

  /** Sends the next creature of each army's own once its wait is over. */
  void reinforce(Side side, double seconds, Location from) {
    var wait = waits.getOrDefault(side, 0.0) - seconds;
    waits.put(side, Math.max(0, wait));
    if (wait > 0) return;
    for (var kind : BattleBots.Beast.values()) {
      var wanted = number(rules.sent(), kind);
      if (own(side, kind) >= wanted) continue;
      if (call(kind, side, from, null)) waits.put(side, rules.everySeconds());
      return;
    }
  }

  private long own(Side side, BattleBots.Beast kind) {
    return beasts.values().stream()
        .filter(beast -> beast.owner() == null && beast.side() == side && beast.kind() == kind)
        .filter(Beasts::living)
        .count();
  }

  /** Points every creature at an enemy, or along with its side towards {@code goals}. */
  void step(Map<Side, Location> goals) {
    beasts.values().removeIf(beast -> !living(beast));
    beasts.values().forEach(beast -> send(beast, goals));
  }

  private void send(Beast beast, Map<Side, Location> goals) {
    var mob = beast.mob();
    var at = mob.getLocation();
    var prey = ranks.nearestFoe(beast.side(), at, HUNT).filter(mob::hasLineOfSight);
    if (prey.isPresent()) {
      if (!prey.orElseThrow().equals(mob.getTarget())) mob.setTarget(prey.orElseThrow());
      return;
    }
    if (mob.getTarget() != null) mob.setTarget(null);
    var speed = beast.kind() == BattleBots.Beast.WOLF ? RUN : WALK;
    goal(beast, goals)
        .filter(to -> to.distanceSquared(at) > HEEL * HEEL)
        .ifPresent(to -> mob.getPathfinder().moveTo(to, speed));
  }

  private static Optional<Location> goal(Beast beast, Map<Side, Location> goals) {
    var owner = beast.owner();
    if (owner == null) return Optional.ofNullable(goals.get(beast.side()));
    return owner.getGameMode() == GameMode.SPECTATOR
        ? Optional.empty()
        : Optional.of(requireNonNull(owner.getLocation()));
  }

  /** {@code owner} left the war, and what they called leaves with them. */
  void dismiss(Player owner) {
    beasts
        .values()
        .removeIf(beast -> {
          if (!owner.equals(beast.owner())) return false;
          beast.mob().remove();
          return true;
        });
  }

  void clear() {
    beasts.values().forEach(beast -> beast.mob().remove());
    beasts.clear();
  }
}
