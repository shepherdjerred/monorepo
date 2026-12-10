package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaHeadlines;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.rwf.app.MatchEvents;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.app.RwfCareers;
import com.shepherdjerred.thestorm.rwf.app.view.MatchState;
import com.shepherdjerred.thestorm.rwf.app.view.Transition;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.stats.app.RwfMatchMapper;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.AdvancementClassifier;
import com.shepherdjerred.thestorm.stats.domain.ArenaRunMode;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.stats.domain.ShardOutcome;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.time.Instant;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Server;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Listens to live cross-module signals (shard upgrades, spell casts, RWF match completions, classic
 * Mob Arena runs, and advancement unlocks) and records events/counters via {@link StatsService}.
 */
public final class StatsSignalListener implements Listener, AutoCloseable {

  private static final int MAX_TITLE_LENGTH = 120;
  private static final int MAX_EMITTED_CACHE = 512;

  private final Server server;
  private final StatsService service;
  private final StatsPaperPorts ports;
  private final Logger logger;

  private final AtomicBoolean active = new AtomicBoolean(true);
  private final ArenaHeadlines arenaHeadlines = new ArenaHeadlines();
  private final Map<String, Instant> arenaRunStarts = new HashMap<>();
  private final Set<UUID> recentVictoryFighters = new HashSet<>();

  private final Set<UUID> pendingEndedMatches = ConcurrentHashMap.newKeySet();
  private final Set<UUID> emittedMatches = ConcurrentHashMap.newKeySet();
  private volatile boolean rwfLive;

  private MatchEvents.@Nullable Subscription matchSubscription;
  private ArenaEvents.@Nullable Subscription arenaSubscription;

  public StatsSignalListener(
      Server server, StatsService service, StatsPaperPorts ports, Logger logger) {
    this.server = server;
    this.service = service;
    this.ports = ports;
    this.logger = logger;
  }

  /** Attaches all sibling signal subscriptions; call once on main thread during startup. */
  public void subscribeAll() {
    ports.shardUpgrades().ifPresent(upgrades -> upgrades.subscribeAttempts(this::onShardAttempt));
    ports.spellCasts().ifPresent(casts -> casts.subscribe(this::onSpellCast));
    ports.matchEvents().ifPresent(events -> matchSubscription = events.subscribe(this::onMatch));
    ports.rwfCareers().ifPresent(careers -> careers.subscribe(this::onRwfSettled));
    ports.arenaEvents().ifPresent(events -> arenaSubscription = events.subscribe(this::onArena));
  }

  /** Number of currently live RWF matches observed through {@link MatchEvents}. */
  public int activeRwfMatches() {
    return rwfLive ? 1 : 0;
  }

  @Override
  public void close() {
    active.set(false);
    rwfLive = false;
    var matchSub = matchSubscription;
    matchSubscription = null;
    if (matchSub != null) {
      matchSub.close();
    }
    var arenaSub = arenaSubscription;
    arenaSubscription = null;
    if (arenaSub != null) {
      arenaSub.close();
    }
  }

  void onShardAttempt(ShardUpgrades.Attempt attempt) {
    if (!active.get()) {
      return;
    }
    var outcome =
        switch (attempt.outcome()) {
          case UPGRADED -> ShardOutcome.UPGRADED;
          case FAILED -> ShardOutcome.FAILED;
          case SHATTERED -> ShardOutcome.SHATTERED;
        };
    var at = service.currentTime();
    var eventId = service.nextId();
    var wire =
        new StatsWire.ShardUpgradeEvent(
            "shard_upgrade",
            eventId.toString(),
            at.toString(),
            attempt.player().toString(),
            resolvePlayerName(attempt.player()),
            CombatClassifier.normalizeWeapon(attempt.itemMaterial(), "UNKNOWN"),
            attempt.fromTier(),
            attempt.toTier(),
            outcome.wire(),
            attempt.shardsSpent(),
            WorldClassifier.classifyWorld(attempt.world(), false).wire());
    service.recordEvent(eventId, at, wire);
    if (attempt.outcome() == ShardUpgrades.Outcome.UPGRADED) {
      service.recordHighestStormTier(attempt.player(), attempt.toTier());
    }
  }

  void onSpellCast(SpellCasts.Cast cast) {
    if (!active.get()) {
      return;
    }
    service.recordSpellCast(cast.player(), cast.spell());
  }

  void onMatch(MatchNotification notification) {
    if (!active.get()) {
      return;
    }
    var after = Transition.of(notification).after();
    var phase = after.phase();
    if (phase == MatchState.Phase.LIVE) {
      rwfLive = true;
      return;
    }
    if (rwfLive) {
      rwfLive = false;
    }
    if (phase == MatchState.Phase.ENDED) {
      var matchId = after.matchId();
      if (!emittedMatches.contains(matchId)) {
        pendingEndedMatches.add(matchId);
        fetchAndEmitRwfMatch(matchId);
      }
    }
  }

  void onRwfSettled(RwfCareers.Settled ignored) {
    if (!active.get() || pendingEndedMatches.isEmpty()) {
      return;
    }
    for (var matchId : Set.copyOf(pendingEndedMatches)) {
      fetchAndEmitRwfMatch(matchId);
    }
  }

