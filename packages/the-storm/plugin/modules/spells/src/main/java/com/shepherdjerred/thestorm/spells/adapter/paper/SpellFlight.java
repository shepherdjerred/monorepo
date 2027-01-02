package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.SpellsCopy;
import com.shepherdjerred.thestorm.spells.domain.flight.Grounding;
import com.shepherdjerred.thestorm.spells.domain.flight.Soars;
import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/**
 * Spell flight with a guaranteed way down ({@link Soars}). Skyfall flies in person and ends in a
 * slow glide; Astral Projection floats an invisible spirit (never spectator mode, so it cannot see
 * through walls) that stays within its tether of its body, enters only land its caster may build
 * on, cannot attack, use, break, place, pick up, drop or cast anything, and ends when its body is
 * hurt.
 *
 * <p>Every flight ends with its {@link Grounding} applied: flight flags for the same game mode, a
 * spirit back at its body, other players seeing it again, and a glide with fall protection after
 * Skyfall. That happens when time runs out and when the flier leaves (a kick included), dies,
 * changes worlds, is silenced, enters a sealed world or an arena, runs a command (a spirit), and at
 * shutdown. While a flight lasts the grounding is also stored as a marker on the player, saved with
 * their data, so a crash mid-flight is undone when they next join.
 *
 * <p>Refused in arenas ({@link ArenaSessions}) and while already aloft; the cast flow already
 * refuses sealed worlds. Main thread only.
 */
public final class SpellFlight implements Listener {

  private static final NamespacedKey MARKER = new NamespacedKey("thestorm", "spell_flight");

  /**
   * What flight needs.
   *
   * @param plugin hides a spirit from other players
   * @param clock the server and the clock
   * @param guard where a spirit may go
   * @param sealed worlds closed to magic
   * @param state silences and fall protection
   * @param summons a spirit's body
   * @param arenas arena sessions, looked up when asked since the arena module may start later
   * @param say messages to the flier
   */
  public record Parts(
      Plugin plugin,
      ServerClock clock,
      Guard guard,
      SealedWorlds sealed,
      SpellState state,
      Summons summons,
      Supplier<Optional<ArenaSessions>> arenas,
      Say say) {}

  private final Soars soars = new Soars();
  private final Parts parts;
  private boolean returning;

  public SpellFlight(Parts parts) {
    this.parts = parts;
  }

  /** Why {@code caster} may not take flight now: in an arena, or a spell already holds them up. */
  public Optional<Refusal> refusal(Player caster) {
    var id = caster.getUniqueId();
    if (soars.of(id).isPresent()) {
      return Optional.of(new Refusal.Aloft());
    }
    if (inArena(caster)) {
      return Optional.of(new Refusal.InArena());
    }
    return Optional.empty();
  }

  /** True while a spell holds {@code player} aloft. */
  public boolean aloft(Player player) {
    return aloft(player.getUniqueId());
  }

  boolean aloft(UUID player) {
    return soars.of(player).isPresent();
  }

  /**
   * Skyfall: {@code caster} flies for {@code flight}, then glides down slowly for up to {@code
   * glideSeconds}, safe from the fall.
   */
  public void fly(Player caster, SpellKind kind, Duration flight, int glideSeconds) {
    var grounding = snapshot(caster, Optional.empty(), glideSeconds, false);
    start(
        caster,
        new Soars.Soar(
            caster.getUniqueId(),
            kind.id(),
            Soars.Kind.FLIGHT,
            parts.clock().time().instant().plus(flight),
            grounding,
            Optional.empty(),
            0));
  }

  /**
   * What holds a spirit: the body it left (a summon standing where its caster stood) and how far it
   * may stray from it, in blocks.
   */
  public record Tether(Entity body, double reach) {}

  /**
   * Astral Projection: {@code caster}'s spirit floats for {@code lasts} within {@code tether} of
   * its body, and returns there at the end.
   */
  public void project(Player caster, SpellKind kind, Duration lasts, Tether tether) {
    var body = tether.body();
    var grounding = snapshot(caster, Optional.of(place(body.getLocation())), 0, true);
    start(
        caster,
        new Soars.Soar(
            caster.getUniqueId(),
            kind.id(),
            Soars.Kind.SPIRIT,
            parts.clock().time().instant().plus(lasts),
            grounding,
            Optional.of(body.getUniqueId()),
            tether.reach()));
  }

