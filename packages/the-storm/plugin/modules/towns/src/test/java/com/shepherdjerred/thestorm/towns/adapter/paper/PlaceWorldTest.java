package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.bukkit.ExplosionResult;
import org.bukkit.Material;
import org.bukkit.TreeType;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Directional;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.ItemFrame;
import org.bukkit.entity.LightningStrike;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Sheep;
import org.bukkit.entity.Skeleton;
import org.bukkit.entity.Snowman;
import org.bukkit.entity.SplashPotion;
import org.bukkit.entity.Villager;
import org.bukkit.entity.WanderingTrader;
import org.bukkit.entity.WindCharge;
import org.bukkit.entity.Wither;
import org.bukkit.entity.Zombie;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockGrowEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.block.EntityBlockFormEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.block.TNTPrimeEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.hanging.HangingBreakByEntityEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.world.StructureGrowEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;

/** What the world itself may and may not do to a Skylands landmark. */
final class PlaceWorldTest extends PlaceServer {

  /** The last wilderness column before the landmark's margin. */
  private static final int OUTSIDE = SPIRE_EDGE - 1;

  private Block at(int x) {
    return block(x, Y, Z);
  }

  private BlockState turned(int x, Material type) {
    var state = at(x).getState();
    state.setType(type);
    return state;
  }

  private boolean changeAllowed(Entity entity, int x, Material to) {
    return !call(new EntityChangeBlockEvent(entity, at(x), to.createBlockData())).isCancelled();
  }

  @Test
  void noExplosionBreaksIt() {
    for (var x : List.of(OUTSIDE, SPIRE_X)) {
      var creeper = creeper(x);
      var wild = at(OUTSIDE);
      var blast =
          call(
              new EntityExplodeEvent(
                  creeper,
                  spot(x),
                  new ArrayList<>(List.of(wild, at(SPIRE_EDGE), at(SPIRE_X))),
                  1f,
                  ExplosionResult.DESTROY));
      assertThat(blast.blockList())
          .as("creeper at %s", x)
          .doesNotContain(at(SPIRE_EDGE), at(SPIRE_X));

      var bed =
          call(
              new BlockExplodeEvent(
                  at(x),
                  at(x).getState(),
                  new ArrayList<>(List.of(at(SPIRE_EDGE), at(SPIRE_X))),
                  1f,
                  ExplosionResult.DESTROY));
      assertThat(bed.blockList()).as("block at %s", x).isEmpty();
      assertThat(
              call(new TNTPrimeEvent(
                      typed(SPIRE_X, Material.TNT), TNTPrimeEvent.PrimeCause.REDSTONE, null, at(x)))
                  .isCancelled())
          .isTrue();
    }
  }

  @Test
  void aPlayersWindChargeOnlyWorksWhatTheyMayUse() {
    var charge = world.spawn(spot(SPIRE_X), WindCharge.class);
    charge.setShooter(bob);
    var door = typed(SPIRE_X, Material.OAK_DOOR);
    var stone = typed(SPIRE_X + 1, Material.STONE);
    var blast =
        call(
            new EntityExplodeEvent(
                charge,
                spot(SPIRE_X),
                new ArrayList<>(List.of(door, stone)),
                1f,
                ExplosionResult.TRIGGER_BLOCK));
    assertThat(blast.blockList()).containsExactly(door);
  }

  @Test
  void fireNeitherStartsNorSpreadsNorBurns() {
    for (var from : List.of(OUTSIDE, SPIRE_X)) {
      for (var cause :
          List.of(BlockIgniteEvent.IgniteCause.SPREAD, BlockIgniteEvent.IgniteCause.LAVA)) {
        assertThat(call(new BlockIgniteEvent(at(SPIRE_EDGE), cause, at(from))).isCancelled())
            .as("%s from %s", cause, from)
            .isTrue();
      }
      assertThat(call(new BlockBurnEvent(at(SPIRE_EDGE), at(from))).isCancelled()).isTrue();
      assertThat(
              call(new BlockSpreadEvent(
                      at(SPIRE_EDGE), at(from), turned(SPIRE_EDGE, Material.FIRE)))
                  .isCancelled())
          .isTrue();
    }
    assertThat(
            call(new BlockIgniteEvent(
                    at(SPIRE_X), BlockIgniteEvent.IgniteCause.FLINT_AND_STEEL, (Entity) bob))
                .isCancelled())
        .isTrue();
  }

  @Test
  void waterAndLavaCannotRunInButItsOwnWaterRuns() {
    assertThat(call(new BlockFromToEvent(at(OUTSIDE), at(SPIRE_EDGE))).isCancelled()).isTrue();
    assertThat(call(new BlockFromToEvent(at(SPIRE_X), at(SPIRE_X + 1))).isCancelled()).isFalse();
    assertThat(call(new BlockFromToEvent(at(SPIRE_EDGE), at(OUTSIDE))).isCancelled()).isFalse();
  }

