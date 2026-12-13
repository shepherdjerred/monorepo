package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.hud.BossBarTracker;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyError;
import com.shepherdjerred.thestorm.economy.app.KeyedTransfer;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Receipt;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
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
import com.shepherdjerred.thestorm.titles.app.TitleGrants;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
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
    main.runNext();
    assertThat(count(player)).isZero();
    assertThat(player.nextComponentMessage()).isNull();
    wallet.result.completeExceptionally(new IllegalStateException("wallet unavailable"));
    main.runNext();
    wallet.result = new CompletableFuture<>();
    deliveries.deliver(player);
    main.runNext();
    assertThat(wallet.requests).hasSize(2);
    assertThat(wallet.requests.getFirst()).isEqualTo(wallet.requests.getLast());
    wallet.succeed();
    finishDelivery();
    assertThat(count(player)).isEqualTo(2);
    assertThat(player.nextComponentMessage()).isNotNull();
    deliveries.deliver(player);
    main.runNext();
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
    main.runNext();
    wallet.result.complete(Result.err(new EconomyError.SameAccount(new AccountId.Server())));
    main.runNext();
    assertThat(count(player)).isZero();
    assertThat(player.nextComponentMessage()).isNull();
    assertThat(store.pending(player.getUniqueId()).join()).hasSize(1);
  }

  @Test
  void tokensAndTitlesSettleAfterCrystalsAndBeforeItems() {
    var wallet = new Payments();
    var titles = new Titles();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries =
        new Deliveries(
            runtime,
            new RewardGiver(
                new RewardGiver.Ports(
                    Optional.of(wallet), Optional.empty(), Optional.empty(), Optional.of(titles))));
    var player = server.addPlayer();
    record(
        runtime,
        player,
        List.of(
            new Reward.Item("BREAD", 2),
            new Reward.Crystals(5),
            new Reward.Tokens(7),
            new Reward.Title("vigil_keeper")));
    deliveries.deliver(player);
    main.runNext();
    assertThat(wallet.requests)
        .singleElement()
        .extracting(KeyedTransfer::amount)
        .isEqualTo(Money.crystals(5));
    var first = wallet.result;
    wallet.result = new CompletableFuture<>();
    first.complete(Payments.receipt(wallet.requests.getFirst()));
    assertThat(wallet.requests)
        .extracting(KeyedTransfer::amount)
        .containsExactly(Money.crystals(5), Money.festivalTokens(7));
    assertThat(titles.requests).isEmpty();
    wallet.result.complete(Payments.receipt(wallet.requests.getLast()));
    assertThat(titles.requests)
        .containsExactly(
            new Titles.Grant(player.getUniqueId(), "vigil_keeper", "seasonal winter_vigil 2026"));
    assertThat(count(player)).isZero();
    titles.result.complete(false);
    finishDelivery();
    assertThat(count(player)).isEqualTo(2);
  }

  @Test
  void rejoiningBeforePaymentCompletesDeliversToTheCurrentSurvivalBody() {
    var wallet = new Payments();
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, wallet);
    var player = server.addPlayer();
    recordClaim(runtime, player);
    deliveries.deliver(player);
    main.runNext();
    player.disconnect();
    var rejoined = new PlayerMock(server, player.getName(), player.getUniqueId());
    server.addPlayer(rejoined);
    deliveries.deliver(rejoined);
    main.runNext();
    assertThat(count(rejoined)).isZero();
    wallet.succeed();
    finishDelivery();
    finishDelivery();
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
    main.drain();
    assertThat(count(player)).isZero();
    player.setGameMode(GameMode.SURVIVAL);
    deliveries.afterRestore(player);
    main.runNext();
    assertThat(count(player)).isZero();
    player.teleport(server.getWorld("world").getSpawnLocation());
    deliveries.afterRestore(player);
    // A restore can overwrite inventory after the transition event returns.
    player.getInventory().clear();
    main.runNext();
    main.runNext();
    finishDelivery();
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
    main.runNext();
    player.setGameMode(GameMode.CREATIVE);
    wallet.succeed();
    main.runNext();
    assertThat(count(player)).isZero();
    player.setGameMode(GameMode.SURVIVAL);
    deliveries.afterRestore(player);
    main.runNext();
    main.runNext();
    finishDelivery();
    assertThat(count(player)).isEqualTo(2);
    assertThat(wallet.requests).hasSize(2);
    assertThat(wallet.requests.getFirst()).isEqualTo(wallet.requests.getLast());
  }

  @Test
  void placementsAndDeliveriesOnlyCountInUnsealedSurvival() {
    var runtime = runtime(new Metric.BlocksPlaced(Set.of("LANTERN")));
    var deliveries = deliveries(runtime, new Payments());
    var bossBars = new BossBarTracker(_ -> true);
    var contributions =
        new Contributions(runtime, new GoalBars(runtime, bossBars), deliveries, Optional.empty());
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
        new Contributions(
            deliveryRuntime, new GoalBars(deliveryRuntime, bossBars), deliveries, Optional.empty());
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
    var live = new LiveSwitch("Seasonal events", null, new LiveSwitch.Sources(time, main, logger));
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

  @Test
  void questContributionUsesTheSavedEligibilityWithoutLookingUpThePlayer() {
    var runtime = runtime(new Metric.QuestsCompleted(Set.of("hunt")));
    var quests = new Quests();
    var services = new Services();
    services.provide(SealedWorlds.class, sealed);
    services.provide(QuestCompletions.class, quests);
    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            main,
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.fixed(NOW),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
    var contributions =
        new Contributions(
            runtime,
            new GoalBars(runtime, context.hud().bossBars()),
            deliveries(runtime, new Payments()),
            Optional.empty());
    var eligible = new UUID(3, 1);
    var ineligible = new UUID(3, 2);
    try (var _ = SeasonalPaper.watchQuests(context, Set.of("hunt"), contributions).orElseThrow()) {
      quests.completion.accept(new QuestCompletions.Completed(eligible, "hunt", true));
      quests.completion.accept(new QuestCompletions.Completed(ineligible, "hunt", false));
      contributions.flush();
    }
    database.write(dsl -> true).join();
    assertThat(store.progress(eligible, ref(runtime)).join().tally()).isEqualTo(1);
    assertThat(store.progress(ineligible, ref(runtime)).join().tally()).isZero();
  }

  private Deliveries deliveries(SeasonalRuntime runtime, Payments wallet) {
    return new Deliveries(
        runtime,
        new RewardGiver(
            new RewardGiver.Ports(
                Optional.of(wallet), Optional.empty(), Optional.empty(), Optional.empty())));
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

  private void finishDelivery() {
    main.runNext();
    main.runNext();
  }

  private static int count(Player player) {
    return player.getInventory().all(Material.BREAD).values().stream()
        .mapToInt(ItemStack::getAmount)
        .sum();
  }

  private static final class Quests implements QuestCompletions {
    private Consumer<Completed> completion = _ -> {};

    @Override
    public Subscription subscribe(Consumer<QuestCompletions.Standing> listener) {
      throw new AssertionError("Seasonal activities subscribe to completions");
    }

    @Override
    public OptionalInt counted(UUID player) {
      return OptionalInt.empty();
    }

    @Override
    public boolean hasQuest(String id) {
      return id.equals("hunt");
    }

    @Override
    public Subscription onCompletion(Consumer<Completed> listener) {
      completion = listener;
      return () -> completion = _ -> {};
    }
  }

  private static final class Titles implements TitleGrants {
    private record Grant(UUID player, String title, String note) {}

    private final List<Grant> requests = new ArrayList<>();
    private final CompletableFuture<Boolean> result = new CompletableFuture<>();

    @Override
    public CompletableFuture<Boolean> grant(UUID player, String title, String note) {
      requests.add(new Grant(player, title, note));
      return result;
    }

    @Override
    public CompletableFuture<Void> grant(UUID player, String title, Instant at) {
      throw new AssertionError("The configured prize uses a grant with an audit note");
    }

    @Override
    public CompletableFuture<Void> grantSeasonal(
        UUID player, String title, String displayName, Instant at) {
      throw new AssertionError("The configured prize does not use a dynamic seasonal title");
    }

    @Override
    public CompletableFuture<Set<String>> granted(UUID player) {
      return CompletableFuture.completedFuture(Set.of());
    }

    @Override
    public boolean grantable(String title) {
      return title.equals("vigil_keeper");
    }
  }

  private static final class Payments implements Wallets {
    private final List<KeyedTransfer> requests = new ArrayList<>();
    private CompletableFuture<Result<Receipt, EconomyError>> result = new CompletableFuture<>();

    void succeed() {
      result.complete(receipt(requests.getFirst()));
    }

    private static Result<Receipt, EconomyError> receipt(KeyedTransfer request) {
      return Result.ok(
          new Receipt(1, request.from(), request.to(), request.amount(), request.reason(), NOW));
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
    public CompletableFuture<List<Wallets.Standing>> top(CurrencyId currency, int limit) {
      throw new UnsupportedOperationException();
    }
  }
}
