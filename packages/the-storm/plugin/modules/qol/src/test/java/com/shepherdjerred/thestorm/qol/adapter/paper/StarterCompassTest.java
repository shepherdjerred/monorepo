package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.Hud;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.npcs.app.NpcRef;
import com.shepherdjerred.thestorm.qol.app.QolStore;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.stream.IntStream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class StarterCompassTest {
  private ServerMock server;
  private PlayerMock player;
  private StarterCompass compass;
  private final QolStore store = mock(QolStore.class);
  private final ArrivalDialog dialog = mock(ArrivalDialog.class);
  private StarterCompassListener listener;
  private SealedWorlds sealed;
  private final ArenaPresence presence = mock(ArenaPresence.class);
  private final ArrayList<Runnable> scheduled = new ArrayList<>();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    player = server.addPlayer();
    var context = mock(ModuleContext.class);
    var hud = mock(Hud.class);
    when(context.hud()).thenReturn(hud);
    when(hud.actionBars())
        .thenReturn(new ActionBarChannel(InstantSource.fixed(Instant.EPOCH), _ -> true));
    var scheduler = mock(Scheduler.class);
    when(context.scheduler()).thenReturn(scheduler);
    when(scheduler.mainThread()).thenReturn(Runnable::run);
    doAnswer(
            invocation -> {
              scheduled.add(invocation.getArgument(0, Runnable.class));
              return null;
            })
        .when(scheduler)
        .runOnMainThread(any(Runnable.class));
    when(context.logger()).thenReturn(ComponentLogger.logger("starter-compass-test"));
    when(store.setStarterCompassStowed(any(), anyBoolean()))
        .thenReturn(CompletableFuture.completedFuture(null));
    var services = new Services();
    services.provide(ArenaPresence.class, presence);
    when(context.services()).thenReturn(services);
    sealed = new SealedWorlds();
    compass = new StarterCompass(context, store, sealed);
    listener = new StarterCompassListener(compass, dialog);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private List<Integer> compassSlots() {
    var inventory = player.getInventory();
    return IntStream.range(0, inventory.getSize())
        .filter(slot -> StarterCompass.marked(inventory.getItem(slot)))
        .boxed()
        .toList();
  }

  private int compassSlot() {
    var slots = compassSlots();
    assertThat(slots).hasSize(1);
    return slots.getFirst();
  }

  private void runScheduled() {
    while (!scheduled.isEmpty()) {
      scheduled.removeFirst().run();
    }
  }

  private static List<String> lore(@Nullable ItemStack item) {
    var lines = Objects.requireNonNull(item).lore();
    return Objects.requireNonNull(lines).stream()
        .map(PlainTextComponentSerializer.plainText()::serialize)
        .toList();
  }

  private List<String> messages() {
    var out = new ArrayList<String>();
    for (Component message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      out.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return out;
  }

  /** A clicked slot: the inventory it belongs to (none outside the window) and its index. */
  private record Spot(@Nullable Inventory inventory, int slot) {}

  private InventoryClickEvent click(
      Spot spot, InventoryAction action, ClickType kind, InventoryType top) {
    var clicked = spot.inventory();
    var slot = spot.slot();
    var current = clicked == null ? null : clicked.getItem(slot);
    var event = mock(InventoryClickEvent.class);
    var view = mock(InventoryView.class);
    var topInventory = mock(Inventory.class);
    when(topInventory.getType()).thenReturn(top);
    when(view.getTopInventory()).thenReturn(topInventory);
    when(event.getView()).thenReturn(view);
    when(event.getWhoClicked()).thenReturn(player);
    when(event.getClickedInventory()).thenReturn(clicked);
    when(event.getSlot()).thenReturn(slot);
    when(event.getAction()).thenReturn(action);
    when(event.getClick()).thenReturn(kind);
    when(event.getCurrentItem()).thenReturn(current);
    when(event.getHotbarButton()).thenReturn(-1);
    return event;
  }

  @Test
  void theCompassIsNamedAndDescribedForPlayers() {
    var item = StarterCompass.item(player, 15);
    assertThat(
            PlainTextComponentSerializer.plainText()
                .serialize(Objects.requireNonNull(item.getItemMeta().displayName())))
        .isEqualTo("Travel Compass");
    assertThat(lore(item))
        .containsExactly(
            "Right-click to pick a biome and travel there.",
            "15 trips left.",
            "Drop it to put it away; /travelcompass brings it back.");
    assertThat(lore(StarterCompass.item(player, 1))).contains("1 trip left.");
  }

  @Test
  void aNewCompassTakesTheRightMostFreeHotbarSlotWithoutDisplacingAnything() {
    var sword = new ItemStack(Material.DIAMOND_SWORD);
    var bread = new ItemStack(Material.BREAD, 16);
    var torches = new ItemStack(Material.TORCH, 32);
    player.getInventory().setItem(0, sword);
    player.getInventory().setItem(1, bread);
    player.getInventory().setItem(StarterCompass.PREFERRED_SLOT, torches);
    compass.loaded(player, 15, false);
    assertThat(compassSlot()).isEqualTo(7);
    assertThat(player.getInventory().getItem(0)).isEqualTo(sword);
    assertThat(player.getInventory().getItem(1)).isEqualTo(bread);
    assertThat(player.getInventory().getItem(StarterCompass.PREFERRED_SLOT)).isEqualTo(torches);
  }

  @Test
  void aNewCompassStaysOutOfTheHandANewPlayerStartsWith() {
    compass.loaded(player, 15, false);
    assertThat(compassSlot()).isEqualTo(StarterCompass.PREFERRED_SLOT);
    assertThat(player.getInventory().getItem(0)).isNull();
  }

  @Test
  void aFullHotbarSendsTheCompassToTheMainInventory() {
    for (var slot = 0; slot < 9; slot++) {
      player.getInventory().setItem(slot, new ItemStack(Material.DIAMOND, 64));
    }
    compass.loaded(player, 15, false);
    assertThat(compassSlot()).isEqualTo(9);
    for (var slot = 0; slot < 9; slot++) {
      assertThat(player.getInventory().getItem(slot))
          .isEqualTo(new ItemStack(Material.DIAMOND, 64));
    }
  }

  @Test
  void aFullInventoryNeverLosesAnItemAndReconcilesWhenSpaceIsFreed() {
    for (var slot = 0; slot < 36; slot++) {
      player.getInventory().setItem(slot, new ItemStack(Material.DIAMOND, 64));
    }
    compass.loaded(player, 8, false);
    assertThat(compassSlots()).isEmpty();
    player.getInventory().setItem(20, null);
    compass.reconcile(player);
    assertThat(compassSlot()).isEqualTo(20);
    assertThat(player.getInventory().getItem(8)).isEqualTo(new ItemStack(Material.DIAMOND, 64));
  }

  @Test
  void reconnectLeavesAMovedCompassWhereThePlayerPutIt() {
    compass.loaded(player, 15, false);
    var item = player.getInventory().getItem(compassSlot());
    player.getInventory().setItem(compassSlot(), null);
    player.getInventory().setItem(27, item);
    player.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));
    compass.left(player);
    compass.loaded(player, 15, false);
    assertThat(compassSlot()).isEqualTo(27);
    assertThat(player.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
  }

  @Test
  void duplicateCompassesCollapseToOneAndStrayCopiesLeaveArmorAndOffhand() {
    player.getInventory().setItem(4, StarterCompass.item(player, 15));
    player.getInventory().setItem(30, StarterCompass.item(player, 15));
    player.getInventory().setItemInOffHand(StarterCompass.item(player, 15));
    var other = server.addPlayer();
    player.getInventory().setItem(12, StarterCompass.item(other, 15));
    player.getInventory().setItem(13, new ItemStack(Material.TORCH, 5));
    compass.loaded(player, 15, false);
    assertThat(compassSlots()).containsExactly(4);
    assertThat(player.getInventory().getItemInOffHand().isEmpty()).isTrue();
    assertThat(player.getInventory().getItem(13)).isEqualTo(new ItemStack(Material.TORCH, 5));
  }

  @Test
  void spendingATripRewritesTheLoreInPlace() {
    when(store.spendStarterCharge(player.getUniqueId()))
        .thenReturn(CompletableFuture.completedFuture(14));
    compass.loaded(player, 15, false);
    var item = player.getInventory().getItem(compassSlot());
    player.getInventory().setItem(compassSlot(), null);
    player.getInventory().setItem(22, item);
    assertThat(compass.hold(player)).isTrue();
    compass.arrived(player);
    assertThat(compassSlot()).isEqualTo(22);
    assertThat(lore(player.getInventory().getItem(22))).contains("14 trips left.");
  }

  @Test
  void onlyDurableSuccessfulArrivalRemovesTheCompass() {
    var persisted = new CompletableFuture<Integer>();
    when(store.spendStarterCharge(player.getUniqueId())).thenReturn(persisted);
    compass.loaded(player, 1, false);
    compass.arrived(player);
    assertThat(compass.pending(player)).isTrue();
    assertThat(compassSlots()).hasSize(1);
    persisted.complete(0);
    assertThat(compass.pending(player)).isFalse();
    assertThat(compassSlots()).isEmpty();
    compass.loaded(player, 0, false);
    assertThat(compassSlots()).isEmpty();
  }

  @Test
  void aReservedTripBlocksAnotherUntilItIsRefundedOrSaved() {
    when(store.spendStarterCharge(player.getUniqueId()))
        .thenReturn(CompletableFuture.completedFuture(0));
    compass.loaded(player, 1, false);
    assertThat(compass.hold(player)).isTrue();
    assertThat(compass.remaining(player)).isZero();
    assertThat(compass.hold(player)).isFalse();
    compass.refund(player);
    assertThat(compass.remaining(player)).isEqualTo(1);
    assertThat(compass.hold(player)).isTrue();
    compass.arrived(player);
    assertThat(compass.remaining(player)).isZero();
    verify(store).spendStarterCharge(player.getUniqueId());
  }

  @Test
  void aFailedSaveRestoresAReservedCharge() {
    when(store.spendStarterCharge(player.getUniqueId()))
        .thenReturn(
            CompletableFuture.failedFuture(new IllegalStateException("fixture write failure")));
    compass.loaded(player, 1, false);
    assertThat(compass.hold(player)).isTrue();
    compass.arrived(player);
    assertThat(compass.remaining(player)).isEqualTo(1);
    assertThat(compass.hold(player)).isTrue();
  }

  @Test
  void failedPersistenceKeepsTheCompassAndAllowsARetry() {
    when(store.spendStarterCharge(player.getUniqueId()))
        .thenReturn(
            CompletableFuture.failedFuture(new IllegalStateException("fixture write failure")))
        .thenReturn(CompletableFuture.completedFuture(0));
    compass.loaded(player, 1, false);
    compass.arrived(player);
    assertThat(compass.pending(player)).isTrue();
    assertThat(compassSlots()).hasSize(1);
    compass.arrived(player);
    assertThat(compass.pending(player)).isFalse();
  }

  @Test
  void leftAndRightClickOpenThePickerAndCancelOrdinaryUse() {
    compass.loaded(player, 8, false);
    for (var action : new Action[] {Action.LEFT_CLICK_AIR, Action.RIGHT_CLICK_AIR}) {
      var event =
          new PlayerInteractEvent(
              player,
              action,
              player.getInventory().getItem(compassSlot()),
              null,
              BlockFace.SELF,
              EquipmentSlot.HAND);
      listener.use(event);
      assertThat(event.useItemInHand()).isEqualTo(org.bukkit.event.Event.Result.DENY);
    }
    verify(dialog, org.mockito.Mockito.times(2)).show(player);
  }

  @Test
  void compassClickOnACitizenOpensThePicker() {
    compass.loaded(player, 15, false);
    player.getInventory().setHeldItemSlot(compassSlot());
    var click = new NpcInteractEvent(player, mock(NpcRef.class));
    listener.npc(click);
    assertThat(click.isCancelled()).isTrue();
    verify(dialog).show(player);
  }

  @Test
  void theCompassMovesFreelyWithinThePlayersOwnInventory() {
    compass.loaded(player, 15, false);
    var inventory = player.getInventory();
    var from = compassSlot();
    for (var action :
        List.of(
            InventoryAction.PICKUP_ALL,
            InventoryAction.PLACE_ALL,
            InventoryAction.SWAP_WITH_CURSOR,
            InventoryAction.HOTBAR_SWAP)) {
      var event = click(new Spot(inventory, from), action, ClickType.LEFT, InventoryType.CHEST);
      listener.click(event);
      verify(event, never()).setCancelled(true);
    }
    var shift =
        click(
            new Spot(inventory, from),
            InventoryAction.MOVE_TO_OTHER_INVENTORY,
            ClickType.SHIFT_LEFT,
            InventoryType.CRAFTING);
    listener.click(shift);
    verify(shift, never()).setCancelled(true);
    var drag = mock(InventoryDragEvent.class);
    var view = mock(InventoryView.class);
    when(drag.getWhoClicked()).thenReturn(player);
    when(drag.getOldCursor()).thenReturn(inventory.getItem(from));
    when(drag.getView()).thenReturn(view);
    when(drag.getRawSlots()).thenReturn(Set.of(20));
    when(view.getInventory(20)).thenReturn(inventory);
    when(view.convertSlot(20)).thenReturn(20);
    listener.drag(drag);
    verify(drag, never()).setCancelled(true);
  }

  @Test
  void theCompassNeverEntersAContainerBundleArmorOrOffhand() {
    compass.loaded(player, 15, false);
    var inventory = player.getInventory();
    var item = inventory.getItem(compassSlot());
    var chest = server.createInventory(null, 27);
    var placeInChest =
        click(new Spot(chest, 3), InventoryAction.PLACE_ALL, ClickType.LEFT, InventoryType.CHEST);
    when(placeInChest.getCursor()).thenReturn(item);
    listener.click(placeInChest);
    verify(placeInChest).setCancelled(true);

    var shiftIntoChest =
        click(
            new Spot(inventory, compassSlot()),
            InventoryAction.MOVE_TO_OTHER_INVENTORY,
            ClickType.SHIFT_LEFT,
            InventoryType.CHEST);
    listener.click(shiftIntoChest);
    verify(shiftIntoChest).setCancelled(true);

    var numberKeyIntoChest =
        click(
            new Spot(chest, 3),
            InventoryAction.HOTBAR_SWAP,
            ClickType.NUMBER_KEY,
            InventoryType.CHEST);
    when(numberKeyIntoChest.getHotbarButton()).thenReturn(compassSlot());
    listener.click(numberKeyIntoChest);
    verify(numberKeyIntoChest).setCancelled(true);

    var intoBundle =
        click(
            new Spot(inventory, compassSlot()),
            InventoryAction.PICKUP_ALL_INTO_BUNDLE,
            ClickType.LEFT,
            InventoryType.CRAFTING);
    listener.click(intoBundle);
    verify(intoBundle).setCancelled(true);

    var onHelmet =
        click(
            new Spot(inventory, 39),
            InventoryAction.PLACE_ALL,
            ClickType.LEFT,
            InventoryType.CRAFTING);
    when(onHelmet.getCursor()).thenReturn(item);
    listener.click(onHelmet);
    verify(onHelmet).setCancelled(true);

    var toOffhand =
        click(
            new Spot(inventory, compassSlot()),
            InventoryAction.HOTBAR_SWAP,
            ClickType.SWAP_OFFHAND,
            InventoryType.CRAFTING);
    listener.click(toOffhand);
    verify(toOffhand).setCancelled(true);

    var crafting = mock(Inventory.class);
    var intoGrid =
        click(
            new Spot(crafting, 1),
            InventoryAction.PLACE_ALL,
            ClickType.LEFT,
            InventoryType.CRAFTING);
    when(intoGrid.getCursor()).thenReturn(item);
    listener.click(intoGrid);
    verify(intoGrid).setCancelled(true);

    var drag = mock(InventoryDragEvent.class);
    var view = mock(InventoryView.class);
    when(drag.getWhoClicked()).thenReturn(player);
    when(drag.getOldCursor()).thenReturn(item);
    when(drag.getView()).thenReturn(view);
    when(drag.getRawSlots()).thenReturn(Set.of(2, 40));
    when(view.getInventory(2)).thenReturn(chest);
    when(view.convertSlot(2)).thenReturn(2);
    when(view.getInventory(40)).thenReturn(inventory);
    when(view.convertSlot(40)).thenReturn(13);
    listener.drag(drag);
    verify(drag).setCancelled(true);
  }

  @Test
  void droppingPutsTheCompassAwayKeepsItsTripsAndSurvivesReconnect() {
    player.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));
    compass.loaded(player, 15, false);
    var drop =
        new PlayerDropItemEvent(
            player,
            player.getWorld().dropItem(player.getLocation(), StarterCompass.item(player, 15)));
    listener.drop(drop);
    assertThat(drop.isCancelled()).isTrue();
    // A cancelled drop hands the item back after the event; the next tick removes it again.
    player.getInventory().setItem(5, StarterCompass.item(player, 15));
    runScheduled();
    assertThat(compassSlots()).isEmpty();
    assertThat(compass.remaining(player)).isEqualTo(15);
    assertThat(compass.stowed(player)).isTrue();
    assertThat(messages()).anyMatch(message -> message.contains(StarterCompass.STOWED));
    verify(store).setStarterCompassStowed(player.getUniqueId(), true);

    compass.reconcile(player);
    compass.left(player);
    compass.loaded(player, 15, true);
    assertThat(compassSlots()).isEmpty();

    compass.restore(player);
    assertThat(compassSlot()).isEqualTo(StarterCompass.PREFERRED_SLOT);
    assertThat(lore(player.getInventory().getItem(StarterCompass.PREFERRED_SLOT)))
        .contains("15 trips left.");
    assertThat(player.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
    assertThat(compass.remaining(player)).isEqualTo(15);
    verify(store).setStarterCompassStowed(player.getUniqueId(), false);
  }

  @Test
  void droppingFromTheInventoryScreenOrOffTheCursorPutsItAway() {
    compass.loaded(player, 15, false);
    var inventory = player.getInventory();
    var fromSlot =
        click(
            new Spot(inventory, compassSlot()),
            InventoryAction.DROP_ALL_SLOT,
            ClickType.CONTROL_DROP,
            InventoryType.CRAFTING);
    listener.click(fromSlot);
    verify(fromSlot).setCancelled(true);
    assertThat(compassSlots()).isEmpty();
    assertThat(compass.stowed(player)).isTrue();

    compass.restore(player);
    player.setItemOnCursor(inventory.getItem(compassSlot()));
    inventory.setItem(compassSlot(), null);
    var offCursor =
        click(
            new Spot(null, -999),
            InventoryAction.DROP_ALL_CURSOR,
            ClickType.LEFT,
            InventoryType.CHEST);
    when(offCursor.getCursor()).thenReturn(player.getItemOnCursor());
    listener.click(offCursor);
    verify(offCursor).setCancelled(true);
    assertThat(player.getItemOnCursor().isEmpty()).isTrue();
    runScheduled();
    assertThat(compassSlots()).isEmpty();
    assertThat(compass.remaining(player)).isEqualTo(15);
  }

  @Test
  void restoringExplainsAnEmptyCompassAndRefusesInSealedWorlds() {
    compass.loaded(player, 0, false);
    compass.restore(player);
    assertThat(messages())
        .anyMatch(message ->
            message.contains("Your Travel Compass has no trips left. /rtp still works."));
    assertThat(compassSlots()).isEmpty();

    compass.loaded(player, 15, true);
    var creative = server.addSimpleWorld("creative");
    sealed.seal(creative);
    player.teleport(creative.getSpawnLocation());
    compass.restore(player);
    assertThat(messages()).anyMatch(message -> message.contains("doesn't work here"));
    assertThat(compassSlots()).isEmpty();
    assertThat(compass.stowed(player)).isTrue();
    verify(store, never()).setStarterCompassStowed(player.getUniqueId(), false);
  }

  @Test
  void biomeNamesUseTitleCase() {
    assertThat(ArrivalDialog.label("dark_forest")).isEqualTo("Dark Forest");
    assertThat(ArrivalDialog.label("snowy_plains")).isEqualTo("Snowy Plains");
    assertThat(ArrivalDialog.label("jungle")).isEqualTo("Jungle");
  }

  @Test
  void deathKeepsACarriedCompassOutOfGraveDrops() {
    compass.loaded(player, 8, false);
    var drops = new ArrayList<ItemStack>();
    var kept = new ArrayList<ItemStack>();
    drops.add(StarterCompass.item(player, 8));
    drops.add(new ItemStack(Material.IRON_PICKAXE));
    var death = mock(PlayerDeathEvent.class);
    when(death.getEntity()).thenReturn(player);
    when(death.getDrops()).thenReturn(drops);
    when(death.getItemsToKeep()).thenReturn(kept);
    listener.death(death);
    assertThat(drops).containsExactly(new ItemStack(Material.IRON_PICKAXE));
    assertThat(kept).singleElement().matches(StarterCompass::marked);
  }

  @Test
  void aStowedCompassIsNotGivenBackOnDeathOrRespawn() {
    compass.loaded(player, 8, true);
    var drops = new ArrayList<ItemStack>();
    var kept = new ArrayList<ItemStack>();
    var death = mock(PlayerDeathEvent.class);
    when(death.getEntity()).thenReturn(player);
    when(death.getDrops()).thenReturn(drops);
    when(death.getItemsToKeep()).thenReturn(kept);
    listener.death(death);
    assertThat(kept).isEmpty();
    compass.afterRespawn(player);
    runScheduled();
    assertThat(compassSlots()).isEmpty();
    assertThat(compass.remaining(player)).isEqualTo(8);
  }

  @Test
  void lateProfileAndMenuReconciliationPreserveTheArenaBodyAndResumeAfterLeaving() {
    var ordinaryWorld = player.getWorld();
    var arena = server.addSimpleWorld("settlement");
    when(presence.arenaOf(player.getUniqueId())).thenReturn(Optional.of("settlement"));
    player.teleport(arena.getSpawnLocation());
    var ability = new ItemStack(Material.COMPASS);
    ability.editMeta(meta -> meta.displayName(Component.text("Arena ability")));
    player.getInventory().setItem(8, ability);
    player.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));
    var before = player.getInventory().getContents();
    compass.loaded(player, 8, false);
    compass.reconcile(player);
    assertThat(player.getInventory().getContents()).containsExactly(before);
    assertThat(compass.pending(player)).isFalse();
    var click =
        click(
            new Spot(player.getInventory(), 8),
            InventoryAction.PICKUP_ALL,
            ClickType.LEFT,
            InventoryType.CHEST);
    listener.click(click);
    verify(click, never()).setCancelled(true);
    // The arena restores the ordinary body before its deferred world-change reconciliation.
    player.getInventory().clear();
    player.getInventory().setItem(0, new ItemStack(Material.IRON_SWORD));
    when(presence.arenaOf(player.getUniqueId())).thenReturn(Optional.empty());
    player.teleport(ordinaryWorld.getSpawnLocation());
    listener.world(new PlayerChangedWorldEvent(player, arena));
    assertThat(compassSlots()).isEmpty();
    assertThat(scheduled).hasSize(1);
    scheduled.removeFirst().run();
    assertThat(compass.pending(player)).isTrue();
    assertThat(player.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.IRON_SWORD));
    assertThat(compassSlot()).isEqualTo(StarterCompass.PREFERRED_SLOT);
  }

  @Test
  void sealedWorldInteractionsAndDeathLeaveEveryInventoryAndDropToItsOwner() {
    compass.loaded(player, 8, false);
    var creative = server.addSimpleWorld("creative");
    sealed.seal(creative);
    player.teleport(creative.getSpawnLocation());
    var original = player.getInventory().getContents();
    var event =
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_AIR,
            StarterCompass.item(player, 8),
            null,
            BlockFace.SELF,
            EquipmentSlot.HAND);
    listener.use(event);
    verify(dialog, never()).show(player);
    var drops = new ArrayList<ItemStack>();
    drops.add(StarterCompass.item(player, 8));
    drops.add(new ItemStack(Material.DIAMOND));
    var death = mock(PlayerDeathEvent.class);
    when(death.getEntity()).thenReturn(player);
    when(death.getDrops()).thenReturn(drops);
    listener.death(death);
    assertThat(drops).hasSize(2);
    assertThat(Arrays.asList(player.getInventory().getContents()))
        .containsExactlyElementsOf(Arrays.asList(original));
    verify(death, never()).getItemsToKeep();
  }
}
