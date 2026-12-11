package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaEvents;
import com.shepherdjerred.thestorm.arena.app.ArenaNotification;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.rwf.app.MatchEvents;
import com.shepherdjerred.thestorm.rwf.app.MatchNotification;
import com.shepherdjerred.thestorm.rwf.app.RwfCareers;
import com.shepherdjerred.thestorm.rwf.app.store.RwfAnalyticsRead;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.rwf.domain.match.Outcome;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.RwfMatchMapper;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import io.papermc.paper.advancement.AdvancementDisplay;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.advancement.Advancement;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.json.JsonMapper;

final class StatsSignalListenerTest {

  private static final Logger LOG = LoggerFactory.getLogger(StatsSignalListenerTest.class);
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final StatsConfig CONFIG =
      new StatsConfig(
          "The Storm",
          "https://ts-mc.net",
          "STORM_STATS_INGEST_URL",
          "STORM_STATS_INGEST_TOKEN",
          15,
          60);

  @TempDir Path tempDir;

  private ServerMock server;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void recordsShardUpgradesSpellCastsAdvancementsMobLevelsAndRwfMatchCompletion() throws Exception {
    var now = Instant.parse("2026-11-22T18:00:00Z");
    var alice = server.addPlayer("Alice");

    var shardUpgrades = new ShardUpgrades();
    var spellCasts = new SpellCasts();
    var rwfCareers = new RwfCareers();
    var matchListenerRef = new AtomicReference<@Nullable Consumer<MatchNotification>>();
    MatchEvents matchEvents =
        listener -> {
          matchListenerRef.set(listener);
          return () -> matchListenerRef.set(null);
        };
    var arenaListenerRef = new AtomicReference<@Nullable Consumer<ArenaNotification>>();
    ArenaEvents arenaEvents =
        listener -> {
          arenaListenerRef.set(listener);
          return () -> arenaListenerRef.set(null);
        };

    var matchId = UUID.fromString("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff");
    var matchSummary =
        new RwfAnalyticsRead.MatchSummary(
            matchId,
            "courtyard",
            now.minusSeconds(180),
            now,
            180_000L,
            "blue",
            "ELIMINATION",
            2,
            2,
            List.of());
    var rwfAnalytics = mock(RwfAnalyticsRead.class);
    when(rwfAnalytics.matchDetail(matchId))
        .thenReturn(CompletableFuture.completedFuture(Optional.of(matchSummary)));

    var mobLevels = mock(MobLevels.class);
    when(mobLevels.levelOf(org.mockito.ArgumentMatchers.any())).thenReturn(OptionalInt.of(37));

    var services = new Services();
    services.provide(ShardUpgrades.class, shardUpgrades);
    services.provide(SpellCasts.class, spellCasts);
    services.provide(MatchEvents.class, matchEvents);
    services.provide(RwfCareers.class, rwfCareers);
    services.provide(ArenaEvents.class, arenaEvents);
    services.provide(RwfAnalyticsRead.class, rwfAnalytics);
    services.provide(MobLevels.class, mobLevels);

    try (var db = StormDatabase.open(tempDir.resolve("signals-test.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      var store = new JooqStatsStore(db);
      try (var service =
          new StatsService(
              new StatsService.Dependencies(
                  CONFIG, store, null, () -> CompletableFuture.completedFuture(true)),
              new StatsService.Clocks(() -> now, UUID::randomUUID, LOG))) {
        var ports = StatsPaperPorts.discover(services);
        var listener = new StatsSignalListener(server, service, ports, LOG);
        listener.subscribeAll();
        try {
          // 1. Shard upgrade attempts (upgraded + shattered)
          shardUpgrades.recordedAttempt(
              new ShardUpgrades.Attempt(
                  alice.getUniqueId(),
                  "NETHERITE_SWORD",
                  2,
                  3,
                  ShardUpgrades.Outcome.UPGRADED,
                  4,
                  "world"));
          shardUpgrades.recordedAttempt(
              new ShardUpgrades.Attempt(
                  alice.getUniqueId(),
                  "DIAMOND_CHESTPLATE",
                  3,
                  4,
                  ShardUpgrades.Outcome.SHATTERED,
                  6,
                  "world"));

          // 2. Spell casts
          spellCasts.cast(alice.getUniqueId(), "blink");
          spellCasts.cast(alice.getUniqueId(), "blink");
          spellCasts.cast(alice.getUniqueId(), "recall");

          // 3. Advancement unlocked (thestorm + vanilla + ignored recipe)
          listener.onAdvancementDone(
              advancementEvent(
                  alice, new NamespacedKey("thestorm", "a_survival/home"), "Spawn set", true));
          listener.onAdvancementDone(
              advancementEvent(
                  alice, new NamespacedKey("minecraft", "story/mine_stone"), "Stone Age", true));
          listener.onAdvancementDone(
              advancementEvent(
                  alice, new NamespacedKey("minecraft", "recipes/tools/pickaxe"), "Recipe", true));
          listener.onAdvancementDone(
              advancementEvent(
                  alice, new NamespacedKey("thestorm", "a_survival/hidden"), "Hidden", false));

          // 4. Mob combat with MobLevels
          var stateReader = new PlayerStateReader(server, ports, () -> now, GeoIpDatabase.empty());
          var combatListener = new StatsCombatListener(service, stateReader);
          var world = server.getWorld("world");
          assertThat(world).isNotNull();
          var zombie = world.spawn(new Location(world, 5, 70, 5), Zombie.class);
          zombie.setKiller(alice);
          combatListener.onEntityDeath(
              new EntityDeathEvent(
                  zombie, DamageSource.builder(DamageType.PLAYER_ATTACK).build(), List.of()));

          // 5. RWF match live -> ended triggers activeRwfMatches toggle & rwf_match_completed event
          assertThat(listener.activeRwfMatches()).isZero();
          Objects.requireNonNull(matchListenerRef.get())
              .accept(
                  new MatchNotification(
                      new MatchEvent.Tick(now, java.util.Map.of()),
                      List.of(),
                      new MatchSnapshot(
                          matchId,
                          MatchSnapshot.PhaseKind.LIVE,
                          now,
                          Optional.of("courtyard"),
                          List.of(TeamColor.RED, TeamColor.BLUE),
                          List.of(),
                          List.of(),
                          Optional.empty(),
                          Optional.empty(),
                          Optional.empty(),
                          Optional.empty())));
          assertThat(listener.activeRwfMatches()).isEqualTo(1);
          Objects.requireNonNull(matchListenerRef.get())
              .accept(
                  new MatchNotification(
                      new MatchEvent.Tick(now, java.util.Map.of()),
                      List.of(),
                      new MatchSnapshot(
                          matchId,
                          MatchSnapshot.PhaseKind.ENDED,
                          now,
                          Optional.of("courtyard"),
                          List.of(TeamColor.RED, TeamColor.BLUE),
                          List.of(),
                          List.of(),
                          Optional.empty(),
                          Optional.of(new Outcome.Winner(TeamColor.BLUE)),
                          Optional.empty(),
                          Optional.empty())));
          assertThat(listener.activeRwfMatches()).isZero();

          // 6. Classic Mob Arena run ended -> arena_run_completed + arenaRuns/arenaVictories
          listener.emitArenaRun(
              new com.shepherdjerred.thestorm.arena.app.ArenaHeadlines.Headline.RunEnded(
                  "colosseum",
                  "The Colosseum",
                  "T1",
                  List.of(
                      new com.shepherdjerred.thestorm.arena.app.ArenaHeadlines.Headline.Fighter(
                          alice.getUniqueId(), "Alice", 15))),
              true);

          // Wait for async SQLite writes to settle
          var counters = store.readPlayerCounters(alice.getUniqueId()).get();
          assertThat(counters.highestStormTier()).isEqualTo(3);
          assertThat(counters.highestMobLevel()).isEqualTo(37);
          assertThat(counters.arenaRuns()).isEqualTo(1);
          assertThat(counters.arenaVictories()).isEqualTo(1);
          assertThat(counters.spellCasts()).containsEntry("blink", 2).containsEntry("recall", 1);

          var events = store.pendingEvents(20).get();
          var types =
              events.stream()
                  .map(e -> JSON.readTree(e.eventJson()).required("type").asString())
                  .toList();
          assertThat(types)
              .containsExactly(
                  "shard_upgrade",
                  "shard_upgrade",
                  "advancement_unlocked",
                  "advancement_unlocked",
                  "combat_event",
                  "rwf_match_completed",
                  "arena_run_completed");

          var rwfJson = JSON.readTree(events.get(5).eventJson());
          assertThat(rwfJson.required("eventId").asString())
              .isEqualTo(RwfMatchMapper.deterministicEventId(matchId).toString());
          assertThat(rwfJson.required("mapId").asString()).isEqualTo("courtyard");
          assertThat(rwfJson.required("winnerTeam").asString()).isEqualTo("blue");

          var arenaJson = JSON.readTree(events.get(6).eventJson());
          assertThat(arenaJson.required("arenaId").asString()).isEqualTo("colosseum");
          assertThat(arenaJson.required("mode").asString()).isEqualTo("classic");
          assertThat(arenaJson.required("ominousTier").asInt()).isZero();
          assertThat(arenaJson.required("wavesCleared").asInt()).isEqualTo(15);
          assertThat(arenaJson.required("victory").asBoolean()).isTrue();

          var upgradedJson = JSON.readTree(events.get(0).eventJson());
          assertThat(upgradedJson.required("outcome").asString()).isEqualTo("upgraded");
          assertThat(upgradedJson.required("toTier").asInt()).isEqualTo(3);

          var shatteredJson = JSON.readTree(events.get(1).eventJson());
          assertThat(shatteredJson.required("outcome").asString()).isEqualTo("shattered");

          var stormAdvJson = JSON.readTree(events.get(2).eventJson());
          assertThat(stormAdvJson.required("namespace").asString()).isEqualTo("thestorm");
          assertThat(stormAdvJson.required("tab").asString()).isEqualTo("a_survival");
          assertThat(stormAdvJson.required("title").asString()).isEqualTo("Spawn set");

          var vanillaAdvJson = JSON.readTree(events.get(3).eventJson());
          assertThat(vanillaAdvJson.required("namespace").asString()).isEqualTo("minecraft");
          assertThat(vanillaAdvJson.required("tab").asString()).isEqualTo("vanilla");

          var combatJson = JSON.readTree(events.get(4).eventJson());
          assertThat(combatJson.required("combatKind").asString()).isEqualTo("pve_kill");
          assertThat(combatJson.required("mobLevel").asInt()).isEqualTo(37);

          // 5. ServerHealthSampler tick percentile calculation
          var percentiles =
              ServerHealthSampler.computeTickPercentiles(
                  new long[] {10_000_000L, 20_000_000L, 50_000_000L, 0L}, 15.0);
          assertThat(percentiles.avg()).isEqualTo(15.0);
          assertThat(percentiles.p95()).isEqualTo(50.0);
          assertThat(percentiles.max()).isEqualTo(50.0);

          // Verify RwfMatchMapper deterministic event ID
          assertThat(RwfMatchMapper.deterministicEventId(matchId))
              .isEqualTo(RwfMatchMapper.deterministicEventId(matchId));
        } finally {
          listener.close();
        }
        assertThat(matchListenerRef.get()).isNull();
        assertThat(arenaListenerRef.get()).isNull();
      }
    }
  }

  private static PlayerAdvancementDoneEvent advancementEvent(
      org.bukkit.entity.Player player, NamespacedKey key, String title, boolean hasDisplay) {
    var advancement = mock(Advancement.class);
    when(advancement.getKey()).thenReturn(key);
    if (hasDisplay) {
      var display = mock(AdvancementDisplay.class);
      when(display.title()).thenReturn(Component.text(title));
      when(advancement.getDisplay()).thenReturn(display);
    } else {
      when(advancement.getDisplay()).thenReturn(null);
    }
    return new PlayerAdvancementDoneEvent(player, advancement, Component.empty());
  }
}
