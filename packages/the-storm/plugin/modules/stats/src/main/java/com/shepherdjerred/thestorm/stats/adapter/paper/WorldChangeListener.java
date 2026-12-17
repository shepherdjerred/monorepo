package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.NetherOrigins;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.core.world.TravelRoute;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import com.shepherdjerred.thestorm.stats.domain.WorldChangeAnomaly;
import com.shepherdjerred.thestorm.stats.domain.WorldChangeCause;
import com.shepherdjerred.thestorm.stats.domain.WorldChanges;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Records every completed world change of a human: the world buckets, how the server moved them,
 * the travel route a plugin declared, the saved Nether origin and whether the route was unexpected
 * (see {@link WorldChanges}). Each change goes to the stats outbox, product analytics and the
 * {@code thestorm_world_changes_total} counter; an unexpected one also writes a console line with
 * both positions for Loki. Main thread only.
 */
public final class WorldChangeListener implements Listener {

  static final String METRIC = "thestorm_world_changes_total";

  /** What the teleport or respawn that precedes a world change told us. */
  private record Departure(
      String toWorld,
      @Nullable Location from,
      WorldChangeCause cause,
      @Nullable TravelRoute route,
      @Nullable String netherOrigin) {}

  /** Where the outputs go. */
  public record Sinks(
      StatsService service,
      ProductAnalytics analytics,
      GameMetrics metrics,
      TravelIntents intents,
      Logger logger) {}

  private final StatsService service;
  private final ProductAnalytics analytics;
  private final GameMetrics.Counter changes;
  private final TravelIntents intents;
  private final Logger logger;
  private final Map<UUID, Departure> departures = new HashMap<>();

