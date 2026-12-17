package com.shepherdjerred.thestorm.stats.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.destroystokyo.paper.event.player.PlayerConnectionCloseEvent;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import com.shepherdjerred.thestorm.stats.domain.BounceClassifier;
import com.shepherdjerred.thestorm.stats.domain.EndReason;
import com.shepherdjerred.thestorm.stats.domain.JoinAddresses;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerPreLoginEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Captures human session lifecycles, world/mode transitions, and connection bounces. */
public final class StatsSessionListener implements Listener {

  private static final int MAX_PENDING_HOSTS = 512;
  private static final double SPAWN_MOVE_THRESHOLD_BLOCKS = 16.0;
  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();

  private final StatsService service;
  private final PlayerStateReader stateReader;
  private final Function<Player, Runnable> quitSnapshotPreparer;
  private final Consumer<@Nullable UUID> presenceChanged;
  private final InstantSource time;
  private final Logger logger;
  private final boolean recordConfigDrops;
  private final KickEvidenceTracker evidence;
  private final Map<UUID, PendingLogin> pendingLogins = new ConcurrentHashMap<>();
  private final Map<UUID, JoinSummary> activeJoins = new HashMap<>();
  private final Map<UUID, Runnable> pendingQuitEnrichments = new HashMap<>();
  private final Map<UUID, KickRecord> kicks = new HashMap<>();

  public record Hooks(
      Function<Player, Runnable> quitSnapshotPreparer,
      Consumer<@Nullable UUID> presenceChanged,
      Logger logger,
      boolean recordConfigDrops,
      KickEvidenceTracker evidence) {}

  public StatsSessionListener(StatsService service, PlayerStateReader stateReader) {
    this(
        service,
        stateReader,
        new Hooks(
            ignored -> () -> {},
            ignored -> {},
            LoggerFactory.getLogger(StatsSessionListener.class),
            true,
            new KickEvidenceTracker(stateReader.time())));
  }

  public StatsSessionListener(
      StatsService service,
      PlayerStateReader stateReader,
      Function<Player, Runnable> quitSnapshotPreparer) {
    this(
        service,
        stateReader,
        new Hooks(
            quitSnapshotPreparer,
            ignored -> {},
            LoggerFactory.getLogger(StatsSessionListener.class),
            true,
            new KickEvidenceTracker(stateReader.time())));
  }

  public StatsSessionListener(
      StatsService service,
      PlayerStateReader stateReader,
      Function<Player, Runnable> quitSnapshotPreparer,
      Consumer<@Nullable UUID> presenceChanged) {
    this(
        service,
        stateReader,
        new Hooks(
            quitSnapshotPreparer,
            presenceChanged,
            LoggerFactory.getLogger(StatsSessionListener.class),
            true,
            new KickEvidenceTracker(stateReader.time())));
  }

