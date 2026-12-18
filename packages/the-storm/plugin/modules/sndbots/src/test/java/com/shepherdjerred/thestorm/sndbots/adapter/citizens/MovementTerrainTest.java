package com.shepherdjerred.thestorm.sndbots.adapter.citizens;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.Optional;
import org.bukkit.Material;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class MovementTerrainTest {
  private MovementWorldMock world;
  private MovementTerrain terrain;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    world = new MovementWorldMock();
    server.addWorld(world);
    world.loadChunk(0, 0);
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 0, z).setType(Material.STONE);
    }
    terrain =
        new MovementTerrain(
            world,
            Optional.of(new GridBounds(new BlockPos(0, 0, 0), 5, 8, 5)),
            world::collides,
            new MovementTerrain.Body(false, Optional.empty()));
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void ordinaryFloorSupportsFeetButTheEdgeAndADeletedFloorDoNot() {
    assertThat(terrain.supported(new Vec3(2.5, 1, 2.5), 1.1)).isTrue();
    assertThat(terrain.supported(new Vec3(0.1, 1, 2.5), 1.1)).isFalse();
    world.getBlockAt(2, 0, 2).setType(Material.AIR);
    assertThat(terrain.supported(new Vec3(2.5, 1, 2.5), 1.1)).isFalse();
  }

  @Test
  void aBodyPerchedOnAFencePostsCornerStandsAndCanWalkOff() {
    // floating-isles: a bot rested on an unconnected fence post by one corner of its footprint,
    // read as floorless, and refused every walk off it for three and a half minutes.
    world.getBlockAt(2, 1, 2).setType(Material.OAK_FENCE);
    for (var x = 0; x < 5; x++) world.getBlockAt(x, 1, 1).setType(Material.STONE_SLAB);
    var perched = new Vec3(2.9, 2.5, 2.8);
    assertThat(terrain.grounded(perched)).isTrue();
    assertThat(terrain.grounded(new Vec3(3.4, 2.5, 3.4))).as("clear of the post").isFalse();
    var off =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            perched, new Vec3(2.5, 1.5, 1.5), Hop.WALK);
    var walk =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, off);
    assertThat(walk.reason())
        .as(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.explain(terrain, off))
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void movementReReadsNewFireAndDamagingFloorBlocks() {
    var feet = new Vec3(2.5, 1, 2.5);
    assertThat(terrain.hazardous(feet)).isFalse();
    world.getBlockAt(2, 1, 2).setType(Material.FIRE);
    assertThat(terrain.hazardous(feet)).isTrue();
    world.getBlockAt(2, 1, 2).setType(Material.AIR);
    world.getBlockAt(2, 0, 2).setType(Material.MAGMA_BLOCK);
    assertThat(terrain.hazardous(feet)).isTrue();
    assertThat(terrain.supported(feet, 1.1)).isFalse();
  }

  @Test
  void lavaIsNeverTreatedAsSwimmingWaterAndMapBoundsIncludeTheWholeBody() {
    var feet = new Vec3(2.5, 1, 2.5);
    world.getBlockAt(2, 1, 2).setType(Material.LAVA);
    assertThat(terrain.inWater(feet)).isFalse();
    world.getBlockAt(2, 1, 2).setType(Material.WATER);
    world.getBlockAt(2, 2, 2).setType(Material.WATER);
    assertThat(terrain.inWater(feet)).isTrue();
    assertThat(terrain.waterSurface(feet)).isEqualTo(3);
    assertThat(terrain.inside(feet)).isTrue();
    assertThat(terrain.inside(new Vec3(4.9, 1, 2.5))).isFalse();
  }

  @Test
  void bankExitRequiresANearbyDrySafeLandingRatherThanTreatingOpenWaterAsABank() {
    for (var x = 0; x < 3; x++) {
      for (var y = 1; y <= 3; y++) world.getBlockAt(x, y, 2).setType(Material.WATER);
    }
    var feet = new Vec3(2.4, 3.6, 2.5);
    var goal = new Vec3(4.5, 4, 2.5);
    assertThat(terrain.bankExit(feet, goal)).isEmpty();
    for (var y = 1; y <= 3; y++) world.getBlockAt(3, y, 2).setType(Material.STONE);
    assertThat(terrain.bankExit(feet, goal))
        .hasValueSatisfying(bank -> {
          assertThat(bank.y()).isEqualTo(4);
          assertThat(bank.x()).isGreaterThanOrEqualTo(3.25);
          assertThat(terrain.clear(bank)).isTrue();
        });
    world.getBlockAt(3, 3, 2).setType(Material.MAGMA_BLOCK);
    assertThat(terrain.bankExit(feet, goal)).isEmpty();
  }

  @Test
  void nativeClimbabilityComesFromTheActualLadderCells() {
    var feet = new Vec3(2.5, 1, 2.5);
    assertThat(terrain.climbable(feet)).isFalse();
    world.getBlockAt(2, 1, 2).setType(Material.LADDER);
    assertThat(terrain.climbable(feet)).isTrue();
  }

  @Test
  void aBodyTouchingACeilingIsNotCollidingWithIt() {
    // the-harshest-harvest: a pond under a cobblestone roof. Buoyancy pressed a swimmer's head to
    // the roof at feet 9.2; counting that touch as a collision froze it in place for minutes.
    world.getBlockAt(2, 1, 2).setType(Material.WATER);
    world.getBlockAt(2, 3, 2).setType(Material.STONE);
    assertThat(terrain.clear(new Vec3(2.5, 1.2, 2.5))).isTrue();
    assertThat(terrain.clear(new Vec3(2.5, 1.25, 2.5))).as("a head inside the roof").isFalse();
  }

  @Test
  void aBodyPerchedOnABlockEdgeIsGroundedAndCanStepBackOntoIt() {
    // hemispheres: bodies resting part of their footprint on a stair or ledge edge, with air under
    // their centre, read as floorless and refused every step, even back onto the block.
    world.getBlockAt(1, 1, 2).setType(Material.STONE);
    var perched = new Vec3(2.2, 2, 2.5);
    var edge =
        new MovementTerrain(
            world,
            Optional.of(new GridBounds(new BlockPos(0, 0, 0), 5, 8, 5)),
            world::collides,
            new MovementTerrain.Body(false, Optional.empty()));
    assertThat(edge.grounded(perched)).isTrue();
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    edge,
                    new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
                        perched,
                        new Vec3(1.5, 2, 2.5),
                        com.shepherdjerred.thestorm.sndbots.domain.world.Hop.WALK))
                .reason())
        .isNotEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
    assertThat(edge.grounded(new Vec3(2.5, 2, 2.5))).as("clear of the edge").isFalse();
  }

  @Test
  void aBodyBesideAStairsLowStepStandsOnTheStepNotOnTheStairsWholeBox() {
    // cloned-balance: slab and stair floors read as floorless one step ahead, because support was
    // taken from a stair's union box, a full block high over its low step too.
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 1, z).setType(Material.STONE_SLAB);
    }
    world.getBlockAt(3, 1, 2).setType(Material.STONE_STAIRS);
    var feet = new Vec3(1.5, 1.5, 2.85);
    assertThat(terrain.supported(new Vec3(3.5, 1.5, 2.85), 1.1)).isTrue();
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain,
                    new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
                        feet,
                        new Vec3(4.4, 1.5, 2.85),
                        com.shepherdjerred.thestorm.sndbots.domain.world.Hop.WALK))
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void blocksTouchingOnlyAtACornerHoldABodyCrossingBetweenThem() {
    // hemispheres: a diagonal wall of corner-touching blocks walked along its top. Crossing the
    // shared corner, two footprint corners rest on the blocks and two over air.
    world.getBlockAt(1, 1, 2).setType(Material.STONE);
    world.getBlockAt(2, 1, 1).setType(Material.STONE);
    assertThat(terrain.supported(new Vec3(2.0, 2, 2.0), 0.1)).isTrue();
    assertThat(terrain.supported(new Vec3(2.0, 2, 1.0), 0.1))
        .as("only one corner on a block")
        .isFalse();
  }

  @Test
  void aBodyAtTheEdgeOfANarrowWalkwayCanStepBackToItsMiddle() {
    // hemispheres: a one-block slab walkway on a wall; a body near its north edge has two
    // footprint corners over air, and refused every step, even back toward the walkway's middle.
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 0, z).setType(Material.AIR);
      world.getBlockAt(x, 0, 2).setType(Material.STONE);
    }
    var edge = new Vec3(3.5, 1, 2.05);
    assertThat(terrain.supported(edge, 0.1)).as("hanging over the edge").isFalse();
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain,
                    new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
                        edge,
                        new Vec3(1.5, 1, 2.5),
                        com.shepherdjerred.thestorm.sndbots.domain.world.Hop.WALK))
                .reason())
        .isNotEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
  }

  @Test
  void aBodyOffCentreUnderAnOverhangTakesOffFromItsCellsCentre() {
    // hemispheres: a body 0.3 off its node's centre raised its head into a stair overhanging the
    // next column for every jump onto the step ahead, and stood refused for over five minutes.
    world.getBlockAt(3, 1, 2).setType(Material.STONE);
    world.getBlockAt(1, 3, 2).setType(Material.STONE);
    var from = new Vec3(2.21, 1, 2.5);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            from, new Vec3(3.5, 2, 2.5), com.shepherdjerred.thestorm.sndbots.domain.world.Hop.JUMP);
    var result =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(result.reason())
        .isEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.REDIRECTED);
    assertThat(result.destination()).contains(new Vec3(2.5, 1, 2.5));
  }

  @Test
  void aWalkRoundTheCornerOfANarrowPathIsClearWhenItsLookAheadPointHangsOverTheCorner() {
    // hemispheres: on one-block walkways the steering probe's look-ahead point, short of the
    // target, fell where only part of the footprint was on a block; it was asked for full support
    // and every walk along the path was refused although its end stood fully on the path.
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 0, z).setType(Material.AIR);
      world.getBlockAt(x, 0, 2).setType(Material.STONE);
    }
    world.getBlockAt(1, 0, 3).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(3.5, 1, 2.5),
            new Vec3(1.5, 1, 3.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.WALK);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void aStepRestingOnlyOnABlockEdgeHasALandingContact() {
    // rwf lobby: the gate accepts a step whose footprint rests on a block only at its outermost
    // edge, where grounding measures; the landing forecast measured nearer corners, found none and
    // threw, aborting the whole lobby tick for every bot after it.
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 0, z).setType(Material.AIR);
    }
    world.getBlockAt(1, 0, 2).setType(Material.STONE);
    var edge = new Vec3(2.27, 1, 2.5);
    assertThat(terrain.grounded(edge)).isTrue();
    assertThat(terrain.contact(edge).y()).isEqualTo(1);
  }

  @Test
  void aLandingForecastFollowsAFallBelowAStepAndIntoTheVoid() {
    // Bodies stepping off a leaf block or a ledge were forecast at a point in mid-air; the
    // forecast found no floor within a step and threw, hundreds of times a match, aborting the bot
    // tick for every bot after the one moving.
    for (var x = 0; x < 5; x++) {
      for (var z = 0; z < 5; z++) world.getBlockAt(x, 0, z).setType(Material.AIR);
    }
    world.getBlockAt(2, 0, 2).setType(Material.STONE);
    assertThat(terrain.contact(new Vec3(2.5, 4, 2.5)).y())
        .as("lands three blocks down")
        .isEqualTo(1);
    assertThat(terrain.contact(new Vec3(3.6, 4, 3.6)).y())
        .as("nothing below: a fall into the void")
        .isLessThan(world.getMinHeight());
  }

  @Test
  void aDropOverAStairsTallHalfStepsUpOnTheWay() {
    // cloned-balance: a body on a stair's low half dropping past its tall half into the water
    // beyond had its flight sampled flat at its feet, clipped the tall half and was refused
    // although vanilla steps up the half block on its way.
    world.getBlockAt(3, 1, 2).setType(Material.STONE_SLAB);
    world.getBlockAt(2, 1, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(3.5, 1.5, 2.5),
            new Vec3(1.5, 1, 2.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.DROP);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void aDropOutOfAWellSinksDownTheColumnBeforeCrossingIntoItsSideTunnel() {
    // the-harshest-harvest: a water well opens into a tunnel at its foot. A drop from high in the
    // column flew across at the surface into the wall above the tunnel and was refused.
    for (var y = 1; y <= 5; y++) {
      world.getBlockAt(2, y, 2).setType(Material.WATER);
      world.getBlockAt(1, y, 2).setType(Material.STONE);
      world.getBlockAt(3, y, 2).setType(Material.STONE);
      world.getBlockAt(2, y, 1).setType(Material.STONE);
      if (y >= 3) world.getBlockAt(2, y, 3).setType(Material.STONE);
    }
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(2.5, 4.5, 2.5),
            new Vec3(2.5, 1, 3.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.DROP);
    var result =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(result.reason())
        .isEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.REDIRECTED);
    assertThat(result.destination()).contains(new Vec3(2.5, 1, 2.5));
  }

  @Test
  void aDropDownAStairwellUnderALowCeilingFollowsTheStepsDown() {
    // hemispheres: bots going down a tower's stairs were refused every drop, because the flight
    // was held at the take-off height into the low ceiling over the stairwell.
    world.getBlockAt(1, 1, 2).setType(Material.STONE);
    world.getBlockAt(3, 3, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 2, 2.5),
            new Vec3(3.5, 1, 2.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.DROP);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void aDropUnderAWallItCannotPassIsStillRefused() {
    world.getBlockAt(1, 1, 2).setType(Material.STONE);
    world.getBlockAt(3, 1, 2).setType(Material.STONE);
    world.getBlockAt(3, 2, 2).setType(Material.STONE);
    world.getBlockAt(3, 3, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 2, 2.5),
            new Vec3(4.5, 1, 2.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.DROP);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
  }

  @Test
  void aDiagonalDropThroughAColumnTurnsAroundItsCorner() {
    // hemispheres: drops baked across a stair turn cut through the tower's central column at every
    // height; a body rounds the corner along one axis and then the other.
    world.getBlockAt(1, 1, 1).setType(Material.STONE);
    for (var y = 1; y <= 4; y++) world.getBlockAt(2, y, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 2, 1.5),
            new Vec3(3.5, 1, 3.5),
            com.shepherdjerred.thestorm.sndbots.domain.world.Hop.DROP);
    var result =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(result.reason())
        .isEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.REDIRECTED);
    assertThat(result.destination()).contains(new Vec3(1.5, 2, 3.5));
  }

  @Test
  void aBodyOnABottomSlabMayNotJumpForAFullBlockAboveItWithoutJumpBoost() {
    // fjords: a bot on a bottom slab hopped for minutes at a ledge a block and a half above its
    // feet, peaking at 1.25 every time.
    world.getBlockAt(1, 1, 2).setType(Material.STONE_SLAB);
    world.getBlockAt(2, 1, 2).setType(Material.STONE);
    world.getBlockAt(2, 2, 2).setType(Material.STONE);
    var from = new Vec3(1.5, 1.5, 2.5);
    var ledge = new Vec3(2.5, 3, 2.5);
    var unboosted =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            from, ledge, Hop.JUMP);
    var boosted =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            from,
            ledge,
            Hop.JUMP,
            Optional.empty(),
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.jumpRise(0));
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, unboosted)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.explain(
                terrain, unboosted))
        .isEqualTo("flight rises too far");
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, boosted)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }

  @Test
  void aBodyOnAStairsLowerHalfJumpingSidewaysTakesOffFromItsTallHalf() {
    // fjords: bodies on a stair's lower half were refused a jump to its side for a ledge a block
    // and a half above their feet; from the stair's tall half at its centre the ledge is a block.
    world.getBlockAt(1, 1, 2).setType(Material.STONE_STAIRS);
    world.getBlockAt(2, 1, 2).setType(Material.STONE);
    world.getBlockAt(2, 2, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 1.5, 2.85), new Vec3(2.5, 3, 2.5), Hop.JUMP);
    var result =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(result.reason())
        .isEqualTo(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.REDIRECTED);
    assertThat(result.destination()).contains(new Vec3(1.5, 2, 2.5));
  }

  @Test
  void aWalkUpAStairClimbsItsLowerHalfAndThenItsTallHalf() {
    // hemispheres: the tower stairs are walks now. The look-ahead reaches the stair's tall half,
    // a block above the floor, which no single step clears; the body is on the lower half by then.
    world.getBlockAt(1, 1, 2).setType(Material.STONE_STAIRS);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 1, 3.5), new Vec3(1.5, 2, 2.5), Hop.WALK);
    var result =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(result.reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
    assertThat(result.destination()).contains(new Vec3(1.5, 2, 2.5));
  }

  @Test
  void aWalkIntoAStairsTallBackIsStillRefused() {
    world.getBlockAt(1, 1, 2).setType(Material.STONE_STAIRS);
    world.getBlockAt(0, 1, 2).setType(Material.STONE);
    world.getBlockAt(2, 1, 2).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 1, 1.5), new Vec3(1.5, 2, 2.5), Hop.WALK);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .destination())
        .isNotEqualTo(Optional.of(new Vec3(1.5, 2, 2.5)));
  }

  /**
   * perfect-balance's lava-channel railing, running north to south at {@code x}: iron bars under
   * bottom slabs, and a lamp post at {@code lampZ} (a block under the lamp, a slab on top). Stairs
   * rising east line the channel side at {@code x + 1} when {@code stairs}, and lava runs beyond
   * them. Floor everywhere a block down.
   */
  private void railing(int x, int lampZ, boolean stairs) {
    for (var cx = 0; cx < 8; cx++) {
      for (var z = 0; z < 8; z++) world.getBlockAt(cx, 0, z).setType(Material.STONE);
    }
    for (var z = 0; z < 8; z++) {
      if (z == lampZ) {
        world.getBlockAt(x, 1, z).setType(Material.STONE);
        world.getBlockAt(x, 2, z).setType(Material.REDSTONE_LAMP);
        world.getBlockAt(x, 3, z).setType(Material.STONE_SLAB);
      } else {
        world.getBlockAt(x, 1, z).setType(Material.IRON_BARS);
        world.getBlockAt(x, 2, z).setType(Material.STONE_SLAB);
      }
      if (stairs) {
        world.getBlockAt(x + 1, 1, z).setType(Material.SANDSTONE_STAIRS);
        world.getBlockAt(x + 2, 1, z).setType(Material.LAVA);
      }
    }
  }

  private MovementTerrain lodged(Optional<Vec3> body) {
    return new MovementTerrain(
        world,
        Optional.of(new GridBounds(new BlockPos(0, 0, 0), 8, 8, 8)),
        world::collides,
        new MovementTerrain.Body(true, body));
  }

  /**
   * The live reports: a walk from where the body stands is refused at its first sample, the body
   * itself, as the gate judged it before it knew where the body was; knowing that, the body walks
   * out.
   */
  private void walksOut(Vec3 body, Vec3 target) {
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            body, target, Hop.WALK);
    var unaware = lodged(Optional.empty());
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    unaware, request)
                .reason())
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.explain(
                unaware, request))
        .startsWith("walk sample 0/5")
        .endsWith("collides");
    var terrain = lodged(Optional.of(body));
    var walk =
        com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(terrain, request);
    assertThat(walk.reason().refused())
        .as(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.explain(
                terrain, request))
        .isFalse();
    assertThat(walk.destination())
        .hasValueSatisfying(to -> assertThat(to.x()).isGreaterThan(body.x()));
  }

  @Test
  void aBodyInsideALampPostWalksOutOfIt() {
    // perfect-balance, 2026-12-16: a body stood inside a railing's lamp post (feet in the lamp,
    // head in the slab on top) for 16 s; every walk sample 0/5 collided, at the body's own spot.
    railing(2, 2, true);
    walksOut(new Vec3(2.6126423020987, 2.0, 2.649258882646), new Vec3(3.5, 2.0, 3.5));
  }

  @Test
  void aBodyOnAStairBesideALampPostWalksOutOfIt() {
    // perfect-balance: a body on a channel stair's low half, its west side 0.15 into a lamp post,
    // stood 640 ticks (32 s) with every walk refused at its own spot.
    railing(2, 2, true);
    walksOut(new Vec3(3.1461287627326, 1.5, 2.415084299015), new Vec3(3.5, 2.0, 1.5));
  }

  @Test
  void aBodyUnderARailingsSlabWalksOutFromUnderIt() {
    // perfect-balance: a body flush against a railing's bars, its head inside the slab capping
    // them, beside the lamp post.
    railing(2, 2, false);
    walksOut(new Vec3(2.8625000119, 1.0, 3.3000000119), new Vec3(3.5, 1.0, 2.5));
  }

  @Test
  void aLodgedBodyStillMayNotWalkIntoANewBlockOrDeeperIntoItsOwn() {
    railing(2, 2, false);
    var body = new Vec3(2.8625000119, 1.0, 3.3000000119);
    var terrain = lodged(Optional.of(body));
    assertThat(terrain.clear(body)).as("its own spot").isTrue();
    assertThat(terrain.clear(body.plus(0.3, 0, 0))).as("out from under the slab").isTrue();
    assertThat(terrain.clear(body.plus(-0.1, 0, 0))).as("into the bars").isFalse();
    assertThat(terrain.clear(body.plus(0, 0, -0.1))).as("into the lamp post").isFalse();
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain,
                    new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
                        body, new Vec3(0.5, 1, 3.5), Hop.WALK))
                .reason())
        .as("through the railing")
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
  }

  @Test
  void aLodgedBodyMayNotWalkDeeperIntoTheBlockItIsIn() {
    railing(2, 2, true);
    var body = new Vec3(3.1461287627326, 1.5, 2.415084299015);
    var terrain = lodged(Optional.of(body));
    // Short of the stair's tall half, which it walks up rather than into.
    assertThat(terrain.clear(body.plus(0.05, 0, 0))).as("out of the lamp post").isTrue();
    assertThat(terrain.clear(body.plus(-0.1, 0, 0))).as("deeper into the lamp post").isFalse();
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain,
                    new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
                        body, new Vec3(0.5, 1, 2.5), Hop.WALK))
                .reason())
        .as("through the lamp post")
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.BLOCKED);
  }

  @Test
  void aBodyClearOfTheRailingStillCannotWalkUnderItsSlab() {
    railing(2, 2, false);
    var body = new Vec3(3.5, 1, 3.5);
    var terrain = lodged(Optional.of(body));
    assertThat(terrain.clear(body)).isTrue();
    assertThat(terrain.clear(new Vec3(2.9, 1, 3.5))).as("the head in the slab").isFalse();
  }

  @Test
  void aBodyOnAStairsLowerHalfStepsUpItsTallHalfBeforeItJumps() {
    // The stair's tall half is its north half: a body on the lower half is a block and a half
    // below the next ledge, but walks up the half step first and jumps only a block.
    world.getBlockAt(1, 1, 2).setType(Material.STONE_STAIRS);
    world.getBlockAt(1, 1, 1).setType(Material.STONE);
    world.getBlockAt(1, 2, 1).setType(Material.STONE);
    var request =
        new com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Request(
            new Vec3(1.5, 1.5, 2.85), new Vec3(1.5, 3, 1.5), Hop.JUMP);
    assertThat(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.choose(
                    terrain, request)
                .reason())
        .as(
            com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.explain(
                terrain, request))
        .isEqualTo(com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety.Reason.CLEAR);
  }
}
