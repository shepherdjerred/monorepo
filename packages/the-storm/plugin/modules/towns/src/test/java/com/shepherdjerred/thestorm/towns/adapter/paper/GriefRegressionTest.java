package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.reflect.Proxy;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Raid;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Vehicle;
import org.bukkit.entity.Wither;
import org.bukkit.entity.Wolf;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityInteractEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.raid.RaidTriggerEvent;
import org.bukkit.event.vehicle.VehicleEnterEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Regression tests for the grief holes the first review found, on MockBukkit. Holes MockBukkit
 * cannot simulate are listed in {@code E2E-CASES.md} and covered by pure-domain tests.
 */
final class GriefRegressionTest extends AegisServer {

  private Block typed(int x, Material type) {
    var block = block(x, Y, Z);
    block.setType(type);
    return block;
  }

  // P0-1: arrows, thrown items and mobs pressing buttons and plates.

  @Test
  void anOutsidersArrowCannotPressATownsButton() {
    var button = typed(CLAIM_X + 2, Material.OAK_BUTTON);
    var arrow = world.spawn(new Location(world, CLAIM_X + 2, Y, Z), Arrow.class);

    arrow.setShooter(bob);
    assertThat(call(new EntityInteractEvent(arrow, button)).isCancelled()).isTrue();
    arrow.setShooter(alice);
    assertThat(call(new EntityInteractEvent(arrow, button)).isCancelled()).isFalse();
  }

  @Test
  void anOutsidersPetCannotTrampleATownsFarmland() {
    var farmland = typed(CLAIM_X + 2, Material.FARMLAND);
    var wolf = world.spawn(new Location(world, CLAIM_X + 2, Y + 1, Z), Wolf.class);
    wolf.setOwner(bob);

    assertThat(call(new EntityInteractEvent(wolf, farmland)).isCancelled()).isTrue();
  }

  // P0-2: redstone wired into a claim from the wilderness.

  private boolean placeAllowed(PlayerMock player, int x, Material type) {
    return placeAllowed(player, block(x, Y, Z), type);
  }

  private boolean placeAllowed(PlayerMock player, Block placed, Material type) {
    var against = placed.getRelative(BlockFace.DOWN);
    var replaced = placed.getState();
    placed.setType(type);
    var item = type == Material.REDSTONE_WIRE ? Material.REDSTONE : type;
    var event =
        new BlockPlaceEvent(
            placed, replaced, against, new ItemStack(item), player, true, EquipmentSlot.HAND);
    return !call(event).isCancelled();
  }

  @Test
  void anOutsiderCannotWireRedstoneAgainstAClaim() {
    assertThat(placeAllowed(bob, WILD_X, Material.LEVER)).isFalse();
    assertThat(placeAllowed(bob, WILD_X, Material.REDSTONE_TORCH)).isFalse();
    assertThat(placeAllowed(bob, WILD_X, Material.REDSTONE_BLOCK)).isFalse();
    assertThat(placeAllowed(bob, WILD_X - 1, Material.REDSTONE_WIRE))
        .as("two steps from the claim, it powers the claim through one block")
        .isFalse();
    assertThat(placeAllowed(bob, WILD_X - 2, Material.REDSTONE_WIRE)).isTrue();
    assertThat(placeAllowed(bob, WILD_X, Material.COBBLESTONE)).isTrue();
    assertThat(placeAllowed(alice, WILD_X, Material.LEVER)).isTrue();
  }

  // P1-4: tamed pets act for their owners.

  @Test
  void anOutsidersPetCannotHurtATownsAnimals() {
    var cow = world.spawnEntity(new Location(world, 170, Y, Z), EntityType.COW);
    var wolf = world.spawn(new Location(world, 170, Y, Z), Wolf.class);

    wolf.setOwner(bob);
    assertThat(hitAllowed(wolf, cow)).isFalse();
    wolf.setOwner(alice);
    assertThat(hitAllowed(wolf, cow)).isTrue();
  }

