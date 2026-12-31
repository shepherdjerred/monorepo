package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import com.shepherdjerred.thestorm.spells.domain.lasting.Travel;
import com.shepherdjerred.thestorm.spells.domain.lasting.Zones;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;

/**
 * Zones that stay after a cast and pulse on what is inside: fixed at a point (Whirlpool, Cyclone,
 * Gravity Well, Spores) or following the caster (Static Field). Each caster has one zone per spell;
 * casting again replaces it. A zone ends early when its caster leaves, dies, is silenced, or is in
 * a sealed world or (for a fixed zone) another world. Pulses act as the caster: {@link #inside}
 * screens every creature through the guard at the moment of the pulse, and a pulse lands blows
 * through {@link Harm}. Main thread only.
 */
public final class Auras {

  /** What a zone does each time it pulses. */
  @FunctionalInterface
  public interface Pulse {

    /**
     * One pulse.
     *
     * @param caster the zone's caster, online
     * @param centre where the zone is now
     * @param index 0 for the first pulse
     */
    void pulse(Player caster, Location centre, int index);
  }

  /**
   * A spell's zone: whose it is, its reach and its timing.
   *
   * @param kind the spell; a caster has one zone per spell
   * @param radius how far it reaches, in blocks
   * @param every how often it pulses
   * @param lasts how long it stays
   */
  public record Aura(SpellKind kind, double radius, Duration every, Duration lasts) {}

  private record Action(Pulse pulse, Runnable onClose) {}

  private final Zones<Action> zones = new Zones<>(action -> action.onClose().run());
  private final Lasting.Parts parts;

  Auras(Lasting.Parts parts) {
    this.parts = parts;
  }

  /** Opens {@code aura} for {@code caster}, standing at {@code centre}. */
  public void fixed(Player caster, Location centre, Aura aura, Pulse pulse) {
    open(
        caster,
        new Zones.Anchor.Fixed(centre.getWorld().getKey().asString(), vec(centre)),
        aura,
        new Action(pulse, () -> {}));
  }

  /** Opens {@code aura} for {@code caster}, centred on them wherever they go. */
  public void following(Player caster, Aura aura, Pulse pulse) {
    following(caster, aura, pulse, () -> {});
  }

  /** A following aura that cleans up its own effect when it closes or is replaced. */
  public void following(Player caster, Aura aura, Pulse pulse, Runnable onClose) {
    open(caster, new Zones.Anchor.Following(), aura, new Action(pulse, onClose));
  }

  /**
   * An attributed cloud (Spores; later Wyrmfire): a fixed zone that shows its spell's particles
   * each pulse and lands {@code blow} on every creature inside the caster may affect. Unlike a
   * vanilla area-effect cloud, which spares nobody, each pulse asks the guard first, so a cloud
   * drifting over a claim or a player with PvP off leaves them alone.
   */
  public void cloud(Player caster, Location centre, Aura aura, Harm.Blow blow) {
    var mode = blow.damage() > 0 ? Targets.Mode.DAMAGE : Targets.Mode.EFFECT;
    var radius = aura.radius();
    fixed(
        caster,
        centre,
        aura,
        (owner, at, index) -> {
          parts.fx().burst(aura.kind(), at, (int) Math.ceil(radius * 12), radius / 2);
          inside(owner, at, radius, mode)
              .forEach(target -> parts.harm().of(aura.kind()).strike(owner, target, blow));
        });
  }

  /**
   * The creatures within {@code radius} of {@code centre} that {@code caster}'s spell may affect in
   * {@code mode} right now, nearest first.
   */
  public List<LivingEntity> inside(
      Player caster, Location centre, double radius, Targets.Mode mode) {
    var near =
        parts.targets().around(caster, centre, radius).stream()
            .filter(creature -> parts.targets().affectable(caster, creature, mode))
            .toList();
    return parts.guard().creatures(caster, near).allowed();
  }

  /** True while {@code caster}'s zone from {@code kind} stands. */
  public boolean active(Player caster, SpellKind kind) {
    var key = key(caster.getUniqueId(), kind);
    return zones.active(parts.time().instant()).stream().anyMatch(zone -> zone.key().equals(key));
  }

  private void open(Player caster, Zones.Anchor anchor, Aura aura, Action action) {
    var now = parts.time().instant();
    zones.open(
        new Zones.Zone<>(
            key(caster.getUniqueId(), aura.kind()),
            anchor,
            aura.radius(),
            aura.every(),
            now.plus(aura.lasts()),
            action),
        now);
  }

  /** Runs every pulse that is due; closes zones whose caster can no longer hold them. */
  void tick(Instant now) {
    for (var due : zones.due(now)) {
      var zone = due.zone();
      var caster = parts.server().getPlayer(zone.key().owner());
      var centre = Optional.ofNullable(caster).flatMap(online -> centre(online, zone.anchor()));
      if (caster == null || centre.isEmpty() || !parts.mayKeepCasting(caster, now)) {
        zones.close(zone.key());
        continue;
      }
      zone.action().pulse().pulse(caster, centre.get(), due.index());
    }
  }

  /** Where a zone is now, or empty when its caster has left its world. */
  private Optional<Location> centre(Player caster, Zones.Anchor anchor) {
    Entity body = caster;
    return switch (anchor) {
      case Zones.Anchor.Following() -> Optional.of(body.getLocation());
      case Zones.Anchor.Fixed(var world, var centre) -> {
        var key = NamespacedKey.fromString(world);
        var loaded = key == null ? null : parts.server().getWorld(key);
        yield loaded == null || !loaded.equals(caster.getWorld())
            ? Optional.empty()
            : Optional.of(new Location(loaded, centre.x(), centre.y(), centre.z()));
      }
    };
  }

  /** Closes every zone {@code owner} cast. */
  void endFor(UUID owner) {
    zones.closeOwnedBy(owner);
  }

  /** Closes every zone, at shutdown. */
  void endAll() {
    zones.clear();
  }

  /** How many zones are open, for tests. */
  int open() {
    return zones.size();
  }

  // Spells batch 4

  /**
   * A straight path for a travelling zone.
   *
   * @param start where the first pulse happens; its facing is passed on to every pulse
   * @param step how far the zone moves between pulses
   */
  public record Route(Location start, Vector step) {}

  /**
   * Opens {@code aura} for {@code caster} along {@code route}, moving a step further with each
   * pulse (Vortex's tornado, Glacier's ice wall); each pulse is told where the zone is then. It
   * closes like a fixed zone, and also when its caster leaves the route's world.
   */
  public void travelling(Player caster, Route route, Aura aura, Pulse pulse) {
    var start = route.start();
    var step = route.step();
    var travel = new Travel(vec(start), new Vec3(step.getX(), step.getY(), step.getZ()));
    fixed(
        caster,
        start,
        aura,
        (owner, origin, index) -> {
          var at = travel.at(index);
          pulse.pulse(
              owner,
              new Location(
                  origin.getWorld(), at.x(), at.y(), at.z(), start.getYaw(), start.getPitch()),
              index);
        });
  }

  /** Closes {@code caster}'s zone from {@code kind}; true if one stood. */
  public boolean end(Player caster, SpellKind kind) {
    return zones.close(key(caster.getUniqueId(), kind));
  }

  private static Zones.Key key(UUID owner, SpellKind kind) {
    return new Zones.Key(owner, kind.id());
  }

  private static Vec3 vec(Location at) {
    return new Vec3(at.getX(), at.getY(), at.getZ());
  }
}
