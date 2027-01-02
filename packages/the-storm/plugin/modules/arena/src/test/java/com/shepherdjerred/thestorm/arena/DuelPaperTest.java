package com.shepherdjerred.thestorm.arena;

import static com.shepherdjerred.thestorm.arena.ArenaHarness.messages;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.WindCharge;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** The hosted commands, durable snapshots and Towns combat rule share one roster. */
final class DuelPaperTest {
  private static final NamespacedKey TAG = new NamespacedKey("thestorm", "arena_item");

  @TempDir Path directory;

  @Test
  void borrowedGearCannotDropAndLeavingRestoresOriginalDurabilityAndCounts() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var home = new Location(harness.world, 37.5, 72, 31.5);
      host.teleport(home);
      var sword = ItemStack.of(Material.DIAMOND_SWORD);
      sword.editMeta(Damageable.class, meta -> meta.setDamage(37));
      var inventory = host.getInventory();
      inventory.setItem(0, sword.clone());
      inventory.setItem(17, ItemStack.of(Material.ARROW, 11));
      inventory.setHelmet(ItemStack.of(Material.DIAMOND_HELMET));
      inventory.setItemInOffHand(ItemStack.of(Material.SHIELD));
      var presence = harness.services.require(ArenaPresence.class);

      host(harness, host, "1v1 byo");
      assertThat(presence.arenaOf(host.getUniqueId())).isEmpty();
      assertThat(inventory.getItem(0)).isEqualTo(sword);
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      harness.until(() -> rival.getLocation().getBlockZ() == 182);

      assertThat(presence.arenaOf(host.getUniqueId())).contains("copper-gulch");
      assertThat(host.getLocation().getBlockX()).isEqualTo(75);
      assertThat(rival.getLocation().getBlockX()).isEqualTo(99);
      assertThat(host.getLocation().getBlockZ()).isEqualTo(182);
      var copy = requireNonNull(inventory.getItem(0));
      assertThat(((Damageable) copy.getItemMeta()).getDamage()).isEqualTo(37);
      assertThat(contents(host)).hasSize(4).allSatisfy(DuelPaperTest::assertTemporary);
      var item = harness.world.dropItem(host.getLocation(), copy.clone());
      var drop = new PlayerDropItemEvent(host, item);
      harness.server.getPluginManager().callEvent(drop);
      assertThat(drop.isCancelled()).isTrue();
      item.remove();
      copy.editMeta(Damageable.class, meta -> meta.setDamage(73));
      inventory.setItem(0, copy);
      inventory.setItem(17, null);
      host.performCommand("duel leave");

