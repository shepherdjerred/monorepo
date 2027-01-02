package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.adapter.paper.BodyDriver;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Quiver;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stimulus;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;

/**
 * Blows and arrows under vanilla's rules, as the server's battles have them: a swing waits for its
 * weapon to recharge, what is worn and wielded decides what it does, and allies are never hit.
 */
final class SimCombat {

  private static final double REACH = 3;
  private static final double CHARGED = 0.9;
  private static final double ARROW_SPEED = 3;
  private static final int HURT_TICKS = 10;
  private static final double KNOCKBACK = 0.4;
  private static final double SPRINT_KNOCKBACK = 0.5;
  private static final double CRITICAL = 1.5;

  private static final List<Vec3> EXPOSED = exposed();

  private final BlockGrid blocks;
  private final Collection<SimFighter> fighters;
  private final Sounds sounds;
  private final SplittableRandom random;
  private final List<SimArrow> arrows = new ArrayList<>();

  SimCombat(
      BlockGrid blocks, Collection<SimFighter> fighters, Sounds sounds, SplittableRandom random) {
    this.blocks = blocks;
    this.fighters = fighters;
    this.sounds = sounds;
    this.random = random;
  }

  void swing(SimFighter attacker, CombatantId at, long tick) {
    var target =
        fighters.stream()
            .filter(other -> other.profile.id().equals(at) && other.body.alive)
            .filter(other -> !other.side.equals(attacker.side))
            .findFirst();
    var charge = charge(attacker, tick);
    if (target.isEmpty() || charge < CHARGED) return;
    var body = attacker.body;
    var victim = target.orElseThrow();
    var eye = body.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
    var contact = victim.body.view(tick).box().rayEntry(eye, body.look.direction());
    if (contact.isEmpty() || contact.getAsDouble() > REACH) return;
    var chest = victim.body.pos.plus(0, CombatantView.EYE_HEIGHT, 0);
    if (blocks.raycast(eye, chest, VoxelGrid.Layer.MOVEMENT).isPresent()) return;
    attacker.lastSwing = tick;
    attacker.stomach.tire(Stomach.ATTACKING);
    var falling = !body.onGround && body.fallDistance > 0 && !body.sprinting;
    var damage =
        attacker.arms.blade().damage() * (0.2 + charge * charge * 0.8) * (falling ? CRITICAL : 1);
    if (!hurt(new Blow(Optional.of(attacker.body), victim, damage, SimBody.Cause.MELEE), tick))
      return;
    knock(victim.body, victim.body.pos.minus(body.pos), KNOCKBACK);
    if (body.sprinting) {
      knock(victim.body, body.look.direction(), SPRINT_KNOCKBACK);
      body.velocity = new Vec3(body.velocity.x() * 0.6, body.velocity.y(), body.velocity.z() * 0.6);
      body.sprinting = false;
    }
  }

  /** Hurts everybody in reach of a blast, less the further off and the better covered they are. */
  void blast(Vec3 at, double power, long tick) {
    var reach = 2 * power;
    for (var victim : fighters) {
      var body = victim.body;
      var distance = body.pos.distance(at);
      if (!body.alive || distance > reach) continue;
      var impact = (1 - distance / reach) * exposure(body, at);
      if (impact <= 0) continue;
      var damage = Math.floor((impact * impact + impact) * 3.5 * reach + 1);
      var away = body.pos.plus(0, CombatantView.EYE_HEIGHT, 0).minus(at);
      if (hurt(new Blow(Optional.empty(), victim, damage, SimBody.Cause.OTHER), tick)
          && body.alive) {
        body.velocity = body.velocity.plus(away.normalized().scale(impact));
        body.onGround = false;
      }
    }
  }

  /** The share of {@code body} a blast at {@code from} reaches in a straight line. */
  private double exposure(SimBody body, Vec3 from) {
    var clear = 0;
    for (var point = 0; point < EXPOSED.size(); point++) {
      var to = body.pos.plus(EXPOSED.get(point));
      if (blocks.raycast(from, to, VoxelGrid.Layer.MOVEMENT).isEmpty()) clear++;
    }
    return (double) clear / EXPOSED.size();
  }

  /** Points all over a standing body, from its feet. */
  private static List<Vec3> exposed() {
    var points = new ArrayList<Vec3>();
    for (var y = 0.05; y < 1.8; y += 0.43) {
      for (var x = -0.25; x <= 0.25; x += 0.25) {
        for (var z = -0.25; z <= 0.25; z += 0.25) points.add(new Vec3(x, y, z));
      }
    }
    return List.copyOf(points);
  }

