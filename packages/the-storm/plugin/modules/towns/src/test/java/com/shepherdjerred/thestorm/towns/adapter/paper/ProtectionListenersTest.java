package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.HarmTarget;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.tracks.app.Track;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.DoubleChestInventory;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.persistence.PersistentDataContainerMock;

/**
 * The most critical listeners on MockBukkit with synthetic admin regions and a real SQLite store.
 * Alice founds Aegis and claims chunks (10, 10) and (11, 10), blocks x 160..191, z 160..175; chunk
 * (9, 10), blocks x 144..159, is wilderness; spawn covers chunks -4..3.
 */
final class ProtectionListenersTest extends AegisServer {

  @Test
  void onlyTheTownBreaksItsBlocksAndOutsidersAreTold() throws InterruptedException {
    var claimed = block(CLAIM_X, Y, Z);

    assertThat(breakAllowed(bob, claimed)).isFalse();
    assertThat(breakAllowed(alice, claimed)).isTrue();
    assertThat(breakAllowed(bob, block(WILD_X, Y, Z))).isTrue();
    assertThat(breakAllowed(bob, block(0, Y, 0))).isFalse();
    assertThat(awaitLine(bob, "Spawn is protected"))
        .contains(
            "[Towns]: Aegis owns this land; you can't break things here.",
            "[Protection]: Spawn is protected; you can't break things here.");
    assertThat(plugin.denials.totals())
        .containsEntry(
            new ProtectionDenials.Key(
                ProtectionDenials.Act.BREAK,
                ProtectionDenials.Reason.CLAIM,
                ProtectionDenials.Land.TOWN),
            1L)
        .containsEntry(
            new ProtectionDenials.Key(
                ProtectionDenials.Act.BREAK,
                ProtectionDenials.Reason.REGION,
                ProtectionDenials.Land.REGION),
            1L);
  }

  @Test
  void denialAndCommandPrefixesMatchTheirFeature() throws InterruptedException {
    assertThat(server.dispatchCommand(bob, "pvp status")).isTrue();
    assertThat(awaitLine(bob, "Your PvP is"))
        .anyMatch(line -> line.startsWith("[PvP]: Your PvP is"));
    bob.addAttachment(plugin, RegionCommands.ADMIN_PERMISSION, true);
    assertThat(server.dispatchCommand(bob, "region list")).isTrue();
    assertThat(awaitLine(bob, "Admin regions"))
        .anyMatch(line -> line.startsWith("[Protection]: Admin regions"));
  }

  @Test
  void placingFollowsTheSameRules() {
    var claimed = block(CLAIM_X, Y, Z);
    var place =
        new BlockPlaceEvent(
            claimed,
            claimed.getState(),
            block(CLAIM_X, Y - 1, Z),
            new ItemStack(Material.STONE),
            bob,
            true,
            EquipmentSlot.HAND);

    assertThat(call(place).isCancelled()).isTrue();
  }

