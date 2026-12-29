package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import java.util.ArrayDeque;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class TownRosterPanelsTest extends AegisServer {
  private final ArrayDeque<Screen> screens = new ArrayDeque<>();

  @BeforeEach
  void recordScreens() {
    plugin.services.provide(StormScreens.class, (viewer, page) -> screens.add(page));
  }

  private Screen.Action button(String id) {
    return screens.removeFirst().actions().stream()
        .filter(a -> a.id().equals(id))
        .findFirst()
        .orElseThrow();
  }

  private void choose(PlayerMock actor, String... ids) {
    for (var id : ids) {
      button(id).onSelect().accept(actor);
      tick();
    }
  }

  private void people(PlayerMock actor) {
    assertThat(server.dispatchCommand(actor, "town menu")).isTrue();
    choose(actor, "people");
  }

  private void join() throws InterruptedException {
    people(alice);
    choose(alice, "invite", bob.getUniqueId().toString());
    assertThat(plain(screens.getFirst().body())).contains("Bob", "Aegis", "as a member");
    assertThat(messages(bob)).noneMatch(s -> s.contains("invited you"));
    choose(alice, "confirm");
    awaitLine(bob, "Alice invited you to Aegis.");
    people(bob);
    var entry = screens.getFirst().actions().getFirst();
    assertThat(plain(entry.label())).isEqualTo("Aegis");
    choose(bob, entry.id(), "accept");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isFalse();
    choose(bob, "confirm");
    awaitLine(bob, "You joined Aegis.");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
  }

  private void reviewRank(String action) {
    people(alice);
    choose(alice, "members", bob.getUniqueId().toString(), action);
  }

  @Test
  void membershipAndLeadershipShareTypedRulesWithoutApprovingAClosedMenu()
      throws InterruptedException {
    join();
    reviewRank("promote");
    assertThat(plain(screens.getFirst().body())).contains("Bob", "withdraw town money");
    server.dispatchCommand(alice, "town promote confirm");
    awaitLine(alice, "your review expired");
    var approve = button("confirm").onSelect();
    approve.accept(bob);
    DelegatedCommand.run(() -> approve.accept(alice));
    server.dispatchCommand(alice, "town info");
    awaitLine(alice, "member Bob");
    approve.accept(alice);
    awaitLine(alice, "Bob is now a Steward");
    reviewRank("demote");
    choose(alice, "confirm");
    awaitLine(alice, "Bob is now a member");
    plugin.governor.put(bob.getUniqueId(), 1);
    reviewRank("transfer");
    choose(alice, "cancel");
    server.dispatchCommand(alice, "town transfer confirm");
    awaitLine(alice, "your review expired");
    reviewRank("transfer");
    choose(alice, "confirm");
    awaitLine(bob, "Alice handed Aegis to you.");
  }

  @Test
  void changingRankInvalidatesAnOlderKickReview() throws InterruptedException {
    join();
    reviewRank("kick");
    server.dispatchCommand(alice, "town promote Bob");
    awaitLine(alice, "/town promote confirm");
    server.dispatchCommand(alice, "town promote confirm");
    awaitLine(alice, "Bob is now a Steward");
    choose(alice, "confirm");
    awaitLine(alice, "your review expired");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
    reviewRank("kick");
    choose(alice, "confirm");
    awaitLine(bob, "You were removed from your town by Alice.");
  }

  @Test
  void treasuryUsesTheSelectedDirectionAndAmountOnceAndRechecksItsBalance()
      throws InterruptedException {
    join();
    var alices = new AccountId.Player(alice.getUniqueId());
    plugin.wallets.give(alices, 1000);
    people(alice);
    choose(alice, "treasury", "deposit", "500");
    assertThat(plain(screens.getFirst().body())).contains("500 crystals", "Aegis");
    assertThat(plugin.wallets.balanceOf(alices)).isEqualTo(1000);
    var pay = button("confirm").onSelect();
    pay.accept(alice);
    awaitLine(alice, "You paid 500 crystals");
    pay.accept(alice);
    awaitLine(alice, "your review expired");
    assertThat(plugin.wallets.balanceOf(alices)).isEqualTo(500);

    people(alice);
    choose(alice, "treasury", "withdraw", "100");
    peopleOfBobDeposit();
    choose(alice, "confirm");
    awaitLine(alice, "treasury balance changed");
    assertThat(plugin.wallets.balanceOf(alices)).isEqualTo(500);
    people(alice);
    choose(alice, "treasury", "withdraw", "100", "confirm");
    awaitLine(alice, "You took 100 crystals");
    assertThat(plugin.wallets.balanceOf(alices)).isEqualTo(600);
  }

  @Test
  void anUnknownNewSelectionCannotApproveThePreviousMember() throws InterruptedException {
    join();
    server.dispatchCommand(alice, "town kick Bob");
    awaitLine(alice, "/town kick confirm");
    server.dispatchCommand(alice, "town kick Missing");
    server.dispatchCommand(alice, "town kick confirm");
    awaitLine(alice, "your review expired");
    assertThat(breakAllowed(bob, block(CLAIM_X, Y, Z))).isTrue();
  }

  @Test
  void aDemotionInvalidatesTheStewardsWithdrawal() throws InterruptedException {
    join();
    plugin.wallets.give(new AccountId.Player(alice.getUniqueId()), 500);
    server.dispatchCommand(alice, "town deposit 500");
    awaitLine(alice, "/town deposit confirm");
    server.dispatchCommand(alice, "town deposit confirm");
    awaitLine(alice, "You paid 500 crystals");
    reviewRank("promote");
    choose(alice, "confirm");
    awaitLine(alice, "Bob is now a Steward");
    people(bob);
    choose(bob, "treasury", "withdraw", "100");
    server.dispatchCommand(alice, "town demote Bob");
    awaitLine(alice, "/town demote confirm");
    server.dispatchCommand(alice, "town demote confirm");
    awaitLine(alice, "Bob is now a member");
    choose(bob, "confirm");
    awaitLine(bob, "your review expired");
    server.dispatchCommand(bob, "town balance");
    awaitLine(bob, "treasury holds 500 crystals");
  }

  private void peopleOfBobDeposit() throws InterruptedException {
    plugin.wallets.give(new AccountId.Player(bob.getUniqueId()), 10);
    server.dispatchCommand(bob, "town dep 10");
    awaitLine(bob, "/town deposit confirm");
    server.dispatchCommand(bob, "town dep confirm");
    awaitLine(bob, "You paid 10 crystals");
  }
}