  private static double charge(SimFighter attacker, long tick) {
    if (attacker.lastSwing < 0) return 1;
    var full = 20 / attacker.arms.blade().swingsPerSecond();
    return Math.clamp((tick - attacker.lastSwing + 0.5) / full, 0, 1);
  }

  /**
   * A hit.
   *
   * @param from whose it is, which its victim then knows; nobody's when a blast did it
   */
  private record Blow(
      Optional<SimBody> from, SimFighter victim, double damage, SimBody.Cause cause) {}

  /** Lands {@code blow}; false when its victim was hurt as badly a moment ago. */
  private boolean hurt(Blow blow, long tick) {
    var victim = blow.victim();
    var body = victim.body;
    var recent = body.lastHurt >= 0 && tick - body.lastHurt < HURT_TICKS;
    if (recent && blow.damage() <= victim.lastDamage) return false;
    var fresh = recent ? blow.damage() - victim.lastDamage : blow.damage();
    victim.lastDamage = blow.damage();
    victim.stomach.tire(Stomach.BEING_HURT);
    blow.from().ifPresent(from -> body.struck(from.id, tick, from.pos));
    body.hurt(fresh * unprotected(victim.arms, fresh), tick, blow.cause());
    blow.from().ifPresent(from -> sounds.hit(from, body, tick));
    return !recent;
  }

  /** The share of {@code damage} that armour lets through. */
  private static double unprotected(SimBattle.Arms arms, double damage) {
    var worn = arms.armor() - damage / (2 + arms.toughness() / 4.0);
    return 1 - Math.clamp(worn, arms.armor() * 0.2, 20) / 25;
  }

  private static void knock(SimBody victim, Vec3 away, double strength) {
    var direction = away.horizontal();
    if (!victim.alive || direction.isZero()) return;
    var push = direction.normalized().scale(strength);
    var was = victim.velocity;
    var up = victim.onGround ? Math.min(KNOCKBACK, was.y() / 2 + strength) : was.y();
    victim.velocity = new Vec3(was.x() / 2 + push.x(), up, was.z() / 2 + push.z());
    victim.onGround = false;
  }

  /** Changing what is held lowers a drawn bow, and the new weapon has to recharge. */
  void select(SimFighter bot, int slot, long tick) {
    if (bot.body.heldSlot == slot) return;
    bot.body.heldSlot = slot;
    bot.lastSwing = tick;
    lower(bot);
  }

  /** Raises what is held; only a bow with arrows does anything. */
  void raise(SimFighter bot, long tick) {
    var body = bot.body;
    var loadout = bot.loadout();
    if (!loadout.hasBow() || body.heldSlot != loadout.bowSlot()) {
      bot.reflex = bot.reflex.withDrawStart(-1);
      return;
    }
    body.usingItem = true;
    body.drawingBow = true;
    body.useStart = tick;
  }

  void lower(SimFighter bot) {
    bot.body.usingItem = false;
    bot.body.drawingBow = false;
    bot.body.useStart = -1;
  }

  void loose(SimFighter bot, long tick) {
    var body = bot.body;
    var force = body.usingItem ? BodyDriver.force(tick - body.useStart) : 0;
    lower(bot);
    if (force < BodyDriver.MIN_FORCE) return;
    body.quiver = Quiver.of(body.quiver.arrows() - 1);
    // A full draw is the critical hit; what the arrow does is worked out from its speed on impact.
    var velocity = body.look.direction().scale(force * ARROW_SPEED);
    arrows.add(new SimArrow(body, velocity, force >= 1 ? CRITICAL : 1, tick));
    sounds.by(Stimulus.Kind.BOW_SHOT, body, tick);
  }

  void flyArrows(long tick) {
    var bodies = fighters.stream().map(fighter -> fighter.body).toList();
    for (var it = arrows.iterator(); it.hasNext(); ) {
      var arrow = it.next();
      var flight = arrow.fly(bodies, this::walled, tick);
      flight.struck().ifPresent(body -> pierce(arrow, body, tick));
      if (flight.over()) it.remove();
    }
  }

  private boolean walled(Vec3 from, Vec3 to) {
    return blocks.raycast(from, to, VoxelGrid.Layer.PROJECTILE).isPresent();
  }

  private void pierce(SimArrow arrow, SimBody struck, long tick) {
    var victim = fighters.stream().filter(other -> other.body == struck).findFirst().orElseThrow();
    var damage = (int) Math.ceil(2 * arrow.vel.length());
    if (arrow.damage > 1) damage += random.nextInt(damage / 2 + 2);
    if (hurt(new Blow(Optional.of(arrow.shooter), victim, damage, SimBody.Cause.ARROW), tick)) {
      knock(struck, arrow.vel, KNOCKBACK);
    }
  }
}
