package com.shepherdjerred.thestorm.skygear.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Kept;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.util.List;
import java.util.UUID;
import org.bukkit.Material;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Bridges in a mock world: built once, never lost, never copied. */
final class BuildsTest {

  private final BuildScene scene = new BuildScene();

  @AfterEach
  void tearDown() {
    scene.harness.close();
  }

  @Test
  void buildingUsesTheItemUpAndPutsEveryBlockDown() {
    scene.built();

    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
    assertThat(scene.carried()).isZero();
  }

  @Test
  void theOwnerRollsItUpAndGetsExactlyThatItemBack() {
    var gear = scene.built();

    var event = scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();

    assertThat(event.isCancelled()).isTrue();
    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
    assertThat(scene.harness.items.find(scene.owner.getInventory(), gear.serial().orElseThrow()))
        .isPresent();
  }

  @Test
  void breakingItTwiceBeforeTheDatabaseAnswersGivesOneItem() {
    scene.built();

    scene.breaks(scene.owner, scene.at(13));
    scene.breaks(scene.owner, scene.at(18));
    scene.harness.main.settle();
    scene.builds.deliver();
    scene.builds.deliver();

    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void usingTheItemTwiceBeforeTheDatabaseAnswersBuildsOnce() {
    var gear = scene.giveBridge();
    var elsewhere =
        scene.pieces.stream()
            .map(piece -> new Piece(piece.at().plus(0, 20, 0), BuildScene.SLAB))
            .toList();

    scene.builds.build(scene.owner, gear, scene.pieces);
    scene.builds.build(scene.owner, gear, elsewhere);
    scene.harness.main.settle();

    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
    assertThat(scene.harness.world.getBlockAt(15, 120, 0).getType()).isEqualTo(Material.AIR);
  }

  @Test
  void droppingTheItemWhileTheDatabaseAnswersBuildsNothing() {
    var gear = scene.giveBridge();
    scene.builds.build(scene.owner, gear, scene.pieces);
    scene.owner.getInventory().clear();
    scene.harness.main.settle();

    assertThat(scene.slabs()).isZero();
    assertThat(scene.harness.store.deployments).isEmpty();
  }

  @Test
  void aBlockPlacedInTheWayMeanwhileIsNeverReplaced() {
    var gear = scene.giveBridge();
    scene.builds.build(scene.owner, gear, scene.pieces);
    scene.at(15).setType(Material.DIAMOND_BLOCK);
    scene.harness.main.settle();

    assertThat(scene.at(15).getType()).isEqualTo(Material.DIAMOND_BLOCK);
    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void aFullDiskChangesNothing() {
    scene.harness.store.broken = true;
    scene.built();
    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);

    scene.harness.store.broken = false;
    scene.builds.build(
        scene.owner,
        scene.harness.items.read(scene.owner.getInventory().getItem(0)).orElseThrow(),
        scene.pieces);
    scene.harness.main.settle();
    scene.harness.store.broken = true;
    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();

    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
    assertThat(scene.carried()).isZero();
  }

  @Test
  void aFullInventoryKeepsTheItemWaitingAlsoAcrossARestart() {
    scene.built();
    Harness.fill(scene.owner);
    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();
    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isZero();

    scene.restart();
    scene.builds.deliver();
    assertThat(scene.carried()).isZero();
    scene.owner.getInventory().setItem(4, null);
    scene.builds.deliver();
    scene.builds.deliver();

    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void itSurvivesARestartAndCanStillBeRolledUp() {
    scene.built();
    scene.restart();
    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());

    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();

    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void aCopyOfAnItemThatStandsIsWorthless() {
    var gear = scene.built();
    // A crash brought back the inventory from before the bridge was built.
    scene.owner.getInventory().addItem(scene.harness.items.create(gear));

    scene.builds.build(
        scene.owner,
        gear,
        scene.pieces.stream()
            .map(piece -> new Piece(piece.at().plus(0, 20, 0), BuildScene.SLAB))
            .toList());
    scene.harness.main.settle();

    assertThat(scene.carried()).isZero();
    assertThat(scene.harness.world.getBlockAt(15, 120, 0).getType()).isEqualTo(Material.AIR);
  }

  @Test
  void aCrashBeforeTheBlocksWereSavedPutsThemBack() {
    scene.built();
    for (var piece : scene.pieces) {
      scene.at(piece.at().x()).setType(Material.AIR);
    }
    for (var x : List.of(0, 1)) {
      var data = scene.harness.world.getChunkAt(x, 0).getPersistentDataContainer();
      List.copyOf(data.getKeys()).forEach(data::remove);
    }

    scene.restart();

    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());
  }

  @Test
  void aChunkSavedBeforeTheRollUpIsCleanedWhenItLoads() {
    scene.built();
    var saved = scene.harness.store.deployments.values().iterator().next().deployment();
    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();
    // The chunk comes back from disk with the bridge still in it.
    scene.blocks.book().stand(saved);
    scene.blocks.place(scene.harness.world, saved);
    scene.blocks.book().forget(saved.id());
    assertThat(scene.slabs()).isEqualTo(scene.pieces.size());

    scene.restart();

    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
  }

  @Test
  void anItemHandedBackJustBeforeACrashIsHandedBackOnceMoreNotTwice() {
    scene.built();
    scene.breaks(scene.owner, scene.at(15));
    scene.harness.main.settle();
    assertThat(scene.carried()).isEqualTo(1);

    // The inventory was saved: nothing more to give.
    scene.restart();
    scene.builds.deliver();
    assertThat(scene.carried()).isEqualTo(1);

    // The inventory was not saved: the item comes again.
    scene.owner.getInventory().clear();
    scene.restart();
    scene.builds.deliver();
    assertThat(scene.carried()).isEqualTo(1);

    // Leaving saves it, and settles the matter.
    scene.builds.left(scene.owner);
    assertThat(scene.harness.store.deployments).isEmpty();
  }

  @Test
  void aResetWorldGivesTheItemBackInsteadOfBuildingInNewGround() {
    var gear = scene.giveBridge();
    scene.owner.getInventory().clear();
    var old =
        new Deployment(
            gear.serial().orElseThrow(),
            gear.kind(),
            scene.owner.getUniqueId(),
            new Deployment.Site("world", new UUID(1, 2), scene.pieces));
    scene.harness.store.deployments.put(old.id(), new Kept(old, true));

    scene.restart();
    scene.builds.deliver();

    assertThat(scene.slabs()).isZero();
    assertThat(scene.carried()).isEqualTo(1);
  }
}