  /**
   * Unlocked containers on claimed land still follow claim permissions. Admin regions keep their
   * containers shut, while public spawn doors remain usable.
   */
  @Test
  void outsidersNeedClaimPermissionForUnlockedChestsAndMayUseSpawnDoors() {
    var chest = block(CLAIM_X, Y, Z);
    chest.setType(Material.CHEST);
    var spawnDoor = block(0, Y, 0);
    spawnDoor.setType(Material.OAK_DOOR);
    var spawnChest = block(1, Y, 0);
    spawnChest.setType(Material.CHEST);

    assertThat(rightClick(bob, chest)).isEqualTo(Event.Result.DENY);
    assertThat(rightClick(alice, chest)).isNotEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, spawnDoor)).isNotEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, spawnChest)).isEqualTo(Event.Result.DENY);
  }

  @Test
  void vanillaWorkstationsAndDecorativeSignsInSpawnRemainClosed() {
    var atSpawn = block(0, Y, 0);
    var outside = block(WILD_X, Y, Z);
    for (var type : List.of(Material.CRAFTING_TABLE, Material.OAK_SIGN)) {
      atSpawn.setType(type);
      outside.setType(type);
      assertThat(rightClick(bob, atSpawn)).as("spawn %s", type).isEqualTo(Event.Result.DENY);
      assertThat(rightClick(bob, outside))
          .as("wilderness %s", type)
          .isNotEqualTo(Event.Result.DENY);
    }
  }

  private Event.Result rightClick(PlayerMock player, Block block) {
    var event =
        call(
            new PlayerInteractEvent(
                player, Action.RIGHT_CLICK_BLOCK, null, block, BlockFace.UP, EquipmentSlot.HAND));
    return event.useInteractedBlock();
  }

  @Test
  void registeredTravelCanConsumeASpawnButtonWithoutOpeningNearbyButtons() {
    // The synthetic heritage Spawn footprint occupies chunk 62500,62500.
    var registered = block(1_000_000, Y, 1_000_000);
    var decoration = block(1_000_001, Y, 1_000_000);
    registered.setType(Material.STONE_BUTTON);
    decoration.setType(Material.STONE_BUTTON);
    var uses = new java.util.concurrent.atomic.AtomicInteger();
    server
        .getPluginManager()
        .registerEvent(
            PlayerInteractEvent.class,
            new org.bukkit.event.Listener() {},
            org.bukkit.event.EventPriority.HIGH,
            (ignored, event) -> {
              if (event instanceof PlayerInteractEvent click
                  && registered.equals(click.getClickedBlock())) {
                uses.incrementAndGet();
                click.setCancelled(true);
              }
            },
            plugin,
            true);
    assertThat(rightClick(bob, registered)).isEqualTo(Event.Result.DENY);
    assertThat(rightClick(bob, decoration)).isNotEqualTo(Event.Result.DENY);
    assertThat(uses.get()).isOne();
  }

  @Test
  void aPistonCannotPushIntoAClaimFromOutside() {
    var outside = block(WILD_X - 1, Y, Z);
    var inside = block(CLAIM_X + 2, Y, Z);

    var intoClaim =
        call(new BlockPistonExtendEvent(outside, List.of(block(WILD_X, Y, Z)), BlockFace.EAST));
    var withinClaim =
        call(new BlockPistonExtendEvent(inside, List.of(block(CLAIM_X + 3, Y, Z)), BlockFace.EAST));
    var acrossTheTownsOwnChunks =
        call(
            new BlockPistonExtendEvent(
                block(173, Y, Z), List.of(block(175, Y, Z)), BlockFace.EAST));

    assertThat(intoClaim.isCancelled()).isTrue();
    assertThat(withinClaim.isCancelled()).isFalse();
    assertThat(acrossTheTownsOwnChunks.isCancelled()).isFalse();
  }

  @Test
  void fluidsFlowOutOfClaimsButNotIn() {
    var wild = block(WILD_X, Y, Z);
    var claimed = block(CLAIM_X, Y, Z);

    assertThat(call(new BlockFromToEvent(wild, claimed)).isCancelled()).isTrue();
    assertThat(call(new BlockFromToEvent(claimed, wild)).isCancelled()).isFalse();
  }

  @Test
  void hoppersNeverMoveItemsAcrossAClaimBorder() {
    var claimChest = container(CLAIM_X);
    var wildHopper = container(WILD_X);
    var claimHopper = container(CLAIM_X + 1);
    var item = new ItemStack(Material.DIAMOND);

    assertThat(call(new InventoryMoveItemEvent(claimChest, item, wildHopper, true)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(wildHopper, item, claimChest, false)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(claimChest, item, claimHopper, true)).isCancelled())
        .isFalse();
    assertThat(call(new InventoryMoveItemEvent(claimChest, item, wildHopper, true)).isCancelled())
        .isTrue();
    assertThat(plugin.denials.totals())
        .as("two refused routes count once each; retrying one inside the window adds nothing")
        .containsExactly(
            java.util.Map.entry(
                new ProtectionDenials.Key(
                    ProtectionDenials.Act.ITEM_TRANSFER,
                    ProtectionDenials.Reason.BORDER,
                    ProtectionDenials.Land.TOWN),
                2L));
  }

  /**
   * An inventory at column {@code x}. MockBukkit's block inventories all report one fixed location,
   * so this stands in with a proxy that knows only where it is, which is all the listener asks.
   */
  private Inventory container(int x, @Nullable Object holder) {
    var location = new Location(world, x, Y, Z);
    return (Inventory)
        Proxy.newProxyInstance(
            Inventory.class.getClassLoader(),
            new Class<?>[] {Inventory.class},
            (proxy, method, arguments) ->
                switch (method.getName()) {
                  case "getLocation" -> location.clone();
                  case "getHolder" -> holder;
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  private Inventory container(int x) {
    return container(x, null);
  }

  /**
   * A cart standing at wherever it is but placed at column {@code placedAt}, as the listener sees
   * it: only where it came from.
   */
  private Entity cartPlacedAt(int placedAt) {
    return cartPlacedAt(placedAt, new PersistentDataContainerMock());
  }

  /**
   * A cart put down at column {@code placedAt}, carrying {@code data} (who placed it, if anyone).
   */
  private Entity cartPlacedAt(int placedAt, PersistentDataContainer data) {
    var origin = new Location(world, placedAt, Y, Z);
    return (Entity)
        Proxy.newProxyInstance(
            Entity.class.getClassLoader(),
            new Class<?>[] {Entity.class, InventoryHolder.class},
            (proxy, method, arguments) ->
                switch (method.getName()) {
                  case "getOrigin", "getLocation" -> origin.clone();
                  case "getPersistentDataContainer" -> data;
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  @Test
  void aCartRolledInFromOutsideCannotLoadFromATownsChest() {
    var chest = container(CLAIM_X + 3);
    var outsidersCart = container(CLAIM_X + 3, cartPlacedAt(WILD_X));
    var townsCart = container(CLAIM_X + 3, cartPlacedAt(CLAIM_X + 5));
    var item = new ItemStack(Material.DIAMOND);

    assertThat(call(new InventoryMoveItemEvent(chest, item, outsidersCart, false)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(chest, item, townsCart, false)).isCancelled())
        .isFalse();
  }

  @Test
  void aCartTheOwnerPutDownOutsideLoadsFromTheirTownsChest() {
    var chest = container(CLAIM_X + 3);
    var item = new ItemStack(Material.DIAMOND);
    var alicesData = new PersistentDataContainerMock();
    alicesData.set(
        new NamespacedKey(plugin, "placed_by"),
        PersistentDataType.STRING,
        alice.getUniqueId().toString());
    var bobsData = new PersistentDataContainerMock();
    bobsData.set(
        new NamespacedKey(plugin, "placed_by"),
        PersistentDataType.STRING,
        bob.getUniqueId().toString());
    var alicesCart = container(CLAIM_X + 3, cartPlacedAt(WILD_X, alicesData));
    var bobsCart = container(CLAIM_X + 3, cartPlacedAt(WILD_X, bobsData));

    assertThat(call(new InventoryMoveItemEvent(chest, item, alicesCart, false)).isCancelled())
        .isFalse();
    assertThat(call(new InventoryMoveItemEvent(chest, item, bobsCart, false)).isCancelled())
        .isTrue();
  }

  /** A double chest whose left half is at column {@code left} and right half at {@code right}. */
  private Inventory doubleChest(int left, int right) {
    var leftHalf = container(left);
    var rightHalf = container(right);
    return (Inventory)
        Proxy.newProxyInstance(
            DoubleChestInventory.class.getClassLoader(),
            new Class<?>[] {DoubleChestInventory.class},
            (proxy, method, arguments) ->
                switch (method.getName()) {
                  case "getLeftSide" -> leftHalf;
                  case "getRightSide" -> rightHalf;
                  case "getHolder" -> null;
                  case "getLocation" -> new Location(world, left, Y, Z);
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  @Test
  void aHopperUnderTheWildHalfOfAStraddlingChestCannotDrainIt() {
    var straddling = doubleChest(WILD_X, CLAIM_X);
    var wildHopper = container(WILD_X);
    var claimHopper = container(CLAIM_X);
    var wildChest = doubleChest(WILD_X - 1, WILD_X);
    var item = new ItemStack(Material.DIAMOND);

    assertThat(call(new InventoryMoveItemEvent(straddling, item, wildHopper, true)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(straddling, item, claimHopper, true)).isCancelled())
        .isTrue();
    assertThat(call(new InventoryMoveItemEvent(wildChest, item, wildHopper, true)).isCancelled())
        .isFalse();
  }

  @Test
  void anExplosionOutsideLeavesTheClaimsBlocksAlone() {
    var center = block(WILD_X - 1, Y, Z);
    var wildBlock = block(WILD_X, Y, Z);
    var blocks =
        new ArrayList<>(List.of(wildBlock, block(CLAIM_X, Y, Z), block(CLAIM_X + 1, Y, Z)));

    var event =
        call(new BlockExplodeEvent(center, center.getState(), blocks, 1f, ExplosionResult.DESTROY));

    assertThat(event.blockList()).containsExactly(wildBlock);
  }

  @Test
  void anExplosionInsideAClaimWithExplosionsOffChangesNothing() {
    var center = block(CLAIM_X + 5, Y, Z);
    var blocks = new ArrayList<>(List.of(block(CLAIM_X + 4, Y, Z), block(CLAIM_X + 6, Y, Z)));

    var event =
        call(new BlockExplodeEvent(center, center.getState(), blocks, 1f, ExplosionResult.DESTROY));

    assertThat(event.blockList()).isEmpty();
  }

  @Test
  void outsidersCannotHurtATownsAnimalsButMayFightMobs() {
    var cow = world.spawnEntity(new Location(world, 170, Y, Z), EntityType.COW);
    var zombie = world.spawnEntity(new Location(world, 170, Y, Z), EntityType.ZOMBIE);
    var wildCow = world.spawnEntity(new Location(world, 150, Y, Z), EntityType.COW);

    assertThat(hitAllowed(bob, cow)).isFalse();
    assertThat(hitAllowed(alice, cow)).isTrue();
    assertThat(hitAllowed(bob, zombie)).isTrue();
    assertThat(hitAllowed(bob, wildCow)).isTrue();
  }

  @Test
  void pvpIsOnInNewClaimsAndTheWildButOffInSpawnAndWhereATownTurnsItOff()
      throws InterruptedException {
    optInToPvp(alice);
    optInToPvp(bob);
    bob.teleport(new Location(world, 150, Y, Z));
    alice.teleport(new Location(world, 152, Y, Z));
    assertThat(hitAllowed(bob, alice)).isTrue();

    alice.teleport(new Location(world, 165, Y, Z));
    assertThat(hitAllowed(bob, alice)).isTrue();

    server.dispatchCommand(alice, "claim flag pvp false");
    awaitLine(alice, "pvp is now off here.");
    assertThat(hitAllowed(bob, alice)).isFalse();

    alice.teleport(new Location(world, 5, Y, 5));
    bob.teleport(new Location(world, 6, Y, 5));
    assertThat(hitAllowed(bob, alice)).isFalse();
  }

  @Test
  void aSealedWorldHasNoPvpSwitchesClaimsOrLocks() throws InterruptedException {
    plugin.sealed.seal("arena");
    var arena = server.addSimpleWorld("arena");
    server.dispatchCommand(bob, "pvp status");
    awaitLine(bob, "Your PvP is off.");
    alice.teleport(new Location(world, WILD_X - 5, Y, Z));
    bob.teleport(new Location(world, WILD_X - 6, Y, Z));
    assertThat(hitAllowed(alice, bob)).isFalse();

    alice.teleport(new Location(arena, 5, Y, 5));
    bob.teleport(new Location(arena, 6, Y, 5));

    assertThat(hitAllowed(alice, bob)).isTrue();
    assertThat(hitAllowed(bob, alice)).isTrue();
    var protection = plugin.services.require(Protection.class);
    assertThat(
            protection
                .checkHarm(
                    alice.getUniqueId(), alice.getLocation(), HarmTarget.PLAYER, bob.getLocation())
                .isAllowed())
        .isTrue();
    assertThat(
            protection
                .check(bob.getUniqueId(), ProtectedAction.SET_HOME, new Location(arena, 8, Y, 8))
                .isAllowed())
        .isTrue();
    assertThat(breakAllowed(bob, arena.getBlockAt(170, Y, Z))).isTrue();
  }

  @Test
  void theProtectionPortAnswersOtherModules() {
    var protection = plugin.services.require(Protection.class);
    var inAegis = new Location(world, 170, Y, Z);
    var atSpawn = new Location(world, 8, Y, 8);

    var denied = protection.check(bob.getUniqueId(), ProtectedAction.TELEPORT_INTO, inAegis);
    assertThat(denied).isInstanceOf(Decision.Denied.class);
    assertThat(plain(((Decision.Denied) denied).reason()))
        .isEqualTo("[Towns]: Aegis owns this land; you can't teleport in here.");
    assertThat(protection.check(alice.getUniqueId(), ProtectedAction.SET_HOME, inAegis).isAllowed())
        .isTrue();
    assertThat(
            protection.check(bob.getUniqueId(), ProtectedAction.TELEPORT_INTO, atSpawn).isAllowed())
        .isTrue();
    assertThat(protection.check(bob.getUniqueId(), ProtectedAction.SET_HOME, atSpawn).isAllowed())
        .isFalse();
    assertThat(
            protection
                .check(bob.getUniqueId(), ProtectedAction.BUILD, new Location(world, 500, Y, 0))
                .isAllowed())
        .isTrue();
  }

  @Test
  void bypassLetsStaffBuildButNotFight() {
    bob.addAttachment(plugin, Guard.BYPASS_PERMISSION, true);

    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
    assertThat(breakAllowed(bob, block(0, Y, 0))).isTrue();
  }

  @Test
  void claimInfoDescribesTheLandUnderfoot() throws InterruptedException {
    alice.teleport(new Location(world, 165, Y, Z));
    server.dispatchCommand(alice, "claim info");
    assertThat(awaitLine(alice, "belongs to"))
        .anyMatch(line -> line.startsWith("[Towns]: This chunk belongs to Aegis. Flags: pvp on"));

    bob.teleport(new Location(world, 0, Y, 0));
    server.dispatchCommand(bob, "claim info");
    awaitLine(bob, "This is Spawn, an admin region; it cannot be claimed.");
  }

  @Test
  void outsidersCannotClaimOrUnclaimAndClaimsFollowTheRules() throws InterruptedException {
    // Arrange positions directly; protected arrivals themselves are covered by teleport checks.
    bob.setLocation(new Location(world, 165, Y, Z));
    server.dispatchCommand(bob, "unclaim");
    awaitLine(bob, "You have no camp or town.");

    server.dispatchCommand(bob, "town create Bastion");
    awaitLine(bob, "Founding a town takes Governor I.");
    bob.addAttachment(plugin, Track.GOVERNOR.permission(1), true);
    server.dispatchCommand(bob, "town create Bastion");
    awaitLine(bob, "Founded Bastion");
    server.dispatchCommand(bob, "claim");
    awaitLine(bob, "This chunk already belongs to Aegis.");
    bob.setLocation(new Location(world, 8, Y, 8));
    server.dispatchCommand(bob, "claim");
    awaitLine(bob, "Spawn is protected and cannot be claimed.");
    bob.setLocation(new Location(world, 140, Y, Z));
    server.dispatchCommand(bob, "claim");
    awaitLine(bob, "This chunk is within 2 chunks of Aegis.");
  }

  @Test
  void flagsOpenAClaimToOutsiders() throws InterruptedException {
    alice.teleport(new Location(world, 165, Y, Z));
    server.dispatchCommand(alice, "claim flag public-build true");
    awaitLine(alice, "public-build is now on here.");

    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
    assertThat(breakAllowed(bob, block(180, Y, Z))).isFalse();
  }

  @Test
  void claimsSurviveARestart() {
    server.getPluginManager().disablePlugin(plugin);
    MockBukkit.unmock();

    server = MockBukkit.mock();
    world = TownsTestPlugin.addWorld(server, "world");
    load();
    var stranger = server.addPlayer("Stranger");

    assertThat(breakAllowed(stranger, world.getBlockAt(CLAIM_X, Y, Z))).isFalse();
    assertThat(breakAllowed(stranger, world.getBlockAt(185, Y, Z))).isFalse();
    assertThat(breakAllowed(stranger, world.getBlockAt(WILD_X, Y, Z))).isTrue();
  }

  @Test
  void deletingTheTownReleasesItsLand() throws InterruptedException {
    server.dispatchCommand(alice, "town delete Aegis");
    awaitLine(alice, "Deleted Aegis and released its 2 chunk(s).");

    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
  }
}
