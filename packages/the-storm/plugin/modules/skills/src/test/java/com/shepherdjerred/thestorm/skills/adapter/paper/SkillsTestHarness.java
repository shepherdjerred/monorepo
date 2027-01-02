package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.skills.app.BlockMove;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.app.RankedSkillPlayer;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.app.SkillPreferencesStore;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.ShippedSkills;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** Shared MockBukkit fixture for Paper skill listener and ability tests. */
final class SkillsTestHarness implements AutoCloseable {

  final ServerMock server;
  final WorldMock world;
  final StormDatabase database;
  final MutableClock clock = new MutableClock(Instant.parse("2026-01-01T00:00:00Z"));
  final SealedWorlds sealed = new SealedWorlds();
  final RecordingLevels levels = new RecordingLevels();
  final InMemoryLoadoutStore loadouts = new InMemoryLoadoutStore();
  final InMemoryPreferencesStore preferences = new InMemoryPreferencesStore();
  final List<SkillLevelUp> levelUps = new ArrayList<>();
  final ModuleContext context;
  SkillRuntime.BlockBreakGuard blockBreakGuard = (_, _) -> true;
  SkillRuntime.StormItemGuard stormItemGuard = _ -> false;
  final GameCounters counters = new GameCounters(() -> Instant.parse("2026-01-01T00:00:00Z"));
  final SkillRuntime runtime;
  final AbilityManager abilities;

  SkillsTestHarness(Path directory) {
    this(directory, RandomGenerator.getDefault());
  }

  SkillsTestHarness(Path directory, RandomGenerator random) {
    this.server = MockBukkit.mock();
    this.world = this.server.addSimpleWorld("world");
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    this.database = StormDatabase.open(directory.resolve("t.db"));
    var services = new Services();
    services.provide(RareFinds.class, new RareFinds());
    services.provide(GameCounters.class, counters);
    this.context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            services,
            directory,
            clock,
            random,
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
    var stores = new SkillRuntime.Stores(levels, loadouts, preferences);
    var hooks =
        new SkillRuntime.Hooks(
            sealed,
            levelUps::add,
            (player, block) -> blockBreakGuard.canBreak(player, block),
            item -> stormItemGuard.isStormItem(item));
    this.runtime = new SkillRuntime(context, stores, ShippedSkills.config(), hooks);
    this.abilities = new AbilityManager(runtime);
  }

  PlayerMock playerIn(World world, String name) {
    var player = server.addPlayer(name);
    player.setGameMode(GameMode.SURVIVAL);
    player.teleport(new Location(world, 0.5, 5, 0.5));
    return player;
  }

  void setLevel(PlayerMock player, Skill skill, int level) {
    var existing = new EnumMap<Skill, Long>(Skill.class);
    existing.putAll(runtime.progress(player.getUniqueId()).experience());
    existing.put(skill, Experience.required(level));
    runtime.seedProgress(player.getUniqueId(), new SkillProgress(existing));
  }

  /** Drains and returns the plain text of every chat message {@code player} received. */
  static List<String> chat(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      lines.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return lines;
  }

  /** Drains and returns the plain text of every action bar {@code player} received. */
  static List<String> actionBar(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextActionBar(); message != null; message = player.nextActionBar()) {
      lines.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return lines;
  }

  @Override
  public void close() {
    MockBukkit.unmock();
    database.close();
  }

  static final class MutableClock implements InstantSource {
    private Instant now;

    MutableClock(Instant initial) {
      this.now = initial;
    }

    @Override
    public Instant instant() {
      return now;
    }

    void advanceSeconds(long seconds) {
      now = now.plusSeconds(seconds);
    }
  }

  static final class FixedRandom implements RandomGenerator {
    private double value;

    FixedRandom(double value) {
      this.value = value;
    }

    void set(double value) {
      this.value = value;
    }

    @Override
    public long nextLong() {
      return 0L;
    }

    @Override
    public double nextDouble() {
      return value;
    }
  }

  static final class RecordingLevels implements SkillLevels {

    final List<String> awards = new ArrayList<>();
    final Set<BlockPosition> placed = ConcurrentHashMap.newKeySet();

    @Override
    public CompletableFuture<SkillProgress> progress(UUID playerId) {
      return CompletableFuture.completedFuture(new SkillProgress(Map.of()));
    }

    @Override
    public CompletableFuture<Map<UUID, SkillProgress>> progressForAll(Collection<UUID> playerIds) {
      return CompletableFuture.completedFuture(Map.of());
    }

    @Override
    public CompletableFuture<List<RankedSkillPlayer>> top(int limit) {
      return CompletableFuture.completedFuture(List.of());
    }

    @Override
    public CompletableFuture<List<RankedSkillPlayer>> topBySkill(Skill skill, int limit) {
      return CompletableFuture.completedFuture(List.of());
    }

    @Override
    public CompletableFuture<SkillProgress> award(
        UUID playerId, String name, Skill skill, int experience) {
      awards.add(name + ":" + skill + ":" + experience);
      return CompletableFuture.completedFuture(new SkillProgress(Map.of(skill, (long) experience)));
    }

    @Override
    public CompletableFuture<Boolean> markPlaced(BlockPosition position) {
      return CompletableFuture.completedFuture(placed.add(position));
    }

    @Override
    public CompletableFuture<Boolean> wasPlacedAndForget(BlockPosition position) {
      return CompletableFuture.completedFuture(placed.remove(position));
    }

    @Override
    public CompletableFuture<Boolean> movePlaced(List<BlockMove> moves) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Integer> clearPlaced(List<BlockPosition> positions) {
      int cleared = 0;
      for (var position : positions) {
        if (placed.remove(position)) {
          cleared++;
        }
      }
      return CompletableFuture.completedFuture(cleared);
    }

    @Override
    public CompletableFuture<Boolean> launchFalling(BlockPosition source, UUID entityId) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> landFalling(UUID entityId, BlockPosition destination) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> forgetFalling(UUID entityId) {
      return CompletableFuture.completedFuture(false);
    }
  }

  static final class InMemoryLoadoutStore implements SkillLoadoutStore {
    private final Map<UUID, Map<Skill, SkillLoadout>> data = new HashMap<>();

    @Override
    public CompletableFuture<SkillLoadout> get(UUID playerId, Skill skill) {
      return CompletableFuture.completedFuture(
          data.getOrDefault(playerId, Map.of()).getOrDefault(skill, SkillLoadout.empty()));
    }

    @Override
    public CompletableFuture<Map<Skill, SkillLoadout>> getAll(UUID playerId) {
      return CompletableFuture.completedFuture(Map.copyOf(data.getOrDefault(playerId, Map.of())));
    }

    @Override
    public CompletableFuture<SkillLoadout> save(UUID playerId, Skill skill, SkillLoadout loadout) {
      data.computeIfAbsent(playerId, _ -> new EnumMap<>(Skill.class)).put(skill, loadout);
      return CompletableFuture.completedFuture(loadout);
    }
  }

  static final class InMemoryPreferencesStore implements SkillPreferencesStore {
    private final Map<UUID, SkillPreferences> data = new HashMap<>();

    @Override
    public CompletableFuture<SkillPreferences> get(UUID playerId) {
      return CompletableFuture.completedFuture(
          data.getOrDefault(playerId, SkillPreferences.defaults()));
    }

    @Override
    public CompletableFuture<SkillPreferences> save(UUID playerId, SkillPreferences preferences) {
      data.put(playerId, preferences);
      return CompletableFuture.completedFuture(preferences);
    }
  }
}
