package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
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
import com.shepherdjerred.thestorm.seasonal.config.SeasonalYaml;
import com.shepherdjerred.thestorm.seasonal.domain.WorldOverlaySpec;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class SeasonalUpgradesTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/seasonal.yml");

  @TempDir Path directory;
  private ServerMock server;
  private SeasonalTestPlugin plugin;
  private StormDatabase database;
  private JooqSeasonalStore store;
  private final DoorVisitsTest.MainThread main = new DoorVisitsTest.MainThread();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    plugin =
        MockBukkit.loadWith(
            SeasonalTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SeasonalTestPlugin.class.getName()));
    database = StormDatabase.open(directory.resolve("seasonal-upgrades.db"));
    database.migrate("seasonal", getClass().getClassLoader());
    store = new JooqSeasonalStore(database);
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void winterVigilGracePeriodKeepsShopOpenJan2ToJan3AndClosesJan4() {
    var config = SeasonalYaml.load(SHIPPED);
    var vigil = config.event("winter_vigil").orElseThrow();

    assertThat(vigil.shopGraceDays()).isEqualTo(2);
    assertThat(vigil.commandAlias()).isEqualTo("vigil");
    assertThat(vigil.isShopOpenOn(LocalDate.of(2027, 1, 1))).isTrue();
    assertThat(vigil.gracePeriodOn(LocalDate.of(2027, 1, 1))).isEmpty();

    assertThat(vigil.isShopOpenOn(LocalDate.of(2027, 1, 2))).isTrue();
    assertThat(vigil.gracePeriodOn(LocalDate.of(2027, 1, 2))).isPresent();
    assertThat(vigil.expiredGraceOn(LocalDate.of(2027, 1, 2))).isEmpty();

    assertThat(vigil.isShopOpenOn(LocalDate.of(2027, 1, 3))).isTrue();
    assertThat(vigil.gracePeriodOn(LocalDate.of(2027, 1, 3))).isPresent();
    assertThat(vigil.expiredGraceOn(LocalDate.of(2027, 1, 3))).isEmpty();

    assertThat(vigil.isShopOpenOn(LocalDate.of(2027, 1, 4))).isFalse();
    assertThat(vigil.gracePeriodOn(LocalDate.of(2027, 1, 4))).isEmpty();
    assertThat(vigil.expiredGraceOn(LocalDate.of(2027, 1, 4))).isPresent();
  }

  @Test
  void currencyExpiryNotifiesDuringGraceAndSweepsBalancesAfterGraceCloses() {
    var config = SeasonalYaml.load(SHIPPED);
    var wallet = new FakeWallets();
    var player = server.addPlayer("Alice");
    wallet.credit(player.getUniqueId(), CurrencyId.VIGIL_EMBERS, 42);

    // Jan 2 (grace day 1): player gets join reminder, balance is NOT swept.
    var graceRuntime = runtimeAt(config, "2027-01-02T18:00:00Z");
    var graceExpiry =
        new SeasonalCurrencyExpiry(
            graceRuntime, Optional.of(wallet), Optional.empty(), ProductAnalytics.disabled());
    graceExpiry.notifyOnJoin(player);
    main.runNext();
    graceExpiry.reconcile();
    main.drain();

    var lines = messages(player);
    assertThat(lines)
        .anySatisfy(line ->
            assertThat(line)
                .contains("42 vigil_embers")
                .contains("/shop winter-vigil")
                .contains("Jan 4"));
    assertThat(wallet.balanceOf(player.getUniqueId(), CurrencyId.VIGIL_EMBERS)).isEqualTo(42);

    // Jan 4 (grace ended): balance is swept back to Server and recorded as expired.
    var expiryRuntime = runtimeAt(config, "2027-01-04T18:00:00Z");
    var expiry =
        new SeasonalCurrencyExpiry(
            expiryRuntime, Optional.of(wallet), Optional.empty(), ProductAnalytics.disabled());
    expiry.reconcile();
    // Drain callbacks across any recently ended events until winter_vigil's sweep completes.
    for (var step = 0; step < 30 && !store.isCurrencyExpired("winter_vigil", 2026).join(); step++) {
      main.runNext();
    }

    assertThat(wallet.balanceOf(player.getUniqueId(), CurrencyId.VIGIL_EMBERS)).isZero();
    assertThat(store.isCurrencyExpired("winter_vigil", 2026).join()).isTrue();
  }

  @Test
  void seasonalDoorsCommandShowsDirectionalCluesWithoutRawCoordinates() {
    var config = SeasonalYaml.load(SHIPPED);
    var runtime = runtimeAt(config, "2026-12-25T20:00:00Z");
    var commands =
        new SeasonalCommands(
            runtime,
            new Contributions(
                runtime,
                new GoalBars(
                    runtime, new com.shepherdjerred.thestorm.core.hud.BossBarTracker(_ -> true)),
                TestDeliveries.create(
                    runtime,
                    new RewardGiver(
                        new RewardGiver.Ports(
                            Optional.empty(),
                            Optional.empty(),
                            Optional.empty(),
                            Optional.empty()))),
                Optional.empty()),
            () -> {},
            () -> "");
    var player = server.addPlayer("Bob");
    commands.doors(player);
    main.runNext();

    var lines = messages(player);
    assertThat(lines).anyMatch(line -> line.contains("East Market Square"));
    assertThat(lines).anyMatch(line -> line.contains("Wizard's Tower"));
    assertThat(lines).anyMatch(line -> line.contains("Opens Dec 26"));
    // Directional clues only — never expose raw x/y/z coordinates like "-28, 72, -34" or "18, 63,
    // 7".
    assertThat(lines)
        .noneMatch(line -> line.contains("-28") || line.contains("-52") || line.contains("69, 69"));
  }

  @Test
  void interactiveSeasonalItemsGrantEffectsAndRespectCooldowns() {
    var config = SeasonalYaml.load(SHIPPED);
    var runtime = runtimeAt(config, "2026-12-25T20:00:00Z");
    var listener = new SeasonalItemsListener(runtime, ProductAnalytics.disabled());
    var player = server.addPlayer("Carol");

    // Spiced Winter Cocoa consumes 1 item and grants warmth effects.
    var cocoa = listener.createItem(SeasonalItemsListener.WINTER_COCOA, 2);
    player.getInventory().setItemInMainHand(cocoa);
    listener.onInteract(
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_AIR,
            cocoa,
            null,
            org.bukkit.block.BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(player.getInventory().getItemInMainHand().getAmount()).isEqualTo(1);
    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isTrue();
    assertThat(player.hasPotionEffect(PotionEffectType.REGENERATION)).isTrue();

    // Everfrost Bell buffs nearby players and respects cooldown.
    var bell = listener.createItem(SeasonalItemsListener.EVERFROST_BELL, 1);
    player.getInventory().setItemInMainHand(bell);
    messages(player);
    listener.onInteract(
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_AIR,
            bell,
            null,
            org.bukkit.block.BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(player.hasPotionEffect(PotionEffectType.ABSORPTION)).isTrue();
    listener.onInteract(
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_AIR,
            bell,
            null,
            org.bukkit.block.BlockFace.SELF,
            EquipmentSlot.HAND));
    assertThat(messages(player)).anyMatch(line -> line.contains("Wait "));
  }

  @Test
  void disabledWorldOverlayStaysPausedAndLeavesChunksUntouchedDuringActiveWindow() {
    var config = SeasonalYaml.load(SHIPPED);
    var runtime = runtimeAt(config, "2026-12-24T18:00:00Z");
    var world = server.getWorld("world");
    assertThat(world).isNotNull();
    var block = world.getBlockAt(10, 65, 10);
    block.setType(org.bukkit.Material.AIR);

    var spec =
        new WorldOverlaySpec(
            new WorldOverlaySpec.Meta("spawn-winter-snow", "world", false, true),
            new WorldOverlaySpec.Window("12-21", "01-24"),
            new WorldOverlaySpec.Region(
                new WorldOverlaySpec.Box(
                    new WorldOverlaySpec.Pos(-20, 50, -20), new WorldOverlaySpec.Pos(20, 80, 20)),
                List.of()),
            new WorldOverlaySpec.Layers(
                new WorldOverlaySpec.BlockLayer(
                    List.of("minecraft:air", "minecraft:snow_block"),
                    List.of(
                        new WorldOverlaySpec.BlockDelta(
                            new WorldOverlaySpec.Pos(10, 65, 10), 0, 1))),
                new WorldOverlaySpec.BiomeLayer(List.of(), List.of())));
    var overlay = SeasonalWorldOverlay.create(runtime, new ChunkTickets(plugin), List.of(spec));

    overlay.reconcileLoaded();
    main.drain();
    assertThat(block.getType()).isEqualTo(org.bukkit.Material.AIR);
    assertThat(overlay.reconcileCommand()).isEqualTo("SEASONAL_WORLD PAUSED");
  }

  private SeasonalRuntime runtimeAt(
      com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig config, String isoInstant) {
    var time = InstantSource.fixed(Instant.parse(isoInstant));
    var logger = ComponentLogger.logger("seasonal-upgrades-test");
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
        new SealedWorlds(),
        ProductAnalytics.disabled());
  }

  private static List<String> messages(org.mockbukkit.mockbukkit.entity.PlayerMock player) {
    var plain = PlainTextComponentSerializer.plainText();
    var out = new ArrayList<String>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage()) {
      out.add(plain.serialize(next));
    }
    return out;
  }

  private static final class FakeWallets implements Wallets {
    private final Map<String, Long> balances = new HashMap<>();

    void credit(UUID player, CurrencyId currency, long amount) {
      balances.merge(player + ":" + currency.key(), amount, Long::sum);
    }

    long balanceOf(UUID player, CurrencyId currency) {
      return balances.getOrDefault(player + ":" + currency.key(), 0L);
    }

    @Override
    public CompletableFuture<Money> balance(AccountId account, CurrencyId currency) {
      if (account instanceof AccountId.Player(var uuid)) {
        return CompletableFuture.completedFuture(Money.of(currency, balanceOf(uuid, currency)));
      }
      return CompletableFuture.completedFuture(Money.zero(currency));
    }

    @Override
    public CompletableFuture<Result<Receipt, EconomyError>> transfer(
        AccountId from, AccountId to, Money amount, String reason) {
      return apply(from, to, amount, reason);
    }

    @Override
    public CompletableFuture<Result<Receipt, EconomyError>> transferOnce(KeyedTransfer transfer) {
      return apply(transfer.from(), transfer.to(), transfer.amount(), transfer.reason());
    }

    private CompletableFuture<Result<Receipt, EconomyError>> apply(
        AccountId from, AccountId to, Money amount, String reason) {
      if (from instanceof AccountId.Player(var uuid)) {
        var key = uuid + ":" + amount.currency().key();
        balances.put(key, Math.max(0L, balances.getOrDefault(key, 0L) - amount.amount()));
      }
      if (to instanceof AccountId.Player(var uuid)) {
        credit(uuid, amount.currency(), amount.amount());
      }
      return CompletableFuture.completedFuture(
          Result.ok(new Receipt(1, from, to, amount, reason, Instant.EPOCH)));
    }

    @Override
    public CompletableFuture<Optional<Receipt>> receiptFor(UUID key) {
      return CompletableFuture.completedFuture(Optional.empty());
    }

    @Override
    public CompletableFuture<List<Standing>> top(CurrencyId currency, int limit) {
      var list = new ArrayList<Standing>();
      for (var entry : balances.entrySet()) {
        if (entry.getKey().endsWith(":" + currency.key()) && entry.getValue() > 0) {
          var uuid = UUID.fromString(entry.getKey().substring(0, entry.getKey().indexOf(':')));
          list.add(new Standing(new AccountId.Player(uuid), Money.of(currency, entry.getValue())));
        }
      }
      return CompletableFuture.completedFuture(List.copyOf(list));
    }
  }
}
