package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Minecart;
import org.bukkit.entity.Villager;
import org.bukkit.entity.Zombie;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityInteractEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.vehicle.VehicleEnterEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** What a visitor may and may not do in a Skylands landmark. */
final class PlaceVisitorTest extends PlaceServer {

  private Event.Result click(PlayerMock player, Block block, Action action) {
    return call(new PlayerInteractEvent(
            player, action, null, block, BlockFace.UP, EquipmentSlot.HAND))
        .useInteractedBlock();
  }

  private boolean placeAllowed(PlayerMock player, int x, Material type) {
    var placed = block(x, Y, Z);
    var replaced = placed.getState();
    placed.setType(type);
    var event =
        new BlockPlaceEvent(
            placed,
            replaced,
            placed.getRelative(BlockFace.DOWN),
            new ItemStack(type),
            player,
            true,
            EquipmentSlot.HAND);
    return !call(event).isCancelled();
  }

  private boolean pourAllowed(int x) {
    return !call(new PlayerBucketEmptyEvent(
            bob,
            block(x, Y, Z),
            block(x, Y - 1, Z),
            BlockFace.UP,
            Material.LAVA_BUCKET,
            new ItemStack(Material.BUCKET),
            EquipmentSlot.HAND))
        .isCancelled();
  }

  @Test
  void nobodyBreaksBuildsOrPoursThereNorInTheMarginAndTheyAreToldWhy() throws InterruptedException {
    for (var x : List.of(SPIRE_X, SPIRE_EDGE)) {
      assertThat(breakAllowed(bob, block(x, Y, Z))).as("break at %s", x).isFalse();
      assertThat(placeAllowed(bob, x, Material.STONE)).as("place at %s", x).isFalse();
      assertThat(pourAllowed(x)).as("pour at %s", x).isFalse();
    }
    assertThat(awaitLine(bob, "Thunderhead Spire"))
        .contains("[Protection]: Thunderhead Spire is protected; you can't break things here.");

    assertThat(breakAllowed(bob, block(SPIRE_EDGE - 1, Y, Z))).isTrue();
    assertThat(placeAllowed(bob, SPIRE_EDGE - 1, Material.STONE)).isTrue();
    assertThat(pourAllowed(SPIRE_EDGE - 1)).isTrue();
  }

  @Test
  void smallFindsStayBreakable() {
    assertThat(breakAllowed(bob, block(HUT_X, Y, Z))).isTrue();
    assertThat(placeAllowed(bob, HUT_X, Material.STONE)).isTrue();
  }

  @Test
  void staffWithBypassMayChangeIt() {
    bob.addAttachment(plugin, Guard.BYPASS_PERMISSION, true);
    assertThat(breakAllowed(bob, block(SPIRE_X, Y, Z))).isTrue();
    assertThat(placeAllowed(bob, SPIRE_X, Material.STONE)).isTrue();
  }

  @ParameterizedTest
  @EnumSource(
      value = Material.class,
      names = {
        "OAK_DOOR",
        "COPPER_TRAPDOOR",
        "OAK_FENCE_GATE",
        "STONE_BUTTON",
        "LEVER",
        "BELL",
        "VAULT",
        "CHEST",
        "BARREL",
        "RED_BED",
        "CRAFTING_TABLE"
      })
  void everyoneMayUse(Material type) {
    assertThat(click(bob, typed(SPIRE_X, type), Action.RIGHT_CLICK_BLOCK))
        .isNotEqualTo(Event.Result.DENY);
  }

  @ParameterizedTest
  @EnumSource(
      value = Material.class,
      names = {"RESPAWN_ANCHOR", "REPEATER", "NOTE_BLOCK", "POTTED_POPPY", "CAKE"})
  void nobodyMayUse(Material type) {
    assertThat(click(bob, typed(SPIRE_X, type), Action.RIGHT_CLICK_BLOCK))
        .isEqualTo(Event.Result.DENY);
  }

  @Test
  void platesWorkUnderPlayersAndMobsButNobodyTramplesAField() {
    var plate = typed(SPIRE_X, Material.STONE_PRESSURE_PLATE);
    assertThat(click(bob, plate, Action.PHYSICAL)).isNotEqualTo(Event.Result.DENY);
    var zombie = zombie(SPIRE_X);
    assertThat(call(new EntityInteractEvent(zombie, plate)).isCancelled()).isFalse();

    var field = typed(SPIRE_X + 1, Material.FARMLAND);
    assertThat(click(bob, field, Action.PHYSICAL)).isEqualTo(Event.Result.DENY);
    assertThat(call(new EntityInteractEvent(zombie, field)).isCancelled()).isTrue();
  }

