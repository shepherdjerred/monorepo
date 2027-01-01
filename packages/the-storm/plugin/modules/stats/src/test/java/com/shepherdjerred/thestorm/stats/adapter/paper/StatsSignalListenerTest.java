package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.ArenaRuns;
import com.shepherdjerred.thestorm.arena.app.EmeraldUse;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.snd.app.MatchEvents;
import com.shepherdjerred.thestorm.snd.app.MatchNotification;
import com.shepherdjerred.thestorm.snd.app.SndCareers;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.snd.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.snd.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.snd.domain.match.MatchSnapshot;
import com.shepherdjerred.thestorm.snd.domain.match.Outcome;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.ArenaRunMapper;
import com.shepherdjerred.thestorm.stats.app.SndMatchMapper;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import io.papermc.paper.advancement.AdvancementDisplay;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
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
    var rwfCareers = new SndCareers();
    var matchListenerRef = new AtomicReference<@Nullable Consumer<MatchNotification>>();
    MatchEvents matchEvents =
        listener -> {
          matchListenerRef.set(listener);
          return () -> matchListenerRef.set(null);
        };
    var arenaListenerRef = new AtomicReference<@Nullable Consumer<ArenaRun>>();
    ArenaRuns arenaRuns =
        listener -> {
          arenaListenerRef.set(listener);
          return () -> arenaListenerRef.set(null);
        };

    var matchId = UUID.fromString("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff");
    var matchSummary =
        new SndAnalyticsRead.MatchSummary(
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
    var rwfAnalytics = mock(SndAnalyticsRead.class);
    when(rwfAnalytics.matchDetail(matchId))
        .thenReturn(CompletableFuture.completedFuture(Optional.of(matchSummary)));

    var mobLevels = mock(MobLevels.class);
    when(mobLevels.levelOf(org.mockito.ArgumentMatchers.any())).thenReturn(OptionalInt.of(37));

    var services = new Services();
    services.provide(ShardUpgrades.class, shardUpgrades);
    services.provide(SpellCasts.class, spellCasts);
    services.provide(MatchEvents.class, matchEvents);
    services.provide(SndCareers.class, rwfCareers);
    services.provide(ArenaRuns.class, arenaRuns);
    services.provide(SndAnalyticsRead.class, rwfAnalytics);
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
                      new MatchEvent.Tick(now, Map.of()),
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
                      new MatchEvent.Tick(now, Map.of()),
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

          // 6. Finished arena runs -> arena_run_completed; only classic runs move arenaRuns
          var survivalRun = UUID.fromString("00000000-0000-4000-8000-0000000000ff");
          var bob = UUID.fromString("00000000-0000-4000-8000-00000000000b");
          Objects.requireNonNull(arenaListenerRef.get())
              .accept(
                  new ArenaRun(
                      UUID.randomUUID(),
                      new ArenaRun.Arena("colosseum", ArenaRun.Mode.CLASSIC),
                      new ArenaRun.Course(
                          now.minusSeconds(600), now, ArenaRun.Ending.WON, List.of()),
                      List.of(
                          new ArenaRun.Fighter(
                              new ArenaRun.Who(alice.getUniqueId(), "Alice", Optional.of("knight")),
                              new ArenaRun.Combat(15, 41, Map.of()),
                              new ArenaRun.Earned(155, 1, 0, 0),
                              ArenaRun.Progress.NONE),
                          new ArenaRun.Fighter(
                              new ArenaRun.Who(bob, "Bob", Optional.empty()),
                              new ArenaRun.Combat(9, 12, Map.of("unknown", 1)),
                              new ArenaRun.Earned(0, 0, 0, 0),
                              ArenaRun.Progress.NONE))));
          Objects.requireNonNull(arenaListenerRef.get())
              .accept(
                  new ArenaRun(
                      survivalRun,
                      new ArenaRun.Arena("rustworks", ArenaRun.Mode.SURVIVAL),
                      new ArenaRun.Course(
                          now.minusSeconds(300), now, ArenaRun.Ending.LEFT, List.of("foundry")),
                      List.of(
                          new ArenaRun.Fighter(
                              new ArenaRun.Who(alice.getUniqueId(), "Alice", Optional.of("medic")),
                              new ArenaRun.Combat(4, 23, Map.of("cave-spider", 1, "fall", 1)),
                              new ArenaRun.Earned(0, 0, 46, 86),
                              new ArenaRun.Progress(
                                  Map.of(
                                      EmeraldUse.DISTRICTS, new ArenaRun.Purchases(1, 20),
                                      EmeraldUse.BOXES, new ArenaRun.Purchases(2, 32),
                                      EmeraldUse.AUGMENTS, new ArenaRun.Purchases(1, 12)),
                                  1)))));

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
                  "arena_run_completed",
                  "arena_run_completed");

          var rwfJson = JSON.readTree(events.get(5).eventJson());
          assertThat(rwfJson.required("eventId").asString())
              .isEqualTo(SndMatchMapper.deterministicEventId(matchId).toString());
          assertThat(rwfJson.required("mapId").asString()).isEqualTo("courtyard");
          assertThat(rwfJson.required("winnerTeam").asString()).isEqualTo("blue");

          var arenaJson = JSON.readTree(events.get(6).eventJson());
          assertThat(arenaJson.required("arenaId").asString()).isEqualTo("colosseum");
          assertThat(arenaJson.required("mode").asString()).isEqualTo("classic");
          assertThat(arenaJson.required("ominousTier").asInt()).isZero();
          assertThat(arenaJson.required("wavesCleared").asInt()).isEqualTo(15);
          assertThat(arenaJson.required("victory").asBoolean()).isTrue();
          assertThat(arenaJson.required("startedAt").asString()).isEqualTo("2026-11-22T17:50:00Z");
          assertThat(arenaJson.required("players"))
              .isEqualTo(
                  JSON.readTree(
                      """
                      [{"uuid":"%s","name":"Alice","arenaClass":"knight","kills":41,"deaths":0,
                        "crystalsEarned":155,"vaultsClaimed":1,"survivalXp":0},
                       {"uuid":"%s","name":"Bob","arenaClass":null,"kills":12,"deaths":1,
                        "crystalsEarned":0,"vaultsClaimed":0,"survivalXp":0}]
                      """
                          .formatted(alice.getUniqueId(), bob)));

          var survivalJson = JSON.readTree(events.get(7).eventJson());
          assertThat(survivalJson.required("arenaId").asString()).isEqualTo("rustworks");
          assertThat(survivalJson.required("mode").asString()).isEqualTo("survival");
          assertThat(survivalJson.required("runId").asString()).isEqualTo(survivalRun.toString());
          assertThat(survivalJson.required("eventId").asString())
              .isEqualTo(ArenaRunMapper.eventId(survivalRun).toString());
          assertThat(survivalJson.required("survival"))
              .isEqualTo(JSON.readTree("{\"ending\":\"left\",\"districtsOpened\":[\"foundry\"]}"));
          assertThat(survivalJson.required("wavesCleared").asInt()).isEqualTo(4);
          assertThat(survivalJson.required("players"))
              .isEqualTo(
                  JSON.readTree(
                      """
                      [{"uuid":"%s","name":"Alice","arenaClass":"medic","kills":23,"deaths":2,
                        "crystalsEarned":0,"vaultsClaimed":0,"survivalXp":86,"emeraldsEarned":46,
                        "survival":{"roundReached":4,
                          "emeraldsSpent":{"districts":20,"boxes":32,"augments":12},
                          "districtsOpened":1,"boxPulls":2,
                          "upgrades":{"augments":1,"nodes":0,"boons":0,"talents":1},
                          "deathCauses":{"cave-spider":1,"fall":1}}}]
                      """
                          .formatted(alice.getUniqueId())));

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

          // Verify SndMatchMapper deterministic event ID
          assertThat(SndMatchMapper.deterministicEventId(matchId))
              .isEqualTo(SndMatchMapper.deterministicEventId(matchId));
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