  private static Grounding snapshot(
      Player player, Optional<Grounding.Place> returnTo, int glideSeconds, boolean hidden) {
    return new Grounding(
        player.getGameMode().name(),
        player.getAllowFlight(),
        player.isFlying(),
        returnTo,
        glideSeconds,
        hidden);
  }

  private void start(Player player, Soars.Soar soar) {
    soars.start(soar);
    player
        .getPersistentDataContainer()
        .set(MARKER, PersistentDataType.STRING, soar.grounding().encode());
    player.setAllowFlight(true);
    player.setFlying(true);
    player.setFallDistance(0);
    if (soar.grounding().hidden()) {
      for (var other : parts.clock().server().getOnlinePlayers()) {
        if (!other.equals(player)) {
          other.hideEntity(parts.plugin(), player);
        }
      }
    }
  }

  /** Ends flights whose time is up or whose flier may no longer fly. */
  void tick() {
    if (soars.isEmpty()) {
      return;
    }
    var now = parts.clock().time().instant();
    for (var soar : soars.expire(now)) {
      online(soar).ifPresent(player -> land(player, soar, true));
    }
    for (var soar : soars.all()) {
      var player = online(soar);
      if (player.isEmpty() || !mayStay(player.get(), soar, now)) {
        soars.end(soar.player());
        player.ifPresent(flier -> land(flier, soar, true));
      }
    }
  }

  private boolean mayStay(Player player, Soars.Soar soar, Instant now) {
    return !player.isDead()
        && !parts.sealed().isSealed(player.getWorld())
        && !parts.state().silences().running(player.getUniqueId(), now)
        && !inArena(player)
        && soar.body().map(parts.summons()::alive).orElse(true);
  }

  private boolean inArena(Player player) {
    return parts.arenas().get().map(arenas -> arenas.contains(player.getUniqueId())).orElse(false);
  }

  private Optional<Player> online(Soars.Soar soar) {
    return Optional.ofNullable(parts.clock().server().getPlayer(soar.player()));
  }

  /** Ends {@code player}'s flight now, if any, putting them back ({@code moveBack}) or not. */
  private void end(Player player, boolean moveBack) {
    soars.end(player.getUniqueId()).ifPresent(soar -> land(player, soar, moveBack));
  }

  private void land(Player player, Soars.Soar soar, boolean moveBack) {
    restore(player, soar.grounding(), moveBack);
    soar.body().ifPresent(parts.summons()::dismiss);
    switch (soar.kind()) {
      case SPIRIT -> parts.say().info(player, SpellsCopy.castSpiritReturns());
      case FLIGHT -> parts.say().info(player, SpellsCopy.castFlightFades());
    }
  }

  /**
   * Puts {@code player} back as {@code grounding} says. The marker stays only if they could not be
   * moved back, so the next join tries again.
   */
  private void restore(Player player, Grounding grounding, boolean moveBack) {
    var mode = GameMode.valueOf(grounding.gameMode());
    // Flight never changes game mode. An old marker cannot grant creative or spectator mode.
    if (player.getGameMode() == mode) {
      player.setFlying(false);
      player.setAllowFlight(grounding.allowFlight());
      if (grounding.allowFlight() && grounding.flying()) {
        player.setFlying(true);
      }
    } else if (player.getGameMode() == GameMode.SURVIVAL
        || player.getGameMode() == GameMode.ADVENTURE) {
      player.setFlying(false);
      player.setAllowFlight(false);
    }
    if (grounding.hidden()) {
      for (var other : parts.clock().server().getOnlinePlayers()) {
        other.showEntity(parts.plugin(), player);
      }
    }
    var moved =
        !moveBack
            || grounding
                .returnTo()
                .flatMap(this::location)
                .map(at -> back(player, at))
                .orElse(true);
    player.setFallDistance(0);
    if (grounding.glideSeconds() > 0) {
      var glide = Duration.ofSeconds(grounding.glideSeconds());
      player.addPotionEffect(
          new PotionEffect(
              PotionEffectType.SLOW_FALLING, grounding.glideSeconds() * 20, 0, false, false, true));
      parts
          .state()
          .featherFall()
          .start(player.getUniqueId(), glide, parts.clock().time().instant());
    }
    if (moved) {
      player.getPersistentDataContainer().remove(MARKER);
    }
  }

  private boolean back(Player player, Location at) {
    returning = true;
    try {
      return Teleports.teleport(player, at);
    } finally {
      returning = false;
    }
  }

