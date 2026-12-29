package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import java.util.ArrayDeque;
import org.bukkit.Location;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class LandPanelsTest extends AegisServer {
  private final ArrayDeque<Screen> shown = new ArrayDeque<>();

  @BeforeEach
  void screens() {
    plugin.services.provide(StormScreens.class, (viewer, page) -> shown.add(page));
  }

  private void choose(String id) {
    var page = shown.removeFirst();
    var button = page.actions().stream().filter(a -> a.id().equals(id)).findFirst().orElseThrow();
    button.onSelect().accept(alice);
  }

  private void helper(String option) {
    server.dispatchCommand(alice, "claim menu");
    choose("helpers");
    choose(bob.getUniqueId().toString());
    choose(option);
  }

  @Test
  void homeHelperReviewCanCancelGrantAndRevokeThisChunkOnly() throws InterruptedException {
    server.dispatchCommand(alice, "claim personal");
    awaitLine(alice, "Chunk 11, 10 is yours.");
    helper("30m");
    assertThat(plain(shown.getFirst().body())).contains("Bob", "30m", "Chunk 11, 10");
    choose("cancel");
    choose("back");
    shown.removeFirst();
    assertThat(breakAllowed(bob, block(180, Y, Z))).isFalse();
    helper("2h");
    choose("confirm");
    awaitLine(alice, "Bob can help here for 2h");
    assertThat(breakAllowed(bob, block(180, Y, Z))).isTrue();
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isFalse();
    helper("remove");
    choose("confirm");
    awaitLine(alice, "Bob is no longer trusted on this chunk.");
    assertThat(breakAllowed(bob, block(180, Y, Z))).isFalse();
  }

  @Test
  void homeReviewCannotOverwriteANewerExtension() throws InterruptedException {
    server.dispatchCommand(alice, "claim personal");
    awaitLine(alice, "Chunk 11, 10 is yours.");
    server.dispatchCommand(alice, "claim trust Bob 30m");
    awaitLine(alice, "Bob can help here for 30m");
    helper("remove");
    server.dispatchCommand(alice, "claim trust Bob 2h");
    awaitLine(alice, "Bob can help here for 2h");
    choose("confirm");
    awaitLine(alice, "Access or land changed");
    assertThat(breakAllowed(bob, block(180, Y, Z))).isTrue();
    server.dispatchCommand(alice, "claim check Bob");
    awaitLine(alice, "Break yes (invitation here)");
  }

  @Test
  void limitedPlacementAndRecoveryExplainTheSource() throws InterruptedException {
    server.dispatchCommand(alice, "town guest Bob 30m");
    awaitLine(alice, "Bob can build in Aegis");
    server.dispatchCommand(alice, "claim check Bob");
    assertThat(awaitLine(alice, "Place only their own blocks in empty space (visitor pass)"))
        .anyMatch(line -> line.contains("Break only their own blocks (visitor pass)"));
  }

  @Test
  void presetReviewCanCancelAndExplicitlyApply() throws InterruptedException {
    server.dispatchCommand(alice, "town menu");
    choose("rules");
    choose("PLANNED");
    assertThat(plain(shown.getFirst().body())).contains("home");
    choose("cancel");
    server.dispatchCommand(alice, "town rule confirm");
    awaitLine(alice, "That preview expired");
    server.dispatchCommand(alice, "town rule");
    awaitLine(alice, "Aegis uses Standard.");
    server.dispatchCommand(alice, "town menu");
    choose("rules");
    choose("PLANNED");
    choose("confirm");
    awaitLine(alice, "Saved the changes for Aegis.");
    server.dispatchCommand(alice, "town rule");
    awaitLine(alice, "Aegis uses Planned town.");
  }

  @Test
  void staleReviewCannotConfirmTheNextChoice() throws InterruptedException {
    server.dispatchCommand(alice, "town menu");
    choose("rules");
    choose("PLANNED");
    server.dispatchCommand(alice, "town preset together");
    choose("confirm");
    awaitLine(alice, "That preview expired");
    server.dispatchCommand(alice, "town rule");
    awaitLine(alice, "Aegis uses Standard.");
  }

  @Test
  void aClaimReviewKeepsItsLocationAndBudget() throws InterruptedException {
    alice.teleport(new Location(world, 200, Y, Z));
    server.dispatchCommand(alice, "claim menu");
    choose("one");
    choose("cancel");
    server.dispatchCommand(alice, "claim confirm");
    awaitLine(alice, "That preview expired");
    server.dispatchCommand(alice, "claim menu");
    choose("one");
    DelegatedCommand.run(() -> server.dispatchCommand(alice, "claim confirm"));
    DelegatedCommand.run(() -> server.dispatchCommand(alice, "claimchunk confirm"));
    plugin.awaitSaves();
    assertThat(breakAllowed(bob, block(200, Y, Z))).isTrue();
    choose("confirm");
    awaitLine(alice, "Claimed chunk 12, 10 for Aegis.");
    server.dispatchCommand(alice, "claim menu");
    choose("home");
    alice.teleport(new Location(world, 180, Y, Z));
    choose("confirm");
    awaitLine(alice, "That preview expired");
  }

  @Test
  void delegatedPlayersCannotJoinOrConfirmAnInvitationOrNation() throws InterruptedException {
    server.dispatchCommand(alice, "town invite Bob");
    awaitLine(bob, "Alice invited you to Aegis.");
    DelegatedCommand.run(() -> server.dispatchCommand(bob, "town accept Aegis"));
    DelegatedCommand.run(() -> server.dispatchCommand(bob, "towns accept Aegis"));
    plugin.awaitSaves();
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isFalse();
    plugin.governor.put(alice.getUniqueId(), 3);
    server.dispatchCommand(alice, "nation create River");
    DelegatedCommand.run(() -> server.dispatchCommand(alice, "nation confirm"));
    plugin.awaitSaves();
    server.dispatchCommand(alice, "nation");
    awaitLine(alice, "Your town has no nation.");
    server.dispatchCommand(alice, "nation cancel");
    server.dispatchCommand(alice, "nation create River");
    awaitLine(alice, "River");
    server.dispatchCommand(alice, "nation confirm");
    awaitLine(alice, "Saved changes to River");
  }
}
