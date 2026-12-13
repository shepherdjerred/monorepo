package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.seasonal.adapter.db.JooqSeasonalStore;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStore;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.ActivityRef;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.EventCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.Prize;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SurvivalRewardsTest {
  private static final Instant NOW = Instant.parse("2026-12-25T20:00:00Z");
  private static final EventCopy.Announcements LINES = new EventCopy.Announcements("r", "s", "l");
  private static final EventCopy COPY =
      new EventCopy("t", "m", "t", "j", LINES, LINES, new EventCopy.Forum("t", "b"));
  @TempDir Path directory;
  private final DoorVisitsTest.MainThread main = new DoorVisitsTest.MainThread();
  private final SealedWorlds sealed = new SealedWorlds();
  private ServerMock server;
  private SeasonalTestPlugin plugin;
  private StormDatabase database;
  private JooqSeasonalStore store;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    plugin =
        MockBukkit.loadWith(
            SeasonalTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SeasonalTestPlugin.class.getName()));
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("seasonal", getClass().getClassLoader());
    store = new JooqSeasonalStore(database);
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void failedPaymentRetriesTheSameKeyBeforeGivingMixedItems() {
    var wallet = new Payments();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, wallet);
    var player = server.addPlayer();
    recordClaim(runtime, player);
    deliveries.deliver(player);
    settle();
    assertThat(count(player)).isZero();
    assertThat(player.nextComponentMessage()).isNull();
    wallet.result.completeExceptionally(new IllegalStateException("wallet unavailable"));
    settle();
    wallet.result = new CompletableFuture<>();
    deliveries.deliver(player);
    settle();
    assertThat(wallet.requests).hasSize(2);
    assertThat(wallet.requests.getFirst()).isEqualTo(wallet.requests.getLast());
    wallet.succeed();
    settle();
    assertThat(count(player)).isEqualTo(2);
    assertThat(player.nextComponentMessage()).isNotNull();
    deliveries.deliver(player);
    settle();
    assertThat(count(player)).isEqualTo(2);
    assertThat(wallet.requests).hasSize(2);
  }

  @Test
  void aRefusedPaymentLeavesTheMixedClaimPendingWithoutItems() {
    var wallet = new Payments();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, wallet);
    var player = server.addPlayer();
    recordClaim(runtime, player);
    deliveries.deliver(player);
    settle();
    wallet.result.complete(Result.err(new EconomyError.SameAccount(new AccountId.Server())));
    settle();
    assertThat(count(player)).isZero();
    assertThat(player.nextComponentMessage()).isNull();
    assertThat(store.takePending(player.getUniqueId(), NOW).join()).hasSize(1);
  }

  @Test
  void rejoiningBeforePaymentCompletesDeliversToTheCurrentSurvivalBody() {
    var wallet = new Payments();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, wallet);
    var player = server.addPlayer();
    recordClaim(runtime, player);
    deliveries.deliver(player);
    settle();
    player.disconnect();
    var rejoined = new PlayerMock(server, player.getName(), player.getUniqueId());
    server.addPlayer(rejoined);
    deliveries.deliver(rejoined);
    settle();
    assertThat(count(rejoined)).isZero();
    wallet.succeed();
    settle();
    assertThat(count(player)).isZero();
    assertThat(count(rejoined)).isEqualTo(2);
    assertThat(wallet.requests.getFirst()).isEqualTo(wallet.requests.getLast());
  }

  @Test
  void deferredClaimsWaitForSurvivalAndAreRetriedAfterInventoryRestoration() {
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, new Payments());
    var player = server.addPlayer();
    recordItems(runtime, player);
    var creative = server.addSimpleWorld("creative");
    sealed.seal(creative);
    player.teleport(creative.getSpawnLocation());
    player.setGameMode(GameMode.CREATIVE);
    deliveries.deliver(player);
    settle();
    assertThat(count(player)).isZero();
    player.setGameMode(GameMode.SURVIVAL);
    deliveries.afterRestore(player);
    settle();
    assertThat(count(player)).isZero();
    player.teleport(server.getWorld("world").getSpawnLocation());
    deliveries.afterRestore(player);
    // A restore can overwrite inventory after the transition event returns.
    player.getInventory().clear();
    settle();
    assertThat(count(player)).isEqualTo(2);
  }

  @Test
  void aModeChangeDuringPaymentDefersItemsAndKeepsTheTransferKey() {
    var wallet = new Payments();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, wallet);
    var player = server.addPlayer();
    recordClaim(runtime, player);
    deliveries.deliver(player);
    settle();
    player.setGameMode(GameMode.CREATIVE);
    wallet.succeed();
    settle();
    assertThat(count(player)).isZero();
    player.setGameMode(GameMode.SURVIVAL);
    deliveries.afterRestore(player);
    settle();
    assertThat(count(player)).isEqualTo(2);
    assertThat(wallet.requests).hasSize(2);
    assertThat(wallet.requests.getFirst()).isEqualTo(wallet.requests.getLast());
  }

  @Test
  void placementsAndDeliveriesOnlyCountInUnsealedSurvival() {
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, new Payments());
    var bossBars = new com.shepherdjerred.thestorm.core.hud.BossBarTracker(_ -> true);
    var contributions = new Contributions(runtime, new GoalBars(runtime, bossBars), deliveries);
    var metrics = new MetricSignals(runtime, contributions, new OrdinaryKills(sealed));
    var player = server.addPlayer();
    var world = player.getWorld();
    var block = world.getBlockAt(0, 65, 0);
    block.setType(Material.LANTERN);
    var placement =
        new BlockPlaceEvent(
            block,
            block.getState(),
            block,
            new ItemStack(Material.LANTERN),
            player,
            true,
            EquipmentSlot.HAND);
    player.setGameMode(GameMode.CREATIVE);
    metrics.onPlace(placement);
    player.setGameMode(GameMode.SURVIVAL);
    sealed.seal(world);
    metrics.onPlace(placement);
    sealed.unseal(world.getName());
    metrics.onPlace(placement);
    contributions.flush();
    settle();
    assertThat(store.progress(player.getUniqueId(), ref(runtime)).join().tally()).isEqualTo(1);

    var deliveryRuntime = runtime(new Metric.Delivered(Set.of("ICE")));
    var donations =
        new Contributions(deliveryRuntime, new GoalBars(deliveryRuntime, bossBars), deliveries);
    var commands = new SeasonalCommands(deliveryRuntime, donations, () -> {}, () -> "");
    player.getInventory().setItemInMainHand(new ItemStack(Material.ICE, 4));
    player.setGameMode(GameMode.CREATIVE);
    commands.deliver(player);
    player.setGameMode(GameMode.SURVIVAL);
    sealed.seal(world);
    commands.deliver(player);
    assertThat(player.getInventory().getItemInMainHand().getAmount()).isEqualTo(4);
    sealed.unseal(world.getName());
    commands.deliver(player);
    donations.flush();
    settle();
    assertThat(player.getInventory().getItemInMainHand().isEmpty()).isTrue();
    assertThat(store.progress(player.getUniqueId(), ref(deliveryRuntime)).join().tally())
        .isEqualTo(5);
  }

  private SeasonalRuntime runtime(Metric metric) {
    var contest =
        new Activity.Contest(
            "lights",
            "Lights",
            metric,
            List.of(new Prize(1, 1, List.of(new Reward.Item("BREAD", 2)))));
    var event =
        new SeasonEvent(
            "winter_vigil", "Vigil", "winter", "12-24", "01-01", COPY, "", "", 0, List.of(contest));
    var config = new SeasonalConfig("world", "America/Los_Angeles", List.of(event));
    var time = InstantSource.fixed(NOW);
    var logger = ComponentLogger.logger("seasonal-test");
    var live = new LiveSwitch(null, time, main, logger);
    live.set(true);
    return new SeasonalRuntime(
        plugin,
        config,
        new ConfiguredCalendar(config, time, live),
        live,
        store,
        main,
        time,
        RandomGenerator.getDefault(),
        logger,
        sealed);
  }

  private Deliveries deliveries(SeasonalRuntime runtime, Payments wallet) {
    return new Deliveries(
        runtime,
        new RewardGiver(
            new RewardGiver.Ports(Optional.of(wallet), Optional.empty(), Optional.empty())));
  }

  private static ActivityRef ref(SeasonalRuntime runtime) {
    return runtime.active(Activity.Contest.class).getFirst().ref();
  }

  private void recordClaim(SeasonalRuntime runtime, Player player) {
    record(runtime, player, List.of(new Reward.Item("BREAD", 2), new Reward.Crystals(5)));
  }

  private void recordItems(SeasonalRuntime runtime, Player player) {
    record(runtime, player, List.of(new Reward.Item("BREAD", 2)));
  }

  private void record(SeasonalRuntime runtime, Player player, List<Reward> rewards) {
    store
        .visitDoor(
            new SeasonalStore.DoorVisit(
                ref(runtime),
                player.getUniqueId(),
                new DoorSchedule.Advent(),
                0,
                "event",
                rewards,
                NOW))
        .join();
  }

  private void settle() {
    for (var round = 0; round < 5; round++) {
      database.read(dsl -> true).join();
      main.drain();
    }
  }

  private static int count(Player player) {
    return player.getInventory().all(Material.BREAD).values().stream()
        .mapToInt(ItemStack::getAmount)
        .sum();
  }

  private static final class Payments implements Wallets {
    private final List<KeyedTransfer> requests = new ArrayList<>();
    private CompletableFuture<Result<Receipt, EconomyError>> result = new CompletableFuture<>();

    void succeed() {
      var request = requests.getFirst();
      result.complete(
          Result.ok(
              new Receipt(
                  1, request.from(), request.to(), request.amount(), request.reason(), NOW)));
    }

    @Override
    public CompletableFuture<Result<Receipt, EconomyError>> transferOnce(KeyedTransfer transfer) {
      requests.add(transfer);
      return result;
    }

    @Override
    public CompletableFuture<Money> balance(AccountId account, CurrencyId currency) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<Result<Receipt, EconomyError>> transfer(
        AccountId from, AccountId to, Money amount, String reason) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<Optional<Receipt>> receiptFor(UUID key) {
      throw new UnsupportedOperationException();
    }

    @Override
    public CompletableFuture<List<Standing>> top(CurrencyId currency, int limit) {
      throw new UnsupportedOperationException();
    }
  }
}