  public WorldChangeListener(Sinks sinks) {
    this.service = sinks.service();
    this.analytics = sinks.analytics();
    this.intents = sinks.intents();
    this.logger = sinks.logger();
    this.changes =
        sinks
            .metrics()
            .counter(
                METRIC,
                "Completed world changes of human players.",
                List.of("from", "to", "cause", "route", "unexpected"));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onTeleport(PlayerTeleportEvent event) {
    depart(event);
  }

  /** Portal trips fire their own event, which teleport listeners do not receive. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onPortal(PlayerPortalEvent event) {
    depart(event);
  }

  private void depart(PlayerTeleportEvent event) {
    var player = event.getPlayer();
    var to = event.getTo();
    if (!Humans.isHuman(player) || to.getWorld() == null) {
      return;
    }
    var fromWorld = event.getFrom().getWorld();
    if (fromWorld == null || fromWorld.equals(to.getWorld())) {
      return;
    }
    var cause = cause(event.getCause());
    TravelRoute route = null;
    if (cause == WorldChangeCause.PLUGIN) {
      route = intents.take(player.getUniqueId()).orElse(null);
    }
    departures.put(
        player.getUniqueId(),
        new Departure(
            to.getWorld().getName(),
            event.getFrom().clone(),
            cause,
            route,
            NetherOrigins.of(player).orElse(null)));
  }

  /** Every Paper cause by name, so a new one fails the build instead of reading as unknown. */
  static WorldChangeCause cause(PlayerTeleportEvent.TeleportCause cause) {
    return switch (cause) {
      case NETHER_PORTAL -> WorldChangeCause.NETHER_PORTAL;
      case END_PORTAL -> WorldChangeCause.END_PORTAL;
      case END_GATEWAY -> WorldChangeCause.END_GATEWAY;
      case ENDER_PEARL -> WorldChangeCause.ENDER_PEARL;
      case COMMAND -> WorldChangeCause.COMMAND;
      case PLUGIN -> WorldChangeCause.PLUGIN;
      case SPECTATE -> WorldChangeCause.SPECTATE;
      case DISMOUNT -> WorldChangeCause.DISMOUNT;
      case EXIT_BED -> WorldChangeCause.EXIT_BED;
      case CONSUMABLE_EFFECT -> WorldChangeCause.CONSUMABLE_EFFECT;
      case UNKNOWN -> WorldChangeCause.UNKNOWN;
    };
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onRespawn(PlayerRespawnEvent event) {
    var player = event.getPlayer();
    var to = event.getRespawnLocation().getWorld();
    if (!Humans.isHuman(player) || to == null || to.equals(player.getWorld())) {
      return;
    }
    departures.put(
        player.getUniqueId(),
        new Departure(
            to.getName(),
            player.getLocation(),
            WorldChangeCause.RESPAWN,
            null,
            NetherOrigins.of(player).orElse(null)));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onChangedWorld(PlayerChangedWorldEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var departure = departures.remove(player.getUniqueId());
    if (departure != null && !departure.toWorld().equals(player.getWorld().getName())) {
      departure = null;
    }
    record(player, event.getFrom().getName(), departure);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    departures.remove(event.getPlayer().getUniqueId());
    intents.forget(event.getPlayer().getUniqueId());
  }

  /** One judged world change, in wire terms. */
  private record Change(
      WorldBucket from,
      WorldBucket to,
      WorldChangeCause cause,
      @Nullable String route,
      @Nullable String originName,
      Optional<WorldChangeAnomaly> anomaly) {

    String routeLabel() {
      return route == null ? "none" : route;
    }
  }

  private void record(Player player, String fromName, @Nullable Departure departure) {
    var from = WorldClassifier.classifyWorld(fromName, false);
    var to = WorldClassifier.classifyWorld(player.getWorld().getName(), false);
    var cause = departure == null ? WorldChangeCause.UNKNOWN : departure.cause();
    var route = departure == null ? null : departure.route();
    var originName =
        departure == null ? NetherOrigins.of(player).orElse(null) : departure.netherOrigin();
    var origin = originName == null ? null : WorldClassifier.classifyWorld(originName, false);
    var change =
        new Change(
            from,
            to,
            cause,
            route == null ? null : route.wire(),
            originName,
            WorldChanges.anomaly(new WorldChanges.Change(from, to, cause, route != null, origin)));
    changes.increment(
        from.wire(),
        to.wire(),
        cause.wire(),
        change.routeLabel(),
        Boolean.toString(change.anomaly().isPresent()));
    var at = service.currentTime();
    var eventId = service.nextId();
    service.recordEvent(
        eventId,
        at,
        new StatsWire.WorldChangeEvent(
            "world_change",
            eventId.toString(),
            at.toString(),
            player.getUniqueId().toString(),
            CombatClassifier.boundName(player.getName()),
            from.wire(),
            to.wire(),
            cause.wire(),
            change.route(),
            origin == null ? null : origin.wire(),
            change.anomaly().isPresent(),
            change.anomaly().map(WorldChangeAnomaly::wire).orElse(null)));
    analytics.game(
        player.getUniqueId(), ProductAnalytics.GameEvent.WORLD_CHANGED, properties(change));
    if (change.anomaly().isPresent()) {
      logUnexpected(player, fromName, departure == null ? null : departure.from(), change);
    }
  }

  private static Map<String, Object> properties(Change change) {
    var properties = new HashMap<String, Object>();
    properties.put("from", change.from().wire());
    properties.put("to", change.to().wire());
    properties.put("cause", change.cause().wire());
    properties.put("route", change.routeLabel());
    properties.put("unexpected", change.anomaly().isPresent());
    properties.put("anomaly", change.anomaly().map(WorldChangeAnomaly::wire).orElse("none"));
    return properties;
  }

  private void logUnexpected(
      Player player, String fromName, @Nullable Location departedFrom, Change change) {
    logger.warn(
        "world-change-unexpected {} {} {} -> {} {} cause={} route={} origin={} anomaly={}",
        player.getName(),
        fromName,
        position(departedFrom),
        player.getWorld().getName(),
        position(player.getLocation()),
        change.cause().wire(),
        change.routeLabel(),
        Objects.requireNonNullElse(change.originName(), "none"),
        change.anomaly().map(WorldChangeAnomaly::wire).orElse("none"));
  }

  private static String position(@Nullable Location at) {
    return at == null ? "unknown" : at.getBlockX() + " " + at.getBlockY() + " " + at.getBlockZ();
  }
}