  private void fetchAndEmitRwfMatch(UUID matchId) {
    var analytics = ports.analytics().rwfAnalytics();
    if (analytics.isEmpty() || emittedMatches.contains(matchId)) {
      return;
    }
    var _ =
        analytics
            .orElseThrow()
            .matchDetail(matchId)
            .whenComplete((maybeSummary, failure) -> {
              if (failure != null) {
                logger.warn("Could not read RWF match detail for {}", matchId, failure);
                return;
              }
              if (maybeSummary == null || maybeSummary.isEmpty() || !active.get()) {
                return;
              }
              if (emittedMatches.size() >= MAX_EMITTED_CACHE) {
                emittedMatches.clear();
              }
              if (emittedMatches.add(matchId)) {
                pendingEndedMatches.remove(matchId);
                var summary = maybeSummary.orElseThrow();
                var wire = RwfMatchMapper.toWireEvent(summary);
                var eventId = RwfMatchMapper.deterministicEventId(summary.matchId());
                service.recordEvent(eventId, summary.endedAt(), wire);
              }
            });
  }

  void onArena(ArenaNotification notification) {
    if (!active.get()) {
      return;
    }
    boolean victoryInTransition = false;
    for (var milestone : notification.milestones()) {
      if ("VICTORY".equals(milestone.kind())) {
        victoryInTransition = true;
        recentVictoryFighters.addAll(milestone.fighters());
      }
    }
    var headlines = arenaHeadlines.accept(notification);
    for (var headline : headlines) {
      handleArenaHeadline(headline, victoryInTransition);
    }
  }

  private void handleArenaHeadline(ArenaHeadlines.Headline headline, boolean victoryInTransition) {
    switch (headline) {
      case ArenaHeadlines.Headline.LobbyOpened opened ->
          arenaRunStarts.putIfAbsent(opened.arena(), service.currentTime());
      case ArenaHeadlines.Headline.Started started ->
          arenaRunStarts.putIfAbsent(started.arena(), service.currentTime());
      case ArenaHeadlines.Headline.BossWave boss ->
          arenaRunStarts.putIfAbsent(boss.arena(), service.currentTime());
      case ArenaHeadlines.Headline.RunEnded ended -> emitArenaRun(ended, victoryInTransition);
    }
  }

  void emitArenaRun(ArenaHeadlines.Headline.RunEnded ended, boolean victoryInTransition) {
    var endedAt = service.currentTime();
    var startedAt = arenaRunStarts.remove(ended.arena());
    if (startedAt == null || startedAt.isAfter(endedAt)) {
      startedAt = endedAt;
    }
    boolean victory = victoryInTransition || anyFighterWon(ended);
    for (var fighter : ended.fighters()) {
      recentVictoryFighters.remove(fighter.id());
      service.recordArenaRun(fighter.id(), victory);
    }
    var players =
        ended.fighters().stream()
            .map(f ->
                new StatsWire.ArenaRunPlayer(
                    f.id().toString(), CombatClassifier.boundName(f.name()), null, 0, 0, 0L, 0, 0L))
            .toList();
    var eventId = service.nextId();
    var runId = service.nextId();
    var wire =
        new StatsWire.ArenaRunCompletedEvent(
            "arena_run_completed",
            eventId.toString(),
            endedAt.toString(),
            runId.toString(),
            ended.arenaId(),
            ArenaRunMode.CLASSIC.wire(),
            startedAt.toString(),
            endedAt.toString(),
            Math.max(0, ended.furthest()),
            victory,
            0,
            players);
    service.recordEvent(eventId, endedAt, wire);
  }

  private boolean anyFighterWon(ArenaHeadlines.Headline.RunEnded ended) {
    for (var fighter : ended.fighters()) {
      if (recentVictoryFighters.contains(fighter.id())) {
        return true;
      }
    }
    return false;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onAdvancementDone(PlayerAdvancementDoneEvent event) {
    if (!active.get()) {
      return;
    }
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var advancement = event.getAdvancement();
    var display = advancement.getDisplay();
    if (display == null) {
      return;
    }
    var key = advancement.getKey();
    var classified = AdvancementClassifier.classify(key.getNamespace(), key.getKey());
    if (classified.isEmpty()) {
      return;
    }
    var match = classified.orElseThrow();
    var rawTitle = PlainTextComponentSerializer.plainText().serialize(display.title()).strip();
    var title = rawTitle.isEmpty() ? key.getKey() : rawTitle;
    if (title.length() > MAX_TITLE_LENGTH) {
      title = title.substring(0, MAX_TITLE_LENGTH);
    }
    var at = service.currentTime();
    var eventId = service.nextId();
    var wire =
        new StatsWire.AdvancementUnlockedEvent(
            "advancement_unlocked",
            eventId.toString(),
            at.toString(),
            player.getUniqueId().toString(),
            CombatClassifier.boundName(player.getName()),
            key.asString(),
            match.namespace().wire(),
            match.tab().wire(),
            title);
    service.recordEvent(eventId, at, wire);
  }

  private String resolvePlayerName(UUID playerUuid) {
    var online = server.getPlayer(playerUuid);
    if (online != null) {
      return CombatClassifier.boundName(online.getName());
    }
    var offlineName = server.getOfflinePlayer(playerUuid).getName();
    return CombatClassifier.boundName(offlineName);
  }
}