  @Test
  void pistonsOutsideCannotPushIntoItOrPullFromIt() {
    assertThat(
            call(new BlockPistonExtendEvent(at(OUTSIDE - 1), List.of(at(OUTSIDE)), BlockFace.EAST))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new BlockPistonRetractEvent(at(OUTSIDE), List.of(at(SPIRE_EDGE)), BlockFace.WEST))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new BlockPistonExtendEvent(
                    at(OUTSIDE - 3), List.of(at(OUTSIDE - 2)), BlockFace.EAST))
                .isCancelled())
        .isFalse();
  }

  @Test
  void aDispenserOutsideCannotWorkOnIt() {
    var dispenser = typed(OUTSIDE, Material.DISPENSER);
    var facing = (Directional) dispenser.getBlockData();
    facing.setFacing(BlockFace.EAST);
    dispenser.setBlockData(facing);
    var lava = ItemStack.of(Material.LAVA_BUCKET);
    assertThat(call(new BlockDispenseEvent(dispenser, lava, new Vector(1, 0, 0))).isCancelled())
        .isTrue();
  }

  @Test
  void aHopperOutsideCannotDrainItsChests() {
    var bread = ItemStack.of(Material.BREAD);
    assertThat(
            call(new InventoryMoveItemEvent(
                    container(SPIRE_EDGE), bread, container(OUTSIDE), false))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new InventoryMoveItemEvent(
                    container(SPIRE_X), bread, container(SPIRE_X + 1), false))
                .isCancelled())
        .isFalse();
  }

  @Test
  void treesVinesIceAndDecayLeaveItAlone() {
    var tree =
        call(
            new StructureGrowEvent(
                spot(OUTSIDE),
                TreeType.TREE,
                false,
                null,
                new ArrayList<>(
                    List.of(
                        turned(OUTSIDE, Material.OAK_LEAVES),
                        turned(SPIRE_EDGE, Material.OAK_LEAVES)))));
    assertThat(tree.getBlocks()).extracting(BlockState::getX).containsExactly(OUTSIDE);
    for (var from : List.of(OUTSIDE, SPIRE_X)) {
      assertThat(
              call(new BlockSpreadEvent(
                      at(SPIRE_EDGE), at(from), turned(SPIRE_EDGE, Material.VINE)))
                  .isCancelled())
          .isTrue();
    }
    assertThat(call(new LeavesDecayEvent(at(SPIRE_X))).isCancelled()).isTrue();
    assertThat(call(new BlockFormEvent(at(SPIRE_X), turned(SPIRE_X, Material.ICE))).isCancelled())
        .isTrue();
    assertThat(call(new BlockFadeEvent(at(SPIRE_X), turned(SPIRE_X, Material.WATER))).isCancelled())
        .isTrue();
    assertThat(call(new BlockFormEvent(at(OUTSIDE), turned(OUTSIDE, Material.ICE))).isCancelled())
        .isFalse();
  }

  @Test
  void itsCropsAndGrassGrowBack() {
    var wheat = typed(SPIRE_X, Material.WHEAT);
    assertThat(call(new BlockGrowEvent(wheat, turned(SPIRE_X, Material.WHEAT))).isCancelled())
        .isFalse();
    var cane = typed(SPIRE_X + 1, Material.AIR);
    assertThat(
            call(new BlockGrowEvent(cane, turned(SPIRE_X + 1, Material.SUGAR_CANE))).isCancelled())
        .isTrue();
    var grass = typed(SPIRE_X + 2, Material.GRASS_BLOCK);
    var dirt = typed(SPIRE_X + 3, Material.DIRT);
    assertThat(
            call(new BlockSpreadEvent(dirt, grass, turned(SPIRE_X + 3, Material.GRASS_BLOCK)))
                .isCancelled())
        .isFalse();
  }

  @ParameterizedTest
  @ValueSource(ints = {SPIRE_EDGE, SPIRE_X})
  void monstersAndLightningChangeNothing(int x) {
    assertThat(changeAllowed(world.spawn(spot(x), Enderman.class), x, Material.AIR)).isFalse();
    assertThat(changeAllowed(world.spawn(spot(x), Wither.class), x, Material.AIR)).isFalse();
    assertThat(changeAllowed(world.spawn(spot(x), Snowman.class), x, Material.SNOW)).isFalse();
    assertThat(
            changeAllowed(
                (LightningStrike) world.spawnEntity(spot(x), EntityType.LIGHTNING_BOLT),
                x,
                Material.COPPER_BLOCK))
        .isFalse();
    assertThat(changeAllowed(sand(x), x, Material.SAND)).isFalse();
    var golem = world.spawn(spot(x), Snowman.class);
    assertThat(call(new EntityBlockFormEvent(golem, at(x), turned(x, Material.SNOW))).isCancelled())
        .isTrue();
  }

  @Test
  void villagersFarmAndAnimalsGraze() {
    typed(SPIRE_X, Material.WHEAT);
    assertThat(changeAllowed(world.spawn(spot(SPIRE_X), Villager.class), SPIRE_X, Material.AIR))
        .isTrue();
    typed(SPIRE_X, Material.GRASS_BLOCK);
    assertThat(changeAllowed(world.spawn(spot(SPIRE_X), Sheep.class), SPIRE_X, Material.DIRT))
        .isTrue();
  }

  @Test
  void aSkeletonsArrowBreaksNoPotAndKnocksDownNoPicture() {
    var skeleton = world.spawn(spot(SPIRE_X), Skeleton.class);
    var arrow = arrow(SPIRE_X);
    arrow.setShooter(skeleton);
    assertThat(
            call(new ProjectileHitEvent(
                    arrow, null, typed(SPIRE_X, Material.DECORATED_POT), BlockFace.UP))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new ProjectileHitEvent(arrow, null, typed(SPIRE_X, Material.BELL), BlockFace.UP))
                .isCancelled())
        .isFalse();

    var stand = world.spawn(spot(SPIRE_X), ArmorStand.class);
    assertThat(hitAllowed(skeleton, stand)).isFalse();
    var frame = world.spawn(spot(SPIRE_X), ItemFrame.class);
    var source = DamageSource.builder(DamageType.ARROW).build();
    assertThat(call(new HangingBreakByEntityEvent(frame, arrow, source)).isCancelled()).isTrue();
  }

  private static boolean hurts(LivingEntity victim, DamageSource source) {
    victim.setNoDamageTicks(0);
    return !((LivingEntityMock) victim).simulateDamage(1.0, source).isCancelled();
  }

  private static boolean hurts(LivingEntity victim, Entity damager, DamageType type) {
    return hurts(victim, DamageSource.builder(type).withDirectEntity(damager).build());
  }

  /** Whether mobs, their arrows, lightning and fire from either may hurt {@code victim}. */
  private List<Boolean> harms(LivingEntity victim, int x) {
    var zombie = world.spawn(spot(x), Zombie.class);
    var arrow = arrow(x);
    arrow.setShooter(world.spawn(spot(x), Skeleton.class));
    var bolt = (LightningStrike) world.spawnEntity(spot(x), EntityType.LIGHTNING_BOLT);
    return List.of(
        hurts(victim, zombie, DamageType.MOB_ATTACK),
        hurts(victim, arrow, DamageType.ARROW),
        hurts(victim, bolt, DamageType.LIGHTNING_BOLT),
        !call(new EntityCombustByEntityEvent(bolt, victim, 8f)).isCancelled(),
        !call(new EntityCombustByEntityEvent(zombie, victim, 8f)).isCancelled());
  }

  @ParameterizedTest
  @ValueSource(ints = {SPIRE_EDGE, SPIRE_X})
  void mobsAndLightningCannotHurtItsVillagers(int x) {
    for (var type : List.of(Villager.class, WanderingTrader.class)) {
      assertThat(harms(world.spawn(spot(x), type), x)).as(type.getSimpleName()).containsOnly(false);
    }
  }

  @Test
  void mobsStillHurtWildVillagersAndOtherMobsInside() {
    assertThat(harms(world.spawn(spot(OUTSIDE), Villager.class), OUTSIDE)).containsOnly(true);
    assertThat(harms(world.spawn(spot(SPIRE_X), Zombie.class), SPIRE_X)).containsOnly(true);
  }

  @Test
  void theVoidStillTakesItsVillagers() {
    var villager = world.spawn(spot(SPIRE_X), Villager.class);
    assertThat(hurts(villager, DamageSource.builder(DamageType.OUT_OF_WORLD).build())).isTrue();
  }

  @Test
  void aMobsPotionMissesItsVillagers() {
    var villager = world.spawn(spot(SPIRE_X), Villager.class);
    var zombie = world.spawn(spot(SPIRE_X), Zombie.class);
    var potion = world.spawn(spot(SPIRE_X), SplashPotion.class);
    potion.setShooter(world.spawn(spot(SPIRE_X), Skeleton.class));
    var splash =
        call(
            new PotionSplashEvent(
                potion, null, null, null, new HashMap<>(Map.of(villager, 1.0, zombie, 1.0))));
    assertThat(splash.getIntensity(villager)).isZero();
    assertThat(splash.getIntensity(zombie)).isEqualTo(1.0);
  }

  @Test
  void itsVillagersAreNeitherTurnedNorHunted() {
    for (var x : List.of(OUTSIDE, SPIRE_X)) {
      var wild = x == OUTSIDE;
      var villager = world.spawn(spot(x), Villager.class);
      var zombie = world.spawn(spot(x), Zombie.class);
      for (var reason :
          List.of(
              EntityTransformEvent.TransformReason.INFECTION,
              EntityTransformEvent.TransformReason.LIGHTNING)) {
        assertThat(call(new EntityTransformEvent(villager, List.of(zombie), reason)).isCancelled())
            .as("%s at %s", reason, x)
            .isNotEqualTo(wild);
      }
      assertThat(
              call(new EntityTargetLivingEntityEvent(
                      zombie, villager, EntityTargetEvent.TargetReason.CLOSEST_ENTITY))
                  .isCancelled())
          .as("hunted at %s", x)
          .isNotEqualTo(wild);
    }
    var zombie = world.spawn(spot(SPIRE_X), Zombie.class);
    assertThat(
            call(new EntityTargetLivingEntityEvent(
                    zombie, bob, EntityTargetEvent.TargetReason.CLOSEST_PLAYER))
                .isCancelled())
        .isFalse();
  }
}
