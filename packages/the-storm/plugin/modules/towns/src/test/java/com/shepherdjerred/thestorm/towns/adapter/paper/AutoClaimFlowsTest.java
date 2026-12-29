package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.concurrent.TimeUnit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Building next to Aegis claims the chunk on MockBukkit. Chunk (9, 10), blocks x 144..159, shares
 * an edge with Aegis's chunk (10, 10); the shipped config asks for 8 solid blocks.
 */
final class AutoClaimFlowsTest extends AegisServer {

  private static final int BUILD_X = 150;
  private static final String CLAIMED = "Claimed this chunk for Aegis as you built.";

  private void run(PlayerMock player, String command) {
    assertThat(server.dispatchCommand(player, command)).isTrue();
  }

  /** {@code player} places {@code count} stone blocks in a column in chunk (9, 10). */
  private void build(PlayerMock player, int count) {
    build(player, BUILD_X, Z, count);
  }

  private void build(PlayerMock player, int x, int z, int count) {
    for (var i = 0; i < count; i++) {
      var placed = block(x, Y + i, z);
      placed.setType(Material.STONE);
      call(
          new BlockPlaceEvent(
              placed,
              placed.getState(),
              block(x, Y + i - 1, z),
              new ItemStack(Material.STONE),
              player,
              true,
              EquipmentSlot.HAND));
    }
  }

  private java.util.List<String> describeBuildChunk(PlayerMock player) throws InterruptedException {
    return describeBuildChunk(player, BUILD_X, Z);
  }

  private java.util.List<String> describeBuildChunk(PlayerMock player, int x, int z)
      throws InterruptedException {
    player.teleport(new Location(world, x, Y, z));
    run(player, "claim info");
    return awaitLine(player, "This ");
  }

  @Test
  void buildingNextToTheTownClaimsTheChunk() throws InterruptedException {
    build(alice, 8);

    awaitLine(alice, CLAIMED);
    assertThat(describeBuildChunk(alice))
        .anyMatch(line ->
            line.contains("This chunk belongs to Aegis.") && line.contains("Auto-claim is on."));
  }

  @Test
  void fewerBlocksClaimNothing() throws InterruptedException {
    build(alice, 7);

    assertThat(describeBuildChunk(alice))
        .noneMatch(line -> line.contains(CLAIMED))
        .anyMatch(line -> line.contains("This is wilderness"));
  }

  @Test
  void turningItOffStopsIt() throws InterruptedException {
    run(alice, "claim auto off");
    awaitLine(alice, "Auto-claim is now off for Aegis.");
    run(alice, "claim auto");
    awaitLine(alice, "Auto-claim is off for Aegis.");

    build(alice, 8);

    assertThat(describeBuildChunk(alice))
        .noneMatch(line -> line.contains(CLAIMED))
        .anyMatch(line -> line.contains("This is wilderness"));
    run(alice, "town info");
    awaitLine(alice, "Auto-claim is off.");
  }

  @Test
  void aPlannedTownMemberBuildsSilentlyAndCanClaimAfterPromotion() throws InterruptedException {
    run(alice, "town preset planned");
    awaitLine(alice, "Use /town rule confirm");
    run(alice, "town rule confirm");
    awaitLine(alice, "Saved the changes for Aegis.");
    run(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    run(bob, "town accept Aegis");
    awaitLine(bob, "You joined Aegis.");

    run(bob, "claim auto off");
    awaitLine(bob, "Only a town's mayor or Stewards manage its land; you are a member.");

    build(bob, 8);

    assertThat(describeBuildChunk(bob))
        .noneMatch(line -> line.contains("not claimed automatically"))
        .anyMatch(line -> line.contains("This is wilderness"));

    run(alice, "town promote Bob");
    awaitLine(alice, "/town promote confirm");
    run(alice, "town promote confirm");
    awaitLine(alice, "Bob is now a Steward.");
    build(bob, BUILD_X + 1, Z, 1);

    awaitLine(bob, CLAIMED);
    assertThat(describeBuildChunk(bob)).anyMatch(line -> line.contains("belongs to Aegis."));
  }

  @Test
  void completingAClaimKeepsPlacementsInTheNextChunk() throws InterruptedException {
    // A second wilderness chunk north of Aegis, also adjacent to its own land.
    var northX = 165;
    var northZ = 150;
    build(alice, 8);
    build(alice, northX, northZ, 7);
    awaitLine(alice, CLAIMED);

    build(alice, northX + 1, northZ, 1);

    awaitLine(alice, CLAIMED);
    assertThat(describeBuildChunk(alice, northX, northZ))
        .anyMatch(line -> line.contains("belongs to Aegis."));
  }

  @Test
  void aBusyTownKeepsEnoughPlacementsToRetryOnTheNextBlock() throws InterruptedException {
    // The setting update occupies the town until its save callback runs on a later tick.
    run(alice, "claim auto on");
    build(alice, 8);
    assertThat(awaitLine(alice, "Auto-claim is now on for Aegis."))
        .noneMatch(line -> line.contains(CLAIMED));

    build(alice, BUILD_X + 1, Z, 1);

    awaitLine(alice, CLAIMED);
    assertThat(describeBuildChunk(alice)).anyMatch(line -> line.contains("belongs to Aegis."));
  }

  @Test
  void aFailedWriteReportsTheRollbackAndLetsTheNextPlacementRetry() throws Exception {
    plugin
        .database()
        .write(dsl ->
            dsl.execute(
                """
                CREATE TRIGGER reject_auto_claim BEFORE INSERT ON towns_claim
                BEGIN SELECT RAISE(ABORT, 'auto-claim write unavailable'); END
                """))
        .get(5, TimeUnit.SECONDS);
    build(alice, 8);

    assertThat(awaitLine(alice, "That could not be saved, so it was undone. Try again."))
        .noneMatch(line -> line.contains(CLAIMED));
    assertThat(describeBuildChunk(alice)).anyMatch(line -> line.contains("This is wilderness"));

    plugin
        .database()
        .write(dsl -> dsl.execute("DROP TRIGGER reject_auto_claim"))
        .get(5, TimeUnit.SECONDS);
    build(alice, BUILD_X + 1, Z, 1);

    awaitLine(alice, CLAIMED);
    assertThat(describeBuildChunk(alice)).anyMatch(line -> line.contains("belongs to Aegis."));
  }
}