  public StatsSessionListener(StatsService service, PlayerStateReader stateReader, Hooks hooks) {
    this.service = service;
    this.stateReader = stateReader;
    this.quitSnapshotPreparer = hooks.quitSnapshotPreparer();
    this.presenceChanged = hooks.presenceChanged();
    this.time = stateReader.time();
    this.logger = hooks.logger();
    this.recordConfigDrops = hooks.recordConfigDrops();
    this.evidence = hooks.evidence();
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onPreLogin(AsyncPlayerPreLoginEvent event) {
    var host = JoinAddresses.normalize(event.getHostname());
    if (event.getLoginResult() == AsyncPlayerPreLoginEvent.Result.ALLOWED) {
      rememberLogin(event.getUniqueId(), event.getName(), host);
      return;
    }
    pendingLogins.remove(event.getUniqueId());
    var rawReason = plain(event.kickMessage());
    var category = BounceClassifier.classifyPreLogin(event.getLoginResult().name(), rawReason);
    service.recordBounce(
        new StatsService.BounceInput(
            event.getUniqueId(),
            event.getName(),
            category,
            BounceClassifier.sanitizeReason(rawReason),
            host,
            null,
            null));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onConnectionClose(PlayerConnectionCloseEvent event) {
    var pending = pendingLogins.remove(event.getPlayerUniqueId());
    if (pending == null || !recordConfigDrops) {
      return;
    }
    var durationMs = Math.max(0L, Duration.between(pending.allowedAt(), time.instant()).toMillis());
    logger.info(
        "config-drop player={} uuid={} host={} durationMs={}",
        pending.playerName(),
        event.getPlayerUniqueId(),
        pending.joinAddress() == null ? "unknown" : pending.joinAddress(),
        durationMs);
    service.recordBounce(
        new StatsService.BounceInput(
            event.getPlayerUniqueId(),
            pending.playerName(),
            BounceCategory.CONFIG_DROP,
            "Disconnected during configuration phase before joining",
            pending.joinAddress(),
            null,
            null));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    kicks.remove(player.getUniqueId());
    var pending = pendingLogins.remove(player.getUniqueId());
    var host = pending == null ? null : pending.joinAddress();
    var joinInput = stateReader.joinInput(player, host);
    var loc = player.getLocation();
    var startX = loc == null ? 0.0 : loc.getX();
    var startZ = loc == null ? 0.0 : loc.getZ();
    var ping = stateReader.pingOf(player);
    activeJoins.put(
        player.getUniqueId(),
        new JoinSummary(
            time.instant(),
            player.getWorld().getName(),
            startX,
            startZ,
            joinInput.platform().wire(),
            joinInput.clientVersion(),
            joinInput.clientBrand(),
            joinInput.countryCode()));
    logger.info(
        "session-join player={} uuid={} platform={} version={} brand={} country={} host={} world={} pingMs={}",
        player.getName(),
        player.getUniqueId(),
        joinInput.platform().wire(),
        joinInput.clientVersion(),
        joinInput.clientBrand() == null ? "unknown" : joinInput.clientBrand(),
        joinInput.countryCode() == null ? "unknown" : joinInput.countryCode(),
        host == null ? "unknown" : host,
        player.getWorld().getName(),
        ping == null ? -1 : ping);
    service.playerJoined(joinInput);
    presenceChanged.accept(null);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onWorldChange(PlayerChangedWorldEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    service.syncState(player.getUniqueId(), stateReader.sample(player));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onGameModeChange(PlayerGameModeChangeEvent event) {
    var player = event.getPlayer();
    // Paper applies the saved game mode while loading a player, before ping exists; join samples
    // it.
    if (!Humans.isHuman(player) || !player.isOnline()) {
      return;
    }
    service.syncState(
        player.getUniqueId(), stateReader.sampleWithMode(player, event.getNewGameMode()));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  public void onKick(PlayerKickEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var uuid = player.getUniqueId();
    var cause = event.getCause().name();
    var rawReason = plain(event.reason());
    var reason = BounceClassifier.sanitizeReason(rawReason);
    var context = kickContext(player);
    kicks.put(uuid, new KickRecord(cause, reason, context));
    service.recordBounce(
        new StatsService.BounceInput(
            uuid,
            player.getName(),
            BounceClassifier.classifyKick(cause, rawReason),
            reason,
            null,
            cause,
            context));
  }

  private StatsWire.BounceContext kickContext(Player player) {
    var uuid = player.getUniqueId();
    var join = activeJoins.get(uuid);
    var now = time.instant();
    var found = evidence.snapshot(uuid);
    // A player being kicked is still in the world, so it always has a location.
    var loc = requireNonNull(player.getLocation(), "kicked player location");
    return new StatsWire.BounceContext(
        join == null ? Platform.detect(uuid, player.getClientBrandName()).wire() : join.platform(),
        join == null ? null : join.clientVersion(),
        join == null ? player.getClientBrandName() : join.clientBrand(),
        stateReader.pingOf(player),
        player.getWorld().getName(),
        round(loc.getX()),
        round(loc.getY()),
        round(loc.getZ()),
        found.teleportSummary(now),
        found.summary(now));
  }

  private static double round(double coordinate) {
    return Math.round(coordinate * 100.0) / 100.0;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  public void onPreQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    pendingQuitEnrichments.put(player.getUniqueId(), quitSnapshotPreparer.apply(player));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var uuid = player.getUniqueId();
    pendingLogins.remove(uuid);
    var enrichQuitSnapshot = pendingQuitEnrichments.remove(uuid);
    if (enrichQuitSnapshot != null) {
      enrichQuitSnapshot.run();
    }
    var kick = kicks.remove(uuid);
    var endReason = EndReason.ofQuit(kick == null ? null : kick.cause(), event.getReason().name());
    var ping = stateReader.pingOf(player);
    var join = activeJoins.remove(uuid);
    var durationMs =
        join == null
            ? -1L
            : Math.max(0L, Duration.between(join.joinedAt(), time.instant()).toMillis());
    var endWorld = player.getWorld().getName();
    var loc = player.getLocation();
    var movedFromSpawn =
        join != null
            && (!endWorld.equals(join.startWorld())
                || (loc != null
                    && Math.hypot(loc.getX() - join.startX(), loc.getZ() - join.startZ())
                        >= SPAWN_MOVE_THRESHOLD_BLOCKS));
    logger.info(
        "session-quit player={} uuid={} platform={} version={} brand={} quitReason={} endReason={} durationMs={} pingMs={} endWorld={} movedFromSpawn={}{}",
        player.getName(),
        uuid,
        join == null ? "unknown" : join.platform(),
        join == null ? "unknown" : join.clientVersion(),
        join == null || join.clientBrand() == null ? "unknown" : join.clientBrand(),
        event.getReason().name(),
        endReason.wire(),
        durationMs,
        ping == null ? -1 : ping,
        endWorld,
        movedFromSpawn,
        kick == null ? "" : kick.logSuffix());
    service.playerLeft(uuid, endReason, ping);
    evidence.forget(uuid);
    presenceChanged.accept(uuid);
  }

  private void rememberLogin(UUID playerUuid, String playerName, @Nullable String host) {
    if (pendingLogins.size() >= MAX_PENDING_HOSTS) {
      var iterator = pendingLogins.keySet().iterator();
      if (iterator.hasNext()) {
        pendingLogins.remove(iterator.next());
      }
    }
    pendingLogins.put(playerUuid, new PendingLogin(playerName, host, time.instant()));
  }

  private static String plain(@Nullable Component component) {
    return component == null ? "" : PLAIN.serialize(component);
  }

  private record PendingLogin(String playerName, @Nullable String joinAddress, Instant allowedAt) {}

  /** A kick waiting for its quit event, which reports it on the session-quit line. */
  private record KickRecord(String cause, String reason, StatsWire.BounceContext context) {

    String logSuffix() {
      return " kickCause="
          + cause
          + " kickReason=\""
          + reason
          + "\" at="
          + context.world()
          + " "
          + context.x()
          + " "
          + context.y()
          + " "
          + context.z()
          + " lastTeleport=\""
          + (context.lastTeleport() == null ? "none" : context.lastTeleport())
          + "\" evidence=\""
          + (context.evidence() == null ? "none" : context.evidence())
          + "\"";
    }
  }

  private record JoinSummary(
      Instant joinedAt,
      String startWorld,
      double startX,
      double startZ,
      String platform,
      String clientVersion,
      @Nullable String clientBrand,
      @Nullable String countryCode) {}
}