  /** A bed explodes where nobody can sleep, so only worlds like the overworld open theirs. */
  @Test
  void aBedStaysShutInTheNether() {
    world.setEnvironment(org.bukkit.World.Environment.NETHER);
    assertThat(click(bob, typed(SPIRE_X, Material.RED_BED), Action.RIGHT_CLICK_BLOCK))
        .isEqualTo(Event.Result.DENY);
  }

  @Test
  void everyoneMayTradeAndRideButNotHurtVillagersOrWreckCarts() {
    var villager = world.spawn(spot(SPIRE_X), Villager.class);
    assertThat(call(new PlayerInteractEntityEvent(bob, villager)).isCancelled()).isFalse();
    assertThat(hitAllowed(bob, villager)).isFalse();

    var cart = world.spawn(spot(SPIRE_X), Minecart.class);
    assertThat(call(new VehicleEnterEvent(cart, bob)).isCancelled()).isFalse();
  }

  @Test
  void monstersSpawnAndMayBeFought() {
    var zombie = (LivingEntity) world.spawn(spot(SPIRE_X), Zombie.class);
    for (var reason :
        List.of(
            CreatureSpawnEvent.SpawnReason.NATURAL, CreatureSpawnEvent.SpawnReason.TRIAL_SPAWNER)) {
      assertThat(call(new CreatureSpawnEvent(zombie, reason)).isCancelled()).isFalse();
    }
    assertThat(hitAllowed(bob, zombie)).isTrue();
    bob.teleport(spot(SPIRE_X));
    assertThat(hitAllowed(zombie, bob)).isTrue();
  }

  @Test
  void dropsAreAnyonesExceptWhatIsKeptForSomeoneElse() {
    var drop = world.dropItem(spot(SPIRE_X), ItemStack.of(Material.BONE));
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, drop, 0)).isCancelled()).isFalse();
    NpcGiftDrops.reserve(drop, alice.getUniqueId());
    assertThat(call(new PlayerAttemptPickupItemEvent(bob, drop, 0)).isCancelled()).isTrue();
  }

  @Test
  void pearlsAndWarpsMayLandThere() {
    for (var cause :
        List.of(
            PlayerTeleportEvent.TeleportCause.ENDER_PEARL,
            PlayerTeleportEvent.TeleportCause.PLUGIN)) {
      var event = new PlayerTeleportEvent(bob, spot(0), spot(SPIRE_X), cause);
      assertThat(call(event).isCancelled()).as("%s", cause).isFalse();
    }
  }

  @Test
  void anArrowPressesAButtonButBreaksNoPot() {
    var arrow = world.spawn(spot(SPIRE_X), Arrow.class);
    arrow.setShooter(bob);
    assertThat(
            call(new EntityInteractEvent(arrow, typed(SPIRE_X, Material.OAK_BUTTON))).isCancelled())
        .isFalse();
    assertThat(
            call(new org.bukkit.event.entity.ProjectileHitEvent(
                    arrow, null, typed(SPIRE_X, Material.DECORATED_POT), BlockFace.UP))
                .isCancelled())
        .isTrue();
  }

  /** Chunk (12, 10) borders Aegis, and the spire's margin reaches into it. */
  @Test
  void aTownCannotClaimAChunkThatTouchesIt() throws InterruptedException {
    alice.teleport(new Location(world, 193, 200, Z));
    assertThat(server.dispatchCommand(alice, "claim")).isTrue();
    assertThat(awaitLine(alice, "cannot be claimed"))
        .anyMatch(line -> line.contains("Thunderhead Spire is protected and cannot be claimed."));
    assertThat(breakAllowed(bob, block(193, Y, Z))).as("still wilderness").isTrue();
  }

  @Test
  void noWitherIsBuiltNearIt() {
    block(HUT_X - 100, Y - 1, Z).setType(Material.SOUL_SAND);
    assertThat(placeAllowed(bob, HUT_X - 100, Material.WITHER_SKELETON_SKULL)).isFalse();
  }
}
