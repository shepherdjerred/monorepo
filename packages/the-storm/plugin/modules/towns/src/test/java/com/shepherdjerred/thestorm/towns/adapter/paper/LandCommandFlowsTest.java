package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.economy.app.AccountId;
import org.bukkit.Location;
import org.junit.jupiter.api.Test;

/** Real command registration, rendered feedback and SQLite writes on a synthetic Paper server. */
final class LandCommandFlowsTest extends AegisServer {
  private void expect(String command, String text) throws InterruptedException {
    assertThat(server.dispatchCommand(alice, command)).isTrue();
    awaitLine(alice, text);
  }

  @Test
  void attachedRadiusAndDetachedOutpostHaveSeparateConfirmations() throws InterruptedException {
    alice.teleport(new Location(world, 165, Y, Z));
    expect("claim 1", "Claim 7 new chunks");
    expect("claim confirm", "Claimed 7 chunks for Aegis.");
    alice.teleport(new Location(world, 640, Y, 640));
    expect("town outpost", "needs 1500 treasury crystals");
    plugin.wallets.give(new AccountId.Player(alice.getUniqueId()), 2500);
    expect("town deposit 2500", "/town deposit confirm");
    expect("town deposit confirm", "into your town's treasury.");
    expect(
        "town outpost",
        "Outpost slot 1 in world costs 1500 crystals. The treasury would have 1000 left.");
    expect("claim confirm", "Outpost claimed in world. The town paid 1500 crystals.");
    expect("claim confirm", "That preview expired");
    expect("town balance", "treasury holds 1000 crystals.");
  }

  @Test
  void namedBuilderAndSuspensionApplyOnlyAfterReview() throws InterruptedException {
    expect("town builder add Bob 30m", "Let Bob place and break unlocked blocks");
    expect("claim check Bob", "Break no");
    expect("town access confirm", "Access saved for Bob");
    expect("claim check Bob", "Break yes");
    expect("town access", "Shared land builder");
    expect("town access block Bob reviewing damage", "Suspend Bob");
    expect("town access confirm", "Access saved for Bob");
    expect("claim check Bob", "Break no");
    expect("town access restore Bob checked", "Lift the suspension");
    expect("town access confirm", "Access saved for Bob");
    expect("claim check Bob", "Break yes");
    expect("town builder remove Bob", "Remove Bob");
    expect("town access confirm", "Access saved for Bob");
    expect("claim check Bob", "Break no");
    expect("claim trust Bob 30m", "Bob can help here for 30m");
    expect("claim trust Bob 24h", "Bob can help here for 24h");
    expect("claim check Bob", "Break yes");
    expect("claim all flag private-pickup true", "2 shared chunks");
    expect("town access confirm", "Updated 2 shared chunks.");
  }

  @Test
  void nationCreationReviewsBothTownsAndAccess() throws InterruptedException {
    expect("nation create River", "Reach Governor III");
    plugin.governor.put(alice.getUniqueId(), 3);
    expect("nation create River", "Residents of every member town");
    expect("nation confirm", "Saved changes to River");
    expect("nation", "River is led by Aegis.");
    expect("nation dissolve", "Dissolve River for every member?");
    expect("nation cancel", "Nation change cancelled.");
    expect("nation", "River is led by Aegis.");
  }
}
