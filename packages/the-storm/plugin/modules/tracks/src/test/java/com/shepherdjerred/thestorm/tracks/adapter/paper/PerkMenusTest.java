package com.shepherdjerred.thestorm.tracks.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkItems;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkMenuHolder;
import com.shepherdjerred.thestorm.tracks.adapter.paper.ui.PerkMenus;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.domain.Explanations;
import com.shepherdjerred.thestorm.tracks.domain.TracksConfig;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.function.BooleanSupplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The {@code /perks} chest menu on MockBukkit, with a real SQLite store and fake economy and
 * LuckPerms: the overview, one track's levels, and CONFIRM buying through the purchase rules.
 */
final class PerkMenusTest {

  private static final int MECHANIC_CARD = PerkMenus.overviewSlot(Track.MECHANIC);

  @TempDir Path directory;

  private ServerMock server;
  private TracksTestPlugin plugin;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    TracksTestPlugin.directory = directory;
    plugin =
        MockBukkit.loadWith(
            TracksTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", TracksTestPlugin.class.getName()));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  /**
   * Ticks until {@code condition} holds. Database and economy futures finish off the main thread,
   * so this allows them a generous 20 seconds on a busy machine.
   */
  private void until(BooleanSupplier condition, String what) throws InterruptedException {
    for (var attempt = 0; attempt < 4_000; attempt++) {
      server.getScheduler().performOneTick();
      if (condition.getAsBoolean()) {
        return;
      }
      Thread.sleep(5);
    }
    fail("never saw %s", what);
  }

  private PlayerMock join(String name) throws InterruptedException {
    var player = server.addPlayer(name);
    until(() -> plugin.cache.progress(player.getUniqueId()).isPresent(), name + "'s tracks load");
    return player;
  }

  private void give(PlayerMock player, long crystals) {
    plugin.wallets.give(account(player), crystals);
  }

  private static AccountId account(PlayerMock player) {
    return new AccountId.Player(player.getUniqueId());
  }

  /** The open menu screen; MockBukkit has no top inventory until a chest is open. */
  private static Optional<PerkMenuHolder> holder(PlayerMock player) {
    var view = player.getOpenInventory();
    if (view.getType() != InventoryType.CHEST) {
      return Optional.empty();
    }
    return view.getTopInventory().getHolder() instanceof PerkMenuHolder menu
        ? Optional.of(menu)
        : Optional.empty();
  }

  private <T extends PerkMenuHolder> T await(PlayerMock player, Class<T> screen)
      throws InterruptedException {
    until(() -> holder(player).filter(screen::isInstance).isPresent(), screen.getSimpleName());
    return screen.cast(holder(player).orElseThrow());
  }

  private static ItemStack at(PlayerMock player, int slot) {
    return Objects.requireNonNull(player.getOpenInventory().getTopInventory().getItem(slot));
  }

  private static String name(ItemStack stack) {
    return plain(Objects.requireNonNull(stack.getItemMeta().displayName()));
  }

  /** The tooltip's lines joined by spaces, so wrapped sentences read whole. */
  private static String lore(ItemStack stack) {
    return String.join(
        " ",
        Optional.ofNullable(stack.lore()).orElseGet(List::of).stream()
            .map(PerkMenusTest::plain)
            .toList());
  }

  private InventoryClickEvent click(PlayerMock player, int slot) {
    var view = player.getOpenInventory();
    var event =
        new InventoryClickEvent(
            view,
            InventoryType.SlotType.CONTAINER,
            slot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    server.getPluginManager().callEvent(event);
    return event;
  }

  private static List<String> heard(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      lines.add(plain(message));
    }
    return lines;
  }

  private PerkMenuHolder.TrackView openMechanic(PlayerMock player) throws InterruptedException {
    server.dispatchCommand(player, "perks");
    await(player, PerkMenuHolder.Overview.class);
    click(player, MECHANIC_CARD);
    return await(player, PerkMenuHolder.TrackView.class);
  }

  @Test
  void perksOpensTheOverviewWithEveryTrack() throws Exception {
    var alice = join("Alice");
    give(alice, 1_500);

    server.dispatchCommand(alice, "perks");
    await(alice, PerkMenuHolder.Overview.class);

    assertThat(alice.getOpenInventory().getTopInventory().getSize())
        .isEqualTo(PerkMenus.OVERVIEW_SIZE);
    for (var track : Track.values()) {
      var card = at(alice, PerkMenus.overviewSlot(track));
      assertThat(lore(card)).contains("Untrained", "Next: I for 200 crystals", "Ready to train");
    }
    var mechanic = at(alice, MECHANIC_CARD);
    assertThat(mechanic.getType()).isEqualTo(Material.PISTON);
    assertThat(name(mechanic)).isEqualTo("Mechanic");
    assertThat(name(at(alice, PerkMenus.OVERVIEW_BALANCE))).isEqualTo("Crystals: 1,500 crystals");
    assertThat(heard(alice)).isEmpty();
  }

  @Test
  void theOverviewShowsThePrimaryTrackAndWhyOthersCannotBeBought() throws Exception {
    var alice = join("Alice");
    var admin = join("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "perks admin set Alice mechanic 1");
    until(() -> plugin.cache.level(alice.getUniqueId(), Track.MECHANIC) == 1, "Mechanic I");

    server.dispatchCommand(alice, "perks");
    await(alice, PerkMenuHolder.Overview.class);

    var mechanic = lore(at(alice, MECHANIC_CARD));
    assertThat(mechanic).contains("■□□□□  I / V", "★ Primary track", "Next: II for 400 crystals");
    var spellcaster = lore(at(alice, PerkMenus.overviewSlot(Track.SPELLCASTER)));
    assertThat(spellcaster).contains("Next: I for 300 crystals", "You need 300 crystals");
  }

  @Test
  void aTrackShowsItsFiveLevels() throws Exception {
    var alice = join("Alice");

    openMechanic(alice);

    assertThat(alice.getOpenInventory().getTopInventory().getSize())
        .isEqualTo(PerkMenus.TRACK_SIZE);
    var first = at(alice, PerkMenus.TRACK_FIRST_LEVEL);
    assertThat(first.getType()).isEqualTo(Material.YELLOW_STAINED_GLASS_PANE);
    assertThat(name(first)).isEqualTo("I · Apprentice");
    assertThat(lore(first)).contains("• Build switches.", "Next: 200 crystals");
    for (var level = 2; level <= Track.MAX_LEVEL; level++) {
      assertThat(at(alice, PerkMenus.TRACK_FIRST_LEVEL + level - 1).getType())
          .isEqualTo(Material.GRAY_STAINED_GLASS_PANE);
    }
    var buy = at(alice, PerkMenus.TRACK_BUY);
    assertThat(buy.getType()).isEqualTo(Material.BARRIER);
    assertThat(lore(buy)).contains("You need 200 crystals and have 0 crystals.");
  }

  @Test
  void confirmingBuysTheLevelAndRefreshesTheTrack() throws Exception {
    var alice = join("Alice");
    give(alice, 5_000);
    openMechanic(alice);
    assertThat(at(alice, PerkMenus.TRACK_BUY).getType()).isEqualTo(Material.EMERALD);

    click(alice, PerkMenus.TRACK_BUY);
    var confirm = await(alice, PerkMenuHolder.Confirm.class);
    assertThat(confirm.quote().level()).isEqualTo(1);
    assertThat(lore(at(alice, PerkMenus.CONFIRM_OFFER)))
        .contains("Price: 200 crystals", "It will be your primary track");
    assertThat(plugin.wallets.receipts()).isEmpty();

    click(alice, PerkMenus.CONFIRM);
    click(alice, PerkMenus.CONFIRM);
    until(() -> plugin.cache.level(alice.getUniqueId(), Track.MECHANIC) == 1, "Mechanic I");
    await(alice, PerkMenuHolder.TrackView.class);

    assertThat(plugin.wallets.balanceOf(account(alice))).isEqualTo(4_800);
    assertThat(plugin.wallets.receipts()).hasSize(1);
    assertThat(at(alice, PerkMenus.TRACK_FIRST_LEVEL).getType())
        .isEqualTo(Material.LIME_STAINED_GLASS_PANE);
    assertThat(at(alice, PerkMenus.TRACK_FIRST_LEVEL + 1).getType())
        .isEqualTo(Material.YELLOW_STAINED_GLASS_PANE);
    assertThat(heard(alice))
        .contains(
            "[Tracks]: You trained Mechanic I for 200 crystals.",
            "[Tracks]: Mechanic is now your primary track.");
  }

  @Test
  void aRefusedPurchaseSaysWhyAndChargesNothing() throws Exception {
    var alice = join("Alice");
    openMechanic(alice);

    click(alice, PerkMenus.TRACK_BUY);
    var lines = new ArrayList<String>();
    until(
        () -> {
          lines.addAll(heard(alice));
          return lines.contains("[Tracks]: You need 200 crystals and have 0 crystals.");
        },
        "the refusal");

    await(alice, PerkMenuHolder.TrackView.class);
    assertThat(plugin.wallets.receipts()).isEmpty();
    assertThat(plugin.cache.level(alice.getUniqueId(), Track.MECHANIC)).isZero();
  }

  @Test
  void clickingTheTrackHeaderOpensConfirmationWhenAffordable() throws Exception {
    var alice = join("Alice");
    give(alice, 5_000);
    openMechanic(alice);

    var header = at(alice, PerkMenus.TRACK_HEADER);
    assertThat(lore(header)).contains("Click to train Mechanic I (or click the emerald below).");

    click(alice, PerkMenus.TRACK_HEADER);
    var confirm = await(alice, PerkMenuHolder.Confirm.class);
    assertThat(confirm.quote().track()).isEqualTo(Track.MECHANIC);
    assertThat(confirm.quote().level()).isEqualTo(1);
  }

  @Test
  void clickingTheTrackHeaderExplainsWhyWhenBlocked() throws Exception {
    var alice = join("Alice");
    openMechanic(alice);

    var header = at(alice, PerkMenus.TRACK_HEADER);
    assertThat(lore(header)).contains("You need 200 crystals and have 0 crystals.");

    click(alice, PerkMenus.TRACK_HEADER);
    var lines = new ArrayList<String>();
    until(
        () -> {
          lines.addAll(heard(alice));
          return lines.contains("[Tracks]: You need 200 crystals and have 0 crystals.");
        },
        "the header refusal");
    assertThat(plugin.wallets.receipts()).isEmpty();
  }

  @Test
  void cancelReturnsToTheTrackWithoutBuying() throws Exception {
    var alice = join("Alice");
    give(alice, 5_000);
    openMechanic(alice);
    click(alice, PerkMenus.TRACK_BUY);
    await(alice, PerkMenuHolder.Confirm.class);

    click(alice, PerkMenus.CANCEL);

    await(alice, PerkMenuHolder.TrackView.class);
    assertThat(plugin.wallets.receipts()).isEmpty();
  }

  @Test
  void backReturnsToTheOverview() throws Exception {
    var alice = join("Alice");
    openMechanic(alice);

    click(alice, PerkMenus.TRACK_BACK);

    await(alice, PerkMenuHolder.Overview.class);
  }

  @Test
  void itemsCannotBeTakenFromTheMenu() throws Exception {
    var alice = join("Alice");
    server.dispatchCommand(alice, "perks");
    await(alice, PerkMenuHolder.Overview.class);

    assertThat(click(alice, PerkMenus.OVERVIEW_HELP).isCancelled()).isTrue();
    assertThat(click(alice, MECHANIC_CARD).isCancelled()).isTrue();
  }

  @Test
  void anIconThatIsNotAnItemStopsTheMenu() throws Exception {
    var shipped = Files.readString(TracksTestPlugin.SHIPPED_CONFIG);
    for (var bad : List.of("NOT_A_THING", "WATER", "AIR")) {
      var config =
          StrictYaml.parse(
                  "tracks.yml", shipped.replace("icon: BELL", "icon: " + bad), TracksConfig.class)
              .fold(value -> value, problems -> fail("did not parse: %s", problems));
      var explanations = new Explanations(config, amount -> amount + " crystals");

      assertThatThrownBy(() -> new PerkItems(config, explanations, InstantSource.system()))
          .as(bad)
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining("governor icon %s", bad);
    }
    var shippedConfig = ConfigFiles.load(TracksTestPlugin.SHIPPED_CONFIG, TracksConfig.class);
    assertThat(
            new PerkItems(
                shippedConfig,
                new Explanations(shippedConfig, Long::toString),
                InstantSource.system()))
        .isNotNull();
  }
}
