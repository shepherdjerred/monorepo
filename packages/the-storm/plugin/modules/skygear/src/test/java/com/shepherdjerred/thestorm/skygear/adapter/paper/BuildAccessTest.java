package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.HeldBlockGuard;
import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Who may build and take down bridges and vents, and what cannot move them. */
final class BuildAccessTest {

  private final BuildScene scene = new BuildScene();

  @AfterEach
  void tearDown() {
    scene.harness.close();
  }

  @Test
  void aStrangerCannotTakeItDown() {
    scene.built();
    var stranger = scene.harness.player("Stranger");

    var event = scene.breaks(stranger, scene.at(15));
    scene.harness.main.settle();

    assertThat(event.isCancelled()).isTrue();
    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
  }

  @Test
  void aResidentMayTakeItOffTheirLandAndTheOwnerGetsIt() {
    var resident = scene.harness.player("Resident");
    var onClaim = List.of(new Piece(new Cell(5, 100, 1010), BuildScene.SLAB));
    scene.builds.build(scene.owner, scene.giveBridge(), onClaim);
    scene.harness.main.settle();
    var block = scene.harness.world.getBlockAt(5, 100, 1010);

    scene.breaks(scene.harness.player("Stranger"), block);
    scene.harness.main.settle();
    assertThat(block.getType()).isEqualTo(Material.SPRUCE_SLAB);

    scene.harness.land.residents.add(resident.getUniqueId());
    scene.breaks(resident, block);
    scene.harness.main.settle();

    assertThat(block.getType()).isEqualTo(Material.AIR);
    assertThat(scene.carried()).isEqualTo(1);
    assertThat(scene.harness.count(resident.getInventory(), GearKind.ROPE_BRIDGE_SHORT)).isZero();
  }

  @Test
  void nobodyStandingOnABridgeIsDropped() {
    scene.built();
    var walker = scene.harness.player("Walker");
    walker.teleport(new Location(scene.harness.world, 15.5, 101, 0.5));

    scene.breaks(scene.owner, scene.at(13));
    scene.harness.main.settle();
    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());

    walker.teleport(new Location(scene.harness.world, 30.5, 101, 0.5));
    scene.breaks(scene.owner, scene.at(13));
    scene.harness.main.settle();
    assertThat(scene.slabs()).isZero();
  }

  @Test
  void steppingOnWhileTheDatabaseAnswersStopsTheRollUp() {
    var bridge = scene.built().serial().orElseThrow();
    var walker = scene.harness.player("Walker");
    walker.teleport(new Location(scene.harness.world, 30.5, 101, 0.5));

    scene.breaks(scene.owner, scene.at(13));
    walker.teleport(new Location(scene.harness.world, 15.5, 101, 0.5));
    scene.harness.main.settle();
    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
    assertThat(scene.carried()).isZero();
    assertThat(scene.harness.store.deployments)
        .hasEntrySatisfying(bridge, kept -> assertThat(kept.standing()).isTrue());

    walker.teleport(new Location(scene.harness.world, 30.5, 101, 0.5));
    scene.breaks(scene.owner, scene.at(13));
    scene.harness.main.settle();
    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void pistonsCannotMoveIt() {
    scene.built();
    var guard = new HeldBlockGuard(block -> scene.builds.holding(block).isPresent());
    var push = new BlockPistonExtendEvent(scene.at(11), List.of(scene.at(12)), BlockFace.EAST);

    guard.onPistonPush(push);

    assertThat(push.isCancelled()).isTrue();
  }

  @Test
  void aBridgeIsNotHandedOverInAnArena() {
    scene.built();
    scene.harness.inArena.add(scene.owner.getUniqueId());
    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();
    assertThat(scene.carried()).isZero();

    scene.harness.inArena.clear();
    scene.builds.deliver();
    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void anAccountResetRemovesWhatItBuilt() {
    scene.built();

    var reset = scene.builds.reset(scene.owner.getUniqueId());
    scene.harness.main.settle();

    assertThat(reset).isCompleted();
    assertThat(scene.slabs()).isZero();
  }

  @Test
  void aVentGoesOnlyWhereItsOwnerMayBuild() {
    var gear = scene.harness.items.create(GearKind.UPDRAFT_VENT, 1);
    scene.owner.getInventory().addItem(gear);
    var onClaim = scene.harness.world.getBlockAt(5, 100, 1010);

    scene.use.vent(scene.owner, scene.harness.items.read(gear).orElseThrow(), Optional.of(onClaim));
    scene.harness.main.settle();
    assertThat(onClaim.getType()).isEqualTo(Material.AIR);

    scene.use.vent(
        scene.owner, scene.harness.items.read(gear).orElseThrow(), Optional.of(scene.at(15)));
    scene.harness.main.settle();
    assertThat(scene.at(15).getType()).isEqualTo(Material.WAXED_OXIDIZED_COPPER_GRATE);
  }
}
