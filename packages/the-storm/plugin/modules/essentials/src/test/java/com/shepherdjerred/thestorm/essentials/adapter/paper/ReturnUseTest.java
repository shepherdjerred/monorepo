package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import org.bukkit.block.BlockFace;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** A Return to Death Point only takes its owner back; anyone else who picks it up is refused. */
final class ReturnUseTest {
  @TempDir Path directory;
  @Nullable PaperHarness harness;

  @AfterEach
  void stop() {
    if (harness != null) {
      harness.close();
    }
  }

  @Test
  void anotherPlayersReturnIsRefusedAndStaysCancelled() {
    var started = PaperHarness.start(directory, new FakeWallets());
    harness = started;
    var owner = started.server.addPlayer("Alice");
    var finder = started.server.addPlayer("Bob");
    var token = ReturnToken.item(owner, owner.getLocation(), 4);
    finder.getInventory().setItemInMainHand(token);
    PaperHarness.messages(finder);
    var use =
        new PlayerInteractEvent(
            finder, Action.RIGHT_CLICK_AIR, token, null, BlockFace.SELF, EquipmentSlot.HAND);

    started.server.getPluginManager().callEvent(use);

    assertThat(use.useItemInHand()).isEqualTo(org.bukkit.event.Event.Result.DENY);
    assertThat(PaperHarness.messages(finder))
        .anyMatch(
            message -> message.contains("This Return to Death Point belongs to someone else."));
    assertThat(ReturnToken.ownedBy(finder.getInventory().getItemInMainHand(), owner.getUniqueId()))
        .isTrue();
  }
}