      assertThat(host.getLocation()).isEqualTo(home);
      assertThat(host.getGameMode()).isEqualTo(GameMode.SURVIVAL);
      assertThat(contents(host)).hasSize(4);
      assertThat(inventory.getItem(0)).isEqualTo(sword);
      assertThat(inventory.getItem(17)).isEqualTo(ItemStack.of(Material.ARROW, 11));
      assertThat(inventory.getHelmet()).isEqualTo(ItemStack.of(Material.DIAMOND_HELMET));
      assertThat(inventory.getItemInOffHand()).isEqualTo(ItemStack.of(Material.SHIELD));
      assertThat(presence.arenaOf(host.getUniqueId())).isEmpty();
      assertThat(presence.arenaOf(rival.getUniqueId())).isEmpty();
      assertThat(messages(rival)).anyMatch(message -> message.contains("Blue wins"));
    }
  }

  @Test
  void fighterCanReorderPersonalGearDuringCountdownAndOutsidersCannotEnterFromAbove() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var visitor = harness.server.addPlayer("Cara");
      host(harness, host, "1v1 fair fort-ember");
      rival.performCommand("duel join blue fort-ember");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      harness.until(() -> host.getLocation().getBlockZ() == 246);

      for (var material :
          List.of(
              Material.IRON_HELMET,
              Material.DIAMOND_CHESTPLATE,
              Material.IRON_LEGGINGS,
              Material.IRON_BOOTS)) {
        var equip = interact(harness, host, material);
        assertThat(equip.useInteractedBlock()).isEqualTo(Event.Result.DENY);
        assertThat(equip.useItemInHand()).isEqualTo(Event.Result.ALLOW);
      }
      assertThat(interact(harness, host, Material.WIND_CHARGE).useItemInHand())
          .isEqualTo(Event.Result.DENY);

      // MockBukkit's personal view cannot convert protocol raw slots.
      var view = mock(InventoryView.class);
      when(view.getTopInventory()).thenReturn(mock(org.bukkit.inventory.Inventory.class));
      when(view.getPlayer()).thenReturn(host);
      when(view.countSlots()).thenReturn(46);
      when(view.getType()).thenReturn(InventoryType.CRAFTING);
      when(view.getSlotType(36)).thenReturn(InventoryType.SlotType.QUICKBAR);
      when(view.convertSlot(36)).thenReturn(0);
      var reorder =
          new InventoryClickEvent(
              view,
              InventoryType.SlotType.QUICKBAR,
              36,
              ClickType.LEFT,
              InventoryAction.PICKUP_ALL);
      harness.server.getPluginManager().callEvent(reorder);
      assertThat(reorder.isCancelled()).isFalse();

      var drop =
          new InventoryClickEvent(
              view,
              InventoryType.SlotType.QUICKBAR,
              36,
              ClickType.DROP,
              InventoryAction.DROP_ONE_SLOT);
      harness.server.getPluginManager().callEvent(drop);
      assertThat(drop.isCancelled()).isTrue();

      var above = new Location(harness.world, 40.5, 94, 246.5);
      var inside = above.clone().subtract(0, 1, 0);
      var cross = new PlayerMoveEvent(visitor, above, inside);
      harness.server.getPluginManager().callEvent(cross);
      assertThat(cross.isCancelled()).isTrue();
    }
  }

  @Test
  void fairTeamsStartTogetherAndOnlyOpponentsCanFightUntilTheLastPlayerLeaves() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var ally = harness.server.addPlayer("Bob");
      var first = harness.server.addPlayer("Cara");
      var second = harness.server.addPlayer("Dan");
      var roster = List.of(host, ally, first, second);
      var arenas = harness.services.require(ArenaRegions.class);
      var region = harness.regions.byId("copper-gulch").orElseThrow();
      host.getInventory().setItem(0, ItemStack.of(Material.NETHERITE_SWORD));
      host(harness, host, "2v2 fair");
      first.performCommand("duel join blue");
      ally.performCommand("duel join red");
      assertThat(arenas.opponents(region, host.getUniqueId(), first.getUniqueId())).isFalse();
      assertThat(host.getInventory().contains(Material.NETHERITE_SWORD)).isTrue();
      second.performCommand("duel join blue");
      roster.forEach(player -> player.performCommand("duel ready"));
      harness.until(() ->
          roster.stream()
              .allMatch(
                  p -> p.getLocation().getBlockZ() >= 179 && p.getLocation().getBlockZ() <= 185));
      assertThat(arenas.opponents(region, host.getUniqueId(), first.getUniqueId())).isFalse();
      harness.clock.advance(Duration.ofSeconds(5));
      harness.until(() -> arenas.opponents(region, host.getUniqueId(), first.getUniqueId()));

      assertThat(roster)
          .extracting(p -> p.getLocation().getBlockZ())
          .containsExactly(179, 185, 179, 185);
      assertThat(roster)
          .allSatisfy(player -> {
            assertThat(contents(player))
                .allSatisfy(DuelPaperTest::assertTemporary)
                .extracting(ItemStack::getType)
                .containsExactlyInAnyOrder(
                    Material.IRON_SWORD,
                    Material.IRON_HELMET,
                    Material.IRON_CHESTPLATE,
                    Material.IRON_LEGGINGS,
                    Material.IRON_BOOTS,
                    Material.COOKED_BEEF);
            assertThat(contents(player)).isEqualTo(contents(host));
          });
      assertThat(arenas.opponents(region, host.getUniqueId(), ally.getUniqueId())).isFalse();
      assertThat(arenas.opponents(region, host.getUniqueId(), first.getUniqueId())).isTrue();
      assertThat(ally.simulateDamage(5, host).isCancelled()).isTrue();
      assertThat(first.simulateDamage(100, host).isCancelled()).isTrue();
      harness.until(() -> first.getLocation().getBlockY() == 83);
      assertThat(first.getLocation().getBlockX()).isEqualTo(93);
      assertThat(first.getLocation().getBlockZ()).isEqualTo(169);
      assertThat(contents(first)).isEmpty();
      assertThat(first.getGameMode()).isEqualTo(GameMode.SPECTATOR);
      var flight = new PlayerMoveEvent(first, first.getLocation(), host.getLocation());
      harness.server.getPluginManager().callEvent(flight);
      assertThat(flight.isCancelled()).isFalse();
      var outside =
          new PlayerMoveEvent(first, first.getLocation(), first.getLocation().add(0, 100, 0));
      harness.server.getPluginManager().callEvent(outside);
      assertThat(outside.isCancelled()).isTrue();
      assertThat(first.simulateDamage(4, host).isCancelled()).isTrue();
      assertThat(host.simulateDamage(4, first).isCancelled()).isTrue();

      first.disconnect();
      assertThat(contents(first)).isEmpty();
      assertThat(arenas.opponents(region, host.getUniqueId(), first.getUniqueId())).isFalse();
      assertThat(arenas.opponents(region, host.getUniqueId(), second.getUniqueId())).isTrue();
      second.performCommand("duel leave");
      assertThat(arenas.opponents(region, host.getUniqueId(), second.getUniqueId())).isFalse();
      assertThat(messages(ally)).anyMatch(message -> message.contains("Red wins"));
      assertThat(contents(host)).containsExactly(ItemStack.of(Material.NETHERITE_SWORD));
      assertThat(contents(ally)).isEmpty();
      assertThat(contents(second)).isEmpty();
    }
  }

  @Test
  void respawnUsesAPristineCopyAndKeepsNonParticipantsOut() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var outsider = harness.server.addPlayer("Cara");
      var presence = harness.services.require(ArenaPresence.class);
      var original = ItemStack.of(Material.ARROW, 15);
      host.getInventory().setItem(4, original.clone());
      host.getInventory().setHeldItemSlot(4);
      host.setLevel(17);
      host(harness, host, "1v1 byo");
      host.performCommand("duel set lives 2");
      host.performCommand("duel set regen off");
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      harness.until(() -> rival.getLocation().getBlockZ() == 182);
      assertThat(host.simulateDamage(4, rival).isCancelled()).isTrue();
      assertThat(outsider.teleport(host.getLocation())).isFalse();
      assertThat(host.teleport(outsider.getLocation())).isFalse();
      harness.clock.advance(Duration.ofSeconds(5));
      var id = host.getUniqueId();
      harness.until(() -> presence.canHit(id, rival.getUniqueId()));
      var life = presence.duel(id).orElseThrow();
      assertThat(interact(harness, host, Material.WIND_CHARGE).useItemInHand())
          .isEqualTo(Event.Result.ALLOW);
      checkWindCharge(harness, host, rival, outsider);
      assertThat(life.skills()).isTrue();
      assertThat(life.spells()).isTrue();
      assertThat(host.getLevel()).isZero();
      assertThat(host.simulateDamage(2, rival).isCancelled()).isFalse();
      assertThat(host.simulateDamage(2, outsider).isCancelled()).isTrue();
      assertThat(outsider.simulateDamage(2, host).isCancelled()).isTrue();
      var regen =
          new EntityRegainHealthEvent(host, 1, EntityRegainHealthEvent.RegainReason.SATIATED);
      harness.server.getPluginManager().callEvent(regen);
      assertThat(regen.isCancelled()).isTrue();
      var warp = new PlayerCommandPreprocessEvent(host, "/home");
      harness.server.getPluginManager().callEvent(warp);
      assertThat(warp.isCancelled()).isTrue();
      host.getInventory().setItem(4, null);
      assertThat(host.simulateDamage(100, rival).isCancelled()).isTrue();
      harness.until(() -> host.getLocation().getBlockY() == 83);
      assertThat(host.getGameMode()).isEqualTo(GameMode.SPECTATOR);
      assertThat(contents(host)).isEmpty();
      assertThat(presence.canHit(id, rival.getUniqueId())).isFalse();
      harness.clock.advance(Duration.ofSeconds(3));
      harness.until(() -> presence.canHit(id, rival.getUniqueId()));
      assertThat(presence.duel(id).orElseThrow().life()).isGreaterThan(life.life());
      assertThat(host.getGameMode()).isEqualTo(GameMode.ADVENTURE);
      assertThat(host.getInventory().getHeldItemSlot()).isEqualTo(4);
      assertThat(contents(host))
          .singleElement()
          .satisfies(copy -> {
            assertTemporary(copy);
            assertThat(copy.getAmount()).isEqualTo(15);
          });
      host.performCommand("arena leave");
      assertThat(contents(host)).containsExactly(original);
      assertThat(host.getLevel()).isEqualTo(17);
    }
  }

  private static void checkWindCharge(
      ArenaHarness harness, PlayerMock shooter, PlayerMock opponent, PlayerMock outsider) {
    assertThat(push(harness, shooter, shooter)).isFalse();
    var charge = mock(WindCharge.class);
    when(charge.getShooter()).thenReturn(shooter);
    when(charge.getType()).thenReturn(org.bukkit.entity.EntityType.WIND_CHARGE);
    when(charge.isValid()).thenReturn(true);
    when(charge.getLocation()).thenReturn(shooter.getLocation());
    var launch = new ProjectileLaunchEvent(charge);
    harness.server.getPluginManager().callEvent(launch);
    assertThat(launch.isCancelled()).isFalse();
    assertThat(push(harness, shooter, shooter)).isTrue();
    assertThat(push(harness, shooter, opponent)).isFalse();
    when(charge.getLocation()).thenReturn(opponent.getLocation());
    assertThat(push(harness, shooter, opponent)).isTrue();
    assertThat(push(harness, outsider, opponent)).isFalse();
    when(charge.isValid()).thenReturn(false);
    assertThat(push(harness, shooter, opponent)).isFalse();
  }

  private static boolean push(ArenaHarness harness, PlayerMock shooter, PlayerMock target) {
    var event =
        new EntityPushedByEntityAttackEvent(
            target,
            EntityKnockbackEvent.Cause.EXPLOSION,
            shooter,
            new org.bukkit.util.Vector(0, 1, 0));
    harness.server.getPluginManager().callEvent(event);
    return !event.isCancelled();
  }

  @Test
  void unresolvedCursorCancelsBeforeEitherSnapshot() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var diamonds = ItemStack.of(Material.DIAMOND, 4);
      host(harness, host, "1v1 fair");
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      host.setItemOnCursor(diamonds.clone());
      rival.performCommand("duel ready");
      harness.until(() -> messages(host).stream().anyMatch(m -> m.contains("crafting grid")));
      assertThat(host.getItemOnCursor()).isEqualTo(diamonds);
      assertThat(contents(host)).isEmpty();
      assertThat(contents(rival)).isEmpty();
      assertThat(host.getWorld()).isEqualTo(harness.world);
      assertThat(harness.services.require(ArenaPresence.class).duel(host.getUniqueId())).isEmpty();
    }
  }

  @Test
  void cancellingDuringPreparationDoesNotConsumeOrMultiplyItems() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var original = ItemStack.of(Material.EMERALD, 11);
      host.getInventory().setItem(3, original.clone());
      host(harness, host, "1v1 fair");
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      rival.performCommand("duel leave");
      harness.server.getScheduler().performTicks(10);
      assertThat(contents(host)).containsExactly(original);
      assertThat(contents(rival)).isEmpty();
      assertThat(host.getWorld()).isEqualTo(harness.world);
      assertThat(harness.chunks.kept).isEqualTo(harness.chunks.released);
      assertThat(harness.services.require(ArenaPresence.class).duel(host.getUniqueId())).isEmpty();
    }
  }

  @Test
  void aMissingPadCancelsEntryAndLeavesNeitherPlayerWithAKit() {
    try (var harness = ArenaHarness.start(directory)) {
      var host = harness.server.addPlayer("Alice");
      var rival = harness.server.addPlayer("Bob");
      var presence = harness.services.require(ArenaPresence.class);
      host.getInventory().setItem(0, ItemStack.of(Material.EMERALD, 5));
      host(harness, host, "1v1 fair");
      harness.world.getBlockAt(99, 77, 182).setType(Material.AIR);
      rival.performCommand("duel join blue");
      host.performCommand("duel ready");
      rival.performCommand("duel ready");
      harness.until(
          () -> messages(host).stream().anyMatch(m -> m.contains("occupied or not ready")));

      assertThat(presence.arenaOf(host.getUniqueId())).isEmpty();
      assertThat(presence.arenaOf(rival.getUniqueId())).isEmpty();
      assertThat(host.getWorld()).isEqualTo(harness.world);
      assertThat(rival.getWorld()).isEqualTo(harness.world);
      assertThat(contents(host)).containsExactly(ItemStack.of(Material.EMERALD, 5));
      assertThat(contents(rival)).isEmpty();
      assertThat(harness.chunks.kept).isEqualTo(harness.chunks.released);
    }
  }

  @Test
  void simultaneousFightsKeepTheirOwnOpponentsKitsAndExitState() {
    try (var harness = ArenaHarness.start(directory)) {
      var alice = harness.server.addPlayer("Alice");
      var bob = harness.server.addPlayer("Bob");
      var cara = harness.server.addPlayer("Cara");
      var dan = harness.server.addPlayer("Dan");
      var arenas = harness.services.require(ArenaRegions.class);
      var pit = harness.regions.byId("the-pit").orElseThrow();
      var fort = harness.regions.byId("fort-ember").orElseThrow();
      var presence = harness.services.require(ArenaPresence.class);
      cara.getInventory().setItem(0, ItemStack.of(Material.DIAMOND_SWORD));
      host(harness, alice, "1v1 fair the-pit");
      bob.performCommand("duel join blue the-pit");
      cara.performCommand("duel host 1v1 byo fort-ember");
      dan.performCommand("duel join blue fort-ember");
      List.of(alice, bob, cara, dan).forEach(p -> p.performCommand("duel ready"));
      harness.until(
          () -> bob.getLocation().getBlockZ() == 182 && dan.getLocation().getBlockZ() == 246);
      assertThat(bob.getLocation().getBlockX()).isEqualTo(2);
      assertThat(dan.getLocation().getBlockX()).isEqualTo(59);
      harness.clock.advance(Duration.ofSeconds(5));
      harness.until(() ->
          arenas.opponents(pit, alice.getUniqueId(), bob.getUniqueId())
              && arenas.opponents(fort, cara.getUniqueId(), dan.getUniqueId()));
      assertThat(arenas.opponents(pit, alice.getUniqueId(), dan.getUniqueId())).isFalse();
      assertThat(arenas.opponents(pit, cara.getUniqueId(), dan.getUniqueId())).isFalse();
      assertThat(alice.getInventory().contains(Material.IRON_SWORD)).isTrue();
      alice.performCommand("duel leave");
      assertThat(presence.arenaOf(bob.getUniqueId())).isEmpty();
      assertThat(contents(alice)).isEmpty();
      assertThat(presence.arenaOf(cara.getUniqueId())).contains("fort-ember");
      assertThat(arenas.opponents(fort, cara.getUniqueId(), dan.getUniqueId())).isTrue();
      assertTemporary(requireNonNull(cara.getInventory().getItem(0)));
      dan.performCommand("duel leave");
      assertThat(contents(cara)).containsExactly(ItemStack.of(Material.DIAMOND_SWORD));
    }
  }

  /** The arena refuses entry until the recovery rows have loaded after enable. */
  static void host(ArenaHarness harness, PlayerMock player, String options) {
    harness.until(() -> {
      player.performCommand("duel host " + options);
      player.performCommand("duel status");
      return messages(player).stream().anyMatch(m -> m.contains("Alice is hosting"));
    });
  }

  private static List<ItemStack> contents(PlayerMock player) {
    return Arrays.stream(player.getInventory().getContents())
        .filter(item -> item != null && !item.isEmpty())
        .map(java.util.Objects::requireNonNull)
        .toList();
  }

  private static PlayerInteractEvent interact(
      ArenaHarness harness, PlayerMock player, Material material) {
    var event =
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_BLOCK,
            ItemStack.of(material),
            player.getLocation().getBlock(),
            BlockFace.UP);
    harness.server.getPluginManager().callEvent(event);
    return event;
  }

  private static void assertTemporary(ItemStack stack) {
    assertThat(
            stack.getItemMeta().getPersistentDataContainer().has(TAG, PersistentDataType.BOOLEAN))
        .isTrue();
  }
}
