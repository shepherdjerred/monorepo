package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.core.snapshot.PlayerSessions;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Objects;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.WorldCreator;
import org.bukkit.block.BlockFace;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.potion.PotionEffectType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * The spells module end to end on MockBukkit with a real SQLite store: enable, {@code /spells
 * bind}, casting a focus, paying reagents, cooldowns and the scroll port.
 */
final class SpellsModuleTest {

  @TempDir Path directory;

  private ServerMock server;
  private SpellsTestPlugin plugin;
  private SpellBindMessages messages;

  @BeforeEach
  void start() throws InterruptedException {
    server = MockBukkit.mock();
    messages = new SpellBindMessages(this::tick);
    server.addSimpleWorld("world");
    SpellsTestPlugin.directory = directory;
    plugin =
        MockBukkit.loadWith(
            SpellsTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SpellsTestPlugin.class.getName()));
    // Let the stored state load (off the main thread) and open casting.
    settle();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private void settle() throws InterruptedException {
    for (var tick = 0; tick < 40; tick++) {
      tick();
    }
  }

  private void tick() throws InterruptedException {
    server.getScheduler().performOneTick();
    Thread.sleep(5);
  }

  private PlayerMock spellcaster(int level) {
    var player = server.addPlayer();
    for (var tier = 1; tier <= level; tier++) {
      player.addAttachment(plugin, Track.SPELLCASTER.permission(tier), true);
    }
    return player;
  }

  private ItemStack focusIn(PlayerMock player) {
    return Arrays.stream(player.getInventory().getStorageContents())
        .filter(Objects::nonNull)
        .filter(item -> item.getType() == Material.PAPER)
        .findFirst()
        .orElseGet(() -> fail("no focus in %s's inventory", player.getName()));
  }

