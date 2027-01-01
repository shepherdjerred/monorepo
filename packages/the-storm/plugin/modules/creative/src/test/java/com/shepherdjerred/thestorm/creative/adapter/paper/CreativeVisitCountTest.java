package com.shepherdjerred.thestorm.creative.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.snapshot.PlayerSessions;
import com.shepherdjerred.thestorm.core.snapshot.ReturnLanding;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotFreeze;
import com.shepherdjerred.thestorm.core.world.DuelReadiness;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.creative.app.BodyStore;
import com.shepherdjerred.thestorm.creative.app.VisitBody;
import com.shepherdjerred.thestorm.creative.domain.BodyRole;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.random.RandomGenerator;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class CreativeVisitCountTest {

  /** Stored bodies held in memory, saved and read at once. */
  private static final class Bodies implements BodyStore {
    private CompletableFuture<Void> saving = CompletableFuture.completedFuture(null);
    private final List<VisitBody> stored = new ArrayList<>();

    @Override
    public CompletableFuture<Void> save(VisitBody body) {
      return saving.thenRun(() -> stored.add(body));
    }

    @Override
    public CompletableFuture<List<VisitBody>> load(UUID player) {
      return CompletableFuture.completedFuture(List.copyOf(stored));
    }

    @Override
    public CompletableFuture<Void> delete(UUID player) {
      stored.clear();
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> delete(UUID player, BodyRole role) {
      return CompletableFuture.completedFuture(null);
    }
  }

  /** Runs immediate work inline and exposes deferred recovery to the test. */
  private static final class InlineScheduler implements Scheduler {
    private final List<Runnable> deferred = new ArrayList<>();

    @Override
    public void runOnMainThread(Runnable task) {
      task.run();
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      deferred.add(task);
      return () -> deferred.remove(task);
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new UnsupportedOperationException("tests repeat nothing");
    }

    @Override
    public Executor mainThread() {
      return Runnable::run;
    }
  }

  @TempDir Path directory;

  private StormDatabase database;
  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private final Bodies bodies = new Bodies();
  private final Services services = new Services();
  private final InlineScheduler scheduler = new InlineScheduler();
  private WorldMock studio;
  private PlayerMock player;
  private CreativeSessions sessions;
  private Plugin plugin;
  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    studio = server.addSimpleWorld("creative");
    player = server.addPlayer("alice");
    services.provide(GameCounters.class, counters);
    services.provide(SealedWorlds.class, new SealedWorlds());
    plugin = MockBukkit.createMockPlugin("TheStorm");
    database = StormDatabase.open(directory.resolve("t.db"));
    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            scheduler,
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.fixed(Instant.EPOCH),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
    sessions =
        new CreativeSessions(
            new CreativeSessions.Parts(context, bodies, studio, SavedPlayerData.UNAVAILABLE));
    SnapshotFreeze.register(plugin, services.require(SealedWorlds.class).sessions());
    server.getPluginManager().registerEvents(new CreativeGuard(sessions, studio.getName()), plugin);
    counters.drain();
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void aVisitCannotBeAppliedToAnotherPlayer() {
    var body = CreativeBodies.capture(player, BodyRole.SURVIVAL, Instant.EPOCH);
    var other = server.addPlayer("bob");
    assertThatThrownBy(() -> CreativeBodies.apply(other, body, player.getServer()))
        .isInstanceOf(IllegalArgumentException.class);
  }

  static final class Veto implements Listener {
    @EventHandler
    void teleport(PlayerTeleportEvent event) {
      event.setCancelled(true);
    }
  }

  static final class ModeVeto implements Listener {
    @EventHandler
    void change(PlayerGameModeChangeEvent event) {
      event.setCancelled(true);
    }
  }

  @Test
  void vetoedModeChangeCannotExposeTheSurvivalInventoryInCreative() {
    player.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND));
    sessions.enter(player);
    player.getServer().getPluginManager().registerEvents(new ModeVeto(), plugin);
    sessions.leave(player);

    assertThat(player.getGameMode()).isEqualTo(GameMode.CREATIVE);
    assertThat(player.getWorld()).isEqualTo(studio);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isFalse();
    assertThat(services.require(SealedWorlds.class).sessions().occupied(player.getUniqueId()))
        .isTrue();
  }

  @Test
  void aFailedEntryNeverGrantsCreativeInSurvival() {
    player.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND));
    player.getServer().getPluginManager().registerEvents(new Veto(), plugin);
    sessions.enter(player);

    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(player.getInventory().getItemInMainHand().getType()).isEqualTo(Material.DIAMOND);
    assertThat(bodies.stored).isEmpty();
    assertThat(services.require(SealedWorlds.class).sessions().occupied(player.getUniqueId()))
        .isFalse();
  }

  @Test
  void leavingRetriesTheColdOriginWithoutAnExtraCommand() {
    var cold =
        new ReturnLanding() {
          boolean loading = true;

          @Override
          public Optional<Location> resolve(Player visitor, Optional<Location> original) {
            return loading ? Optional.empty() : original;
          }

          @Override
          public boolean preparing(UUID visitor) {
            return loading;
          }
        };
    server
        .getServicesManager()
        .register(ReturnLanding.class, cold, plugin, org.bukkit.plugin.ServicePriority.Normal);
    var original = ((org.bukkit.entity.Entity) player).getLocation();
    player.getInventory().addItem(ItemStack.of(Material.DIAMOND));
    sessions.enter(player);
    sessions.leave(player);
    assertThat(sessions.frozen(player.getUniqueId())).isTrue();
    assertThat(player.getInventory().isEmpty()).isTrue();
    cold.loading = false;
    scheduler.deferred.removeFirst().run();
    assertThat(player.getLocation()).isEqualTo(original);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isTrue();
    assertThat(sessions.frozen(player.getUniqueId())).isFalse();
  }

  @Test
  void aFailedExitKeepsTheCreativeBodyAndTheSurvivalSnapshotSeparate() {
    player.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND));
    sessions.enter(player);
    player.getServer().getPluginManager().registerEvents(new Veto(), plugin);
    sessions.leave(player);

    assertThat(player.getGameMode()).isEqualTo(GameMode.CREATIVE);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isFalse();
    assertThat(services.require(SealedWorlds.class).sessions().occupied(player.getUniqueId()))
        .isTrue();
  }

  @Test
  void anActiveSpellCannotBecomePermanentThroughACreativeSnapshot() {
    services.provide(DuelReadiness.class, player.getUniqueId()::equals);
    player.setAllowFlight(true);
    sessions.enter(player);

    assertThat(bodies.stored).isEmpty();
    assertThat(player.getWorld()).isNotEqualTo(studio);
  }

  @Test
  void anotherOwnerBlocksEntryEvenBeforeTheyMoveThePlayer() {
    var owners = services.require(SealedWorlds.class).sessions();
    owners.register(PlayerSessions.Mode.RWF, player.getUniqueId()::equals);
    sessions.enter(player);

    assertThat(bodies.stored).isEmpty();
    assertThat(player.getWorld()).isNotEqualTo(studio);
  }

  @Test
  void recoveryWaitsUntilTheOtherSnapshotOwnerHasReleasedThePlayer() {
    sessions.enter(player);
    sessions.quit(player);
    var owners = services.require(SealedWorlds.class).sessions();
    var held = new ArrayList<>(List.of(player.getUniqueId()));
    owners.register(PlayerSessions.Mode.ARENA, held::contains);
    player.getInventory().clear();
    sessions.joined(player);

    assertThat(owners.blocked(PlayerSessions.Mode.ARENA, player.getUniqueId())).isTrue();
    assertThat(player.getInventory().contains(Material.OAK_DOOR)).isFalse();
    assertThat(scheduler.deferred).hasSize(1);
    held.clear();
    scheduler.deferred.removeFirst().run();
    assertThat(owners.blocked(PlayerSessions.Mode.ARENA, player.getUniqueId())).isTrue();
    assertThat(player.getInventory().contains(Material.OAK_DOOR)).isFalse();
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(player.getWorld()).isNotEqualTo(studio);
    assertThat(scheduler.deferred).isEmpty();
  }

  @Test
  void aVisitThatOpensIsCounted() {
    sessions.enter(player);
    assertThat(services.require(SealedWorlds.class).sessions().occupied(player.getUniqueId()))
        .isTrue();

    assertThat(counters.drain().counts())
        .containsExactly(
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.CREATIVE_VISITS, "entered", "creative", Instant.EPOCH),
                1L));
  }

  @Test
  void aDelayedSaveFreezesExternalChangesUntilTheStudioCrossing() {
    var effect = new PotionEffect(PotionEffectType.SPEED, 410, 2);
    player.addPotionEffect(effect);
    bodies.saving = new CompletableFuture<>();
    sessions.enter(player);
    player.setGameMode(GameMode.SPECTATOR);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    bodies.saving.complete(null);
    assertThat(player.getWorld()).isEqualTo(studio);
    assertThat(player.getGameMode()).isEqualTo(GameMode.CREATIVE);
    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
    sessions.leave(player);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(player.getWorld()).isNotEqualTo(studio);
    assertThat(player.getPotionEffect(PotionEffectType.SPEED)).isEqualTo(effect);
  }

  @Test
  void failedSaveLeavesOriginalsUntouched() {
    player.getInventory().addItem(ItemStack.of(Material.DIAMOND));
    player.getEnderChest().addItem(ItemStack.of(Material.BOW));
    bodies.saving = new CompletableFuture<>();
    sessions.enter(player);
    assertThat(player.getWorld()).isNotEqualTo(studio);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isTrue();
    assertThat(player.getEnderChest().contains(Material.BOW)).isTrue();
    assertThat(sessions.frozen(player.getUniqueId())).isTrue();
    bodies.saving.completeExceptionally(new IllegalStateException("test failure"));
    assertThat(sessions.frozen(player.getUniqueId())).isFalse();
    assertThat(player.getInventory().contains(Material.DIAMOND)).isTrue();
    assertThat(player.getEnderChest().contains(Material.BOW)).isTrue();
    assertThat(bodies.stored).isEmpty();
  }

  @Test
  void delayedSaveCannotOpenCreativeAfterQuit() {
    bodies.saving = new CompletableFuture<>();
    sessions.enter(player);
    sessions.quit(player);
    bodies.saving.complete(null);
    assertThat(player.getWorld()).isNotEqualTo(studio);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(counters.drain().counts()).isEmpty();
  }

  @Test
  void reloadingWhileOnlineCannotTreatAnInMemoryMarkerAsADurableRestore() {
    sessions.enter(player);
    sessions.leave(player);
    sessions.shutdown();
    sessions.recoverOnline();
    assertThat(bodies.stored).hasSize(1);
    sessions.quit(player);
    sessions.joined(player);
    assertThat(bodies.stored).isEmpty();
  }

  @Test
  void reconnectRestoresOriginalLocationAndBelongingsWithoutCountingAVisit() {
    var here = ((org.bukkit.entity.Entity) player).getLocation();
    player.getInventory().addItem(ItemStack.of(Material.DIAMOND));
    player.getEnderChest().addItem(ItemStack.of(Material.BOW));
    sessions.enter(player);
    player.getInventory().addItem(ItemStack.of(Material.GOLD_BLOCK));
    sessions.quit(player);
    counters.drain();

    sessions.joined(player);
    assertThat(player.getLocation()).isEqualTo(here);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(player.getInventory().contains(Material.DIAMOND)).isTrue();
    assertThat(player.getEnderChest().contains(Material.BOW)).isTrue();
    assertThat(player.getInventory().contains(Material.GOLD_BLOCK)).isFalse();
    assertThat(counters.drain().counts()).isEmpty();
  }
}