  private Optional<Location> location(Grounding.Place place) {
    var key = NamespacedKey.fromString(place.world());
    var world = key == null ? null : parts.clock().server().getWorld(key);
    if (world == null) {
      return Optional.empty();
    }
    var at = place.position();
    return Optional.of(new Location(world, at.x(), at.y(), at.z(), place.yaw(), place.pitch()));
  }

  private static Grounding.Place place(Location at) {
    return new Grounding.Place(
        at.getWorld().getKey().asString(),
        new Vec3(at.getX(), at.getY(), at.getZ()),
        at.getYaw(),
        at.getPitch());
  }

  /** Puts everyone aloft back, at shutdown. */
  void endAll() {
    for (var soar : soars.endAll()) {
      online(soar).ifPresent(player -> land(player, soar, true));
    }
  }

  private Optional<Soars.Soar> spirit(Entity entity) {
    return entity instanceof Player player
        ? soars.of(player.getUniqueId()).filter(soar -> soar.kind() == Soars.Kind.SPIRIT)
        : Optional.empty();
  }

  private void still(Entity entity, Cancellable event) {
    if (!soars.isEmpty() && spirit(entity).isPresent()) {
      event.setCancelled(true);
    }
  }

  /** Undoes a flight a crash interrupted; hides spirits from the newcomer. */
  @EventHandler(priority = EventPriority.LOWEST)
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    var marker = player.getPersistentDataContainer().get(MARKER, PersistentDataType.STRING);
    if (marker != null && soars.of(player.getUniqueId()).isEmpty()) {
      restore(player, Grounding.decode(marker), true);
    }
    for (var soar : soars.all()) {
      if (soar.kind() == Soars.Kind.SPIRIT) {
        online(soar).ifPresent(spirit -> player.hideEntity(parts.plugin(), spirit));
      }
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    end(event.getPlayer(), true);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDeath(PlayerDeathEvent event) {
    end(event.getPlayer(), false);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    end(event.getPlayer(), false);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onModeChange(PlayerGameModeChangeEvent event) {
    end(event.getPlayer(), false);
  }

  /** Anything else moving a spirit ends its projection where it was sent. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    if (!returning && spirit(event.getPlayer()).isPresent()) {
      end(event.getPlayer(), false);
    }
  }

  /** A command ends a projection first, so it runs where the body stands. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onCommand(PlayerCommandPreprocessEvent event) {
    if (spirit(event.getPlayer()).isPresent()) {
      end(event.getPlayer(), true);
    }
  }

  /** A spirit stays within its tether and out of land its caster may not build on. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onMove(PlayerMoveEvent event) {
    if (soars.isEmpty()) {
      return;
    }
    var player = event.getPlayer();
    var soar = spirit(player);
    if (soar.isEmpty()) {
      return;
    }
    var to = event.getTo();
    var inside =
        soar.get()
            .allows(to.getWorld().getKey().asString(), new Vec3(to.getX(), to.getY(), to.getZ()));
    if (!inside
        || (event.hasChangedBlock()
            && parts.guard().denial(player, ProtectedAction.BUILD, to).isPresent())) {
      event.setCancelled(true);
      parts.say().actionBar(player, Component.text(SpellsCopy.castSpiritTethered()));
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritHurt(EntityDamageEvent event) {
    still(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritStrike(EntityDamageByEntityEvent event) {
    still(event.getDamager(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritSeen(EntityTargetLivingEntityEvent event) {
    var target = event.getTarget();
    if (target != null) {
      still(target, event);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onSpiritUse(PlayerInteractEvent event) {
    still(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritTouch(PlayerInteractEntityEvent event) {
    still(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritBreak(BlockBreakEvent event) {
    still(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritPlace(BlockPlaceEvent event) {
    still(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritPickup(EntityPickupItemEvent event) {
    still(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritDrop(PlayerDropItemEvent event) {
    still(event.getPlayer(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onSpiritConsume(PlayerItemConsumeEvent event) {
    still(event.getPlayer(), event);
  }

  /** How many fly by a spell, for tests. */
  int flying() {
    return soars.all().size();
  }

  /** The marker on {@code player}, for tests. */
  static Optional<String> marker(Player player) {
    return Optional.ofNullable(
        player.getPersistentDataContainer().get(MARKER, PersistentDataType.STRING));
  }

  /** Stores {@code grounding} as {@code player}'s marker, as a crash mid-flight leaves it. */
  static void leaveMarker(Player player, Grounding grounding) {
    player.getPersistentDataContainer().set(MARKER, PersistentDataType.STRING, grounding.encode());
  }
}