  // P1-5: portals arrive like teleports.

  @Test
  void aPortalCannotDropAnOutsiderIntoATown() {
    var from = new Location(world, 0, Y, 500);
    var into = new Location(world, 170, Y, Z);
    var wild = new Location(world, 150, Y, Z);

    assertThat(
            call(new PlayerPortalEvent(
                    bob, from, into, PlayerTeleportEvent.TeleportCause.NETHER_PORTAL))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new PlayerPortalEvent(
                    bob, from, wild, PlayerTeleportEvent.TeleportCause.NETHER_PORTAL))
                .isCancelled())
        .isFalse();
    assertThat(
            call(new PlayerPortalEvent(
                    alice, from, into, PlayerTeleportEvent.TeleportCause.NETHER_PORTAL))
                .isCancelled())
        .isFalse();
  }

  // P1-6: raids.

  private boolean raidAllowed(PlayerMock player, Location centre) {
    var raid =
        (Raid)
            Proxy.newProxyInstance(
                Raid.class.getClassLoader(),
                new Class<?>[] {Raid.class},
                (proxy, method, arguments) -> {
                  if (method.getName().equals("getLocation")) {
                    return centre.clone();
                  }
                  throw new UnsupportedOperationException(method.getName());
                });
    return !call(new RaidTriggerEvent(raid, world, player)).isCancelled();
  }

  @Test
  void anOutsiderCannotStartARaidOnATown() {
    var town = new Location(world, 170, Y, Z);
    var nearTown = new Location(world, 120, Y, Z);
    var farWild = new Location(world, 600, Y, Z);

    bob.teleport(farWild);
    assertThat(raidAllowed(bob, town)).isFalse();
    assertThat(raidAllowed(bob, farWild)).isTrue();
    assertThat(raidAllowed(bob, nearTown)).as("Aegis is within the raid's 64 blocks").isFalse();
    // Arrange a player already inside the claim; teleporting there is now correctly denied.
    bob.setLocation(town);
    assertThat(raidAllowed(bob, farWild)).isFalse();
    alice.teleport(town);
    assertThat(raidAllowed(alice, town)).isTrue();
    assertThat(raidAllowed(alice, nearTown)).isTrue();
  }

  @Test
  void staffBypassAllowsRaidsNearForeignLand() {
    bob.addAttachment(plugin, Guard.BYPASS_PERMISSION, true);
    bob.setLocation(new Location(world, 120, Y, Z));

    assertThat(raidAllowed(bob, new Location(world, 120, Y, Z))).isTrue();
  }

  @Test
  void explosiveBedsNeedBuildPermissionEvenWhenPublicSwitchesAreAllowed()
      throws InterruptedException {
    alice.setLocation(new Location(world, CLAIM_X, Y, Z));
    server.dispatchCommand(alice, "claim flag public-switches true");
    awaitLine(alice, "public-switches is now on here.");
    var bed = typed(CLAIM_X, Material.RED_BED);
    var click =
        call(
            new PlayerInteractEvent(
                bob, Action.RIGHT_CLICK_BLOCK, null, bed, BlockFace.UP, EquipmentSlot.HAND));

    assertThat(click.useInteractedBlock()).isEqualTo(org.bukkit.event.Event.Result.DENY);
    assertThat(click.useItemInHand()).isEqualTo(org.bukkit.event.Event.Result.DENY);
  }

  @Test
  void chargingAnAnchorNeedsBuildPermissionEvenWhenPublicSwitchesAreAllowed()
      throws InterruptedException {
    alice.setLocation(new Location(world, CLAIM_X, Y, Z));
    server.dispatchCommand(alice, "claim flag public-switches true");
    awaitLine(alice, "public-switches is now on here.");
    var anchor = typed(CLAIM_X, Material.RESPAWN_ANCHOR);
    var click =
        call(
            new PlayerInteractEvent(
                bob,
                Action.RIGHT_CLICK_BLOCK,
                new ItemStack(Material.GLOWSTONE),
                anchor,
                BlockFace.UP,
                EquipmentSlot.HAND));

    assertThat(click.useItemInHand()).isEqualTo(org.bukkit.event.Event.Result.DENY);
  }

  // P1-7: vehicles carrying animals off. (MockBukkit's boats cannot report being leashed, so a
  // pig stands in as the vehicle; leashed boats are in E2E-CASES.md.)

  @Test
  void aVehicleInTheWildCannotPickUpATownsAnimal() {
    var cow = world.spawnEntity(new Location(world, CLAIM_X, Y, Z), EntityType.COW);
    var wildPig = (Vehicle) world.spawnEntity(new Location(world, WILD_X, Y, Z), EntityType.PIG);
    var townPig =
        (Vehicle) world.spawnEntity(new Location(world, CLAIM_X + 1, Y, Z), EntityType.PIG);

    assertThat(call(new VehicleEnterEvent(wildPig, cow)).isCancelled()).isTrue();
    assertThat(call(new VehicleEnterEvent(townPig, cow)).isCancelled()).isFalse();
  }

  @Test
  void onlyScriptedNpcsRideCompanionMountsOnSomeoneElsesLand() {
    var horse = (Vehicle) world.spawnEntity(new Location(world, CLAIM_X, Y, Z), EntityType.HORSE);
    var outrider = server.addPlayer("Outrider");
    outrider.addScoreboardTag("storm_scripted_npc");

    assertThat(call(new VehicleEnterEvent(horse, bob)).isCancelled()).isTrue();
    assertThat(call(new VehicleEnterEvent(horse, outrider)).isCancelled()).isFalse();
    assertThat(call(new EntityMountEvent(outrider, horse)).isCancelled()).isFalse();
  }

  // P1-10: withers.

  @Test
  void anOutsiderCannotBuildAWitherNearATown() {
    // Chunk 15 is within 8 chunks of Aegis but not of spawn; chunk 62 is far from both.
    block(250, Y - 1, Z).setType(Material.SOUL_SAND);
    block(1000, Y - 1, Z).setType(Material.SOUL_SAND);

    assertThat(placeAllowed(bob, 250, Material.WITHER_SKELETON_SKULL)).isFalse();
    assertThat(placeAllowed(alice, 250, Material.WITHER_SKELETON_SKULL)).isTrue();
    assertThat(placeAllowed(bob, 1000, Material.WITHER_SKELETON_SKULL)).isTrue();
  }

  @Test
  void nobodyCanBuildAWitherNearAHeritageSite() {
    // The synthetic heritage Spawn footprint occupies chunk 62500,62500.
    var near = block(62_508 * 16, Y, 62_492 * 16);
    var far = block(62_509 * 16, Y, 62_500 * 16);
    near.getRelative(BlockFace.DOWN).setType(Material.SOUL_SAND);
    far.getRelative(BlockFace.DOWN).setType(Material.SOUL_SAND);

    assertThat(placeAllowed(alice, near, Material.WITHER_SKELETON_SKULL)).isFalse();
    assertThat(placeAllowed(alice, far, Material.WITHER_SKELETON_SKULL)).isTrue();
  }

  @Test
  void staffBypassAllowsWitherSkullsNearForeignLand() {
    bob.addAttachment(plugin, Guard.BYPASS_PERMISSION, true);
    block(250, Y - 1, Z).setType(Material.SOUL_SAND);

    assertThat(placeAllowed(bob, 250, Material.WITHER_SKELETON_SKULL)).isTrue();
    var wither = (Wither) world.spawnEntity(new Location(world, 250, Y, Z), EntityType.WITHER);
    var spawn = call(new CreatureSpawnEvent(wither, CreatureSpawnEvent.SpawnReason.BUILD_WITHER));
    assertThat(spawn.isCancelled()).isFalse();
  }
}