  private void rightClick(PlayerMock player, ItemStack item) {
    player.getInventory().setItemInMainHand(item);
    server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(
                player, Action.RIGHT_CLICK_AIR, item, null, BlockFace.SELF, EquipmentSlot.HAND));
  }

  @Test
  void aSpellcasterBindsAFocusForASpellTheyKnow() {
    var player = spellcaster(1);

    messages.bind(player, "haste");

    assertThat(messages.said(player)).anyMatch(line -> line.contains("haste focus is ready"));
    var focus = focusIn(player);
    assertThat(plugin.services.require(SpellScrolls.class).spellOf(focus)).contains("haste");
  }

  @Test
  void aSpellAboveTheCastersTierCannotBeBound() {
    var player = spellcaster(1);

    messages.bind(player, "wall");

    assertThat(messages.said(player)).anyMatch(line -> line.contains("You need Spellcaster II"));
    assertThat(player.getInventory().contains(Material.PAPER)).isFalse();
  }

  @Test
  void aQuestSpellNeedsLearning() {
    var player = spellcaster(3);

    messages.bind(player, "blink");
    assertThat(messages.said(player)).anyMatch(line -> line.contains("not learned"));

    player.addAttachment(plugin, SpellScrolls.learnedPermission("blink"), true);
    messages.bind(player, "blink");
    assertThat(messages.said(player)).anyMatch(line -> line.contains("blink focus is ready"));
  }

  @Test
  void rebindingLeavesOneFocusAndKillsTheOldOne() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    var first = focusIn(player).clone();
    messages.bind(player, "haste");
    messages.said(player);

    var foci =
        Arrays.stream(player.getInventory().getStorageContents())
            .filter(Objects::nonNull)
            .filter(item -> item.getType() == Material.PAPER)
            .toList();
    assertThat(foci).hasSize(1);

    // A copy of the first focus (say, from a duplication glitch) crumbles when used.
    player.getInventory().addItem(ItemStack.of(Material.REDSTONE, 64));
    rightClick(player, first);
    assertThat(messages.said(player)).anyMatch(line -> line.contains("faded"));
    assertThat(player.getInventory().getItemInMainHand().isEmpty()).isTrue();
    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
  }

  @Test
  void castingPaysReagentsAndStartsTheCooldown() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    var focus = focusIn(player);
    player.getInventory().setItem(20, ItemStack.of(Material.REDSTONE, 20));
    messages.said(player);

    rightClick(player, focus);

    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isTrue();
    assertThat(player.getInventory().getItem(20)).isEqualTo(ItemStack.of(Material.REDSTONE, 5));
    assertThat(player.getCooldown(focus)).isPositive();

    // The same click reported twice is silent; the cooldown still holds.
    rightClick(player, focus);
    assertThat(player.getInventory().getItem(20)).isEqualTo(ItemStack.of(Material.REDSTONE, 5));
  }

  @Test
  void aPendingBodySwapBlocksBindingAndScrollReadsEvenBeforeTeleport() {
    var player = spellcaster(1);
    plugin.sealed.sessions().register(PlayerSessions.Mode.CREATIVE, player.getUniqueId()::equals);

    player.performCommand("spells bind haste");
    assertThat(messages.said(player))
        .anyMatch(line -> line.contains("Magic does not work in this world."));
    assertThat(read(player, scroll("haste")).isCancelled()).isTrue();
    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
  }

  @Test
  void nothingIsCastInASealedWorld() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    var focus = focusIn(player);
    player.getInventory().setItem(20, ItemStack.of(Material.REDSTONE, 20));
    plugin.sealed.seal("arena");
    var arena = server.addSimpleWorld("arena");
    player.teleport(new Location(arena, 0.5, 5, 0.5));
    messages.said(player);

    rightClick(player, focus);

    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
    assertThat(player.getInventory().getItem(20)).isEqualTo(ItemStack.of(Material.REDSTONE, 20));
    assertThat(player.getCooldown(focus)).isZero();
    assertThat(messages.said(player))
        .anyMatch(line -> line.contains("Magic does not work in this world."));
  }

  @Test
  void recallRefusesAMarkWhoseWorldWasSealedLater() throws InterruptedException {
    var player = spellcaster(1);
    // MockBukkit keys every simple world minecraft:overworld; a Mark needs its own world key.
    var arena = new WorldMock(WorldCreator.ofKey(NamespacedKey.minecraft("arena")));
    server.addWorld(arena);
    player.teleport(new Location(arena, 0.5, 5, 0.5));
    messages.bind(player, "mark");
    player.getInventory().setItem(20, ItemStack.of(Material.REDSTONE, 40));
    player.getInventory().setItem(21, ItemStack.of(Material.LAPIS_LAZULI, 20));
    var markFocus = focusIn(player);
    rightClick(player, markFocus);
    settle();
    assertThat(messages.said(player)).anyMatch(line -> line.contains("Marked"));

    plugin.sealed.seal("arena");
    player.teleport(new Location(server.getWorld("world"), 100.5, 5, 100.5));
    player.getInventory().remove(markFocus);
    messages.bind(player, "recall");
    var recall = focusIn(player);
    messages.said(player);

    rightClick(player, recall);

    assertThat(player.getWorld().getName()).isEqualTo("world");
    // Mark took 15 redstone; a refused Recall takes nothing more (foci share one item cooldown).
    assertThat(player.getInventory().getItem(20)).isEqualTo(ItemStack.of(Material.REDSTONE, 25));
    assertThat(messages.said(player))
        .anyMatch(line -> line.contains("Your Mark lies in a world closed to magic."));
  }

  @Test
  void aPersistedMarkKeepsItsReservedPaymentWhenInventoryChanges() throws InterruptedException {
    var player = spellcaster(1);
    messages.bind(player, "mark");
    var focus = focusIn(player);
    player.getInventory().setItem(20, ItemStack.of(Material.REDSTONE, 20));
    player.getInventory().setItem(21, ItemStack.of(Material.LAPIS_LAZULI, 20));
    messages.said(player);

    rightClick(player, focus);
    assertThat(player.getInventory().getItem(20)).isEqualTo(ItemStack.of(Material.REDSTONE, 5));
    assertThat(player.getInventory().getItem(21)).isEqualTo(ItemStack.of(Material.LAPIS_LAZULI, 5));
    player.getInventory().setItem(20, null);
    player.getInventory().setItem(21, null);
    settle();

    assertThat(messages.said(player)).anyMatch(line -> line.contains("Marked"));
    assertThat(player.getCooldown(focus)).isPositive();
  }

  @Test
  void withoutReagentsNothingHappens() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    messages.said(player);

    rightClick(player, focusIn(player));

    assertThat(player.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
    assertThat(messages.said(player)).anyMatch(line -> line.contains("You need 15 redstone more"));
  }

  @Test
  void someoneElsesFocusDoesNotCast() {
    var owner = spellcaster(1);
    messages.bind(owner, "haste");
    var focus = focusIn(owner);
    var thief = spellcaster(5);
    thief.getInventory().addItem(ItemStack.of(Material.REDSTONE, 64));
    messages.said(thief);

    rightClick(thief, focus);

    assertThat(thief.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
    assertThat(messages.said(thief)).anyMatch(line -> line.contains("bound to someone else"));
  }

  @Test
  void spellsListPagesThroughEverySpellOnce() {
    var player = spellcaster(2);
    var listed = new ArrayList<String>();

    for (var page = 1; ; page++) {
      player.performCommand("spells list " + page);
      var lines = messages.said(player);
      lines.stream()
          .filter(line -> line.startsWith(" "))
          .map(line -> line.strip().substring(0, line.strip().indexOf(' ')))
          .forEach(listed::add);
      assertThat(lines.stream().filter(line -> line.startsWith(" ")))
          .hasSizeLessThanOrEqualTo(SpellsCommand.LIST_PAGE);
      var next = "Next: /spells list " + (page + 1);
      if (lines.stream().noneMatch(line -> line.contains(next))) {
        break;
      }
    }

    assertThat(listed)
        .containsExactlyElementsOf(Arrays.stream(SpellKind.values()).map(SpellKind::id).toList());
    player.performCommand("spells list 99");
    assertThat(messages.said(player)).anyMatch(line -> line.contains("There is no page 99"));
  }

  @Test
  void spellAliasHelpDescribesTheMenuAndPagedList() {
    var player = spellcaster(2);

    player.performCommand("magic ?");

    assertThat(messages.said(player))
        .anyMatch(line -> line.contains("Open the spell menu on your Spellcaster tier."))
        .anyMatch(line -> line.contains("/spells list [page]"));
  }

  @Test
  void spellsOpensTheMenuOnTheCastersTierAndClickingASpellBindsIt() {
    var player = spellcaster(2);

    player.performCommand("spells");

    var menu = menuOf(player);
    assertThat(menu.tier()).isEqualTo(2);
    assertThat(menu.spellAt(SpellMenu.FIRST_SPELL)).isPresent();

    click(player, SpellMenu.FIRST_TAB + 4);
    assertThat(menuOf(player).tier()).isEqualTo(5);

    click(player, SpellMenu.FIRST_TAB);
    var tierOne = menuOf(player);
    var haste = SpellMenu.FIRST_SPELL + 2;
    assertThat(tierOne.spellAt(haste)).contains(SpellKind.HASTE);
    click(player, haste);
    messages.settleUntilHeard(player, "haste focus is ready");

    assertThat(plugin.services.require(SpellScrolls.class).spellOf(focusIn(player)))
        .contains("haste");
  }

  private static SpellMenuHolder menuOf(PlayerMock player) {
    if (player.getOpenInventory().getTopInventory().getHolder() instanceof SpellMenuHolder menu) {
      return menu;
    }
    return fail("%s has no spell menu open", player.getName());
  }

  private void click(PlayerMock player, int slot) {
    server
        .getPluginManager()
        .callEvent(
            new InventoryClickEvent(
                player.getOpenInventory(),
                InventoryType.SlotType.CONTAINER,
                slot,
                ClickType.LEFT,
                InventoryAction.PICKUP_ALL));
  }

  /** Another plugin that cancels every read after the spells module has prepared it. */
  static final class Veto implements Listener {
    @EventHandler(priority = EventPriority.HIGHEST)
    void veto(PlayerItemConsumeEvent event) {
      event.setCancelled(true);
    }
  }

  private PlayerItemConsumeEvent read(PlayerMock player, ItemStack scroll) {
    player.getInventory().setItemInMainHand(scroll);
    var event = new PlayerItemConsumeEvent(player, scroll, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(event);
    return event;
  }

  private ItemStack scroll(String spell) {
    return plugin.services.require(SpellScrolls.class).scroll(spell, 1).orElseThrow();
  }

  @Test
  void readingDoesNotActivateTheTargetBlockOrBypassAUseVeto() {
    var reader = server.addPlayer();
    var scroll = scroll("haste");
    var block = reader.getLocation().getBlock();
    var click =
        new PlayerInteractEvent(
            reader, Action.RIGHT_CLICK_BLOCK, scroll, block, BlockFace.UP, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(click);
    assertThat(click.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(click.useItemInHand()).isNotEqualTo(Event.Result.DENY);
    click.setUseItemInHand(Event.Result.DENY);
    server.getPluginManager().callEvent(click);
    assertThat(click.useItemInHand()).isEqualTo(Event.Result.DENY);
  }

  @Test
  void aScrollMustBeHeldAndConsumableToCast() {
    var reader = server.addPlayer();
    var scroll = scroll("haste");
    reader.getInventory().setItemInMainHand(ItemStack.of(Material.PAPER));
    var event = new PlayerItemConsumeEvent(reader, scroll, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isTrue();
    assertThat(reader.hasPotionEffect(PotionEffectType.SPEED)).isFalse();

    reader.setGameMode(GameMode.CREATIVE);
    assertThat(read(reader, scroll).isCancelled()).isTrue();
    assertThat(reader.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
  }

  @Test
  void aScrollIsConsumedOnlyWhenItsSpellGoesOff() {
    var reader = server.addPlayer();

    var first = read(reader, scroll("haste"));
    assertThat(first.isCancelled()).isFalse();
    assertThat(reader.hasPotionEffect(PotionEffectType.SPEED)).isTrue();

    // Haste is cooling down: the second read is refused and the scroll is kept.
    var second = read(reader, scroll("haste"));
    assertThat(second.isCancelled()).isTrue();
  }

  @Test
  void aScrollReadCancelledByAnotherPluginCastsNothing() {
    server.getPluginManager().registerEvents(new Veto(), plugin);
    var reader = server.addPlayer();

    read(reader, scroll("haste"));

    assertThat(reader.hasPotionEffect(PotionEffectType.SPEED)).isFalse();
  }

  @Test
  void aFocusIsNotAScroll() {
    var player = spellcaster(1);
    messages.bind(player, "haste");

    assertThat(read(player, focusIn(player)).isCancelled()).isTrue();
  }

  @Test
  void bindingIntoAFullInventoryIsRefusedBeforeAnythingIsRemoved() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    var focus = focusIn(player);
    // Move the focus to the ender chest and fill the backpack.
    player.getInventory().remove(focus);
    player.getEnderChest().addItem(focus);
    for (var slot = 0; slot < 36; slot++) {
      player.getInventory().setItem(slot, ItemStack.of(Material.DIRT, 64));
    }
    messages.said(player);

    messages.bind(player, "haste");

    assertThat(messages.said(player)).anyMatch(line -> line.contains("Make room"));
    assertThat(player.getEnderChest().contains(focus)).isTrue();
  }

  @Test
  void rebindingIntoAFullInventoryReusesTheOldFocusSlot() {
    var player = spellcaster(1);
    messages.bind(player, "haste");
    var old = focusIn(player);
    for (var slot = 0; slot < 36; slot++) {
      var item = player.getInventory().getItem(slot);
      if (item == null || item.isEmpty()) {
        player.getInventory().setItem(slot, ItemStack.of(Material.DIRT, 64));
      }
    }
    messages.said(player);

    messages.bind(player, "haste");

    assertThat(messages.said(player)).anyMatch(line -> line.contains("haste focus is ready"));
    assertThat(focusIn(player)).isNotEqualTo(old);
  }

  @Test
  void administratorsGiveScrolls() {
    var admin = server.addPlayer();
    admin.addAttachment(plugin, "thestorm.spells.admin", true);
    var reader = server.addPlayer();

    admin.performCommand("spells scroll carpet " + reader.getName() + " 3");

    var scroll = focusIn(reader);
    assertThat(scroll.getAmount()).isEqualTo(3);
    assertThat(plugin.services.require(SpellScrolls.class).spellOf(scroll)).contains("carpet");
  }
}
