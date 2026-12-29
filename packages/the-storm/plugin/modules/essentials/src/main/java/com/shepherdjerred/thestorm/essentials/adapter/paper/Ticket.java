package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import java.util.Optional;
import org.bukkit.entity.Player;

/**
 * One paid teleport.
 *
 * @param mover the player who is teleported
 * @param payer the player charged (the requester of a {@code /tpahere} pays for the target)
 * @param kind the kind, for pricing
 * @param destination where it leads
 * @param acceptor player who accepted a TPA request and should hear the final outcome
 * @param visit set when the mover is visiting a friend's shared home, which may enter claimed land
 *     like an accepted tpa and is re-checked while the teleport runs
 */
record Ticket(
    Player mover,
    Player payer,
    TeleportKind kind,
    Destination destination,
    Optional<Player> acceptor,
    Optional<HomeVisit> visit,
    Runnable arrived) {

  Ticket(Player mover, Player payer, TeleportKind kind, Destination destination) {
    this(mover, payer, kind, destination, Optional.empty(), Optional.empty(), () -> {});
  }

  /** A {@code /tpa} or {@code /tpahere} that {@code acceptor} accepted and should hear finish. */
  static Ticket accepted(Player mover, Player payer, Destination destination, Player acceptor) {
    return new Ticket(
        mover,
        payer,
        TeleportKind.TPA,
        destination,
        Optional.of(acceptor),
        Optional.empty(),
        () -> {});
  }

  /** {@code visitor} teleporting, and paying home prices, to a friend's shared home. */
  static Ticket visiting(Player visitor, Destination destination, HomeVisit visit) {
    return new Ticket(
        visitor,
        visitor,
        TeleportKind.HOME,
        destination,
        Optional.empty(),
        Optional.of(visit),
        () -> {});
  }

  Ticket onArrival(Runnable callback) {
    return new Ticket(mover, payer, kind, destination, acceptor, visit, callback);
  }

  void finished(boolean success) {
    acceptor
        .filter(Player::isOnline)
        .ifPresent(player -> {
          if (success) {
            Say.success(player, Say.TELEPORT, EssentialsCopy.teleportTpaAcceptorCompleted());
          } else {
            Say.error(player, Say.TELEPORT, EssentialsCopy.teleportTpaAcceptorCancelled());
          }
        });
    if (success) arrived.run();
  }

  /**
   * Whether the landing may be on claimed land: an accepted tpa, or a visit to a shared home. Both
   * were allowed by the player being visited, so the land's {@code TELEPORT_INTO} rule is skipped
   * and a one-shot {@code VisitPass} is armed for the move.
   */
  boolean entersClaims() {
    return kind == TeleportKind.TPA || visit.isPresent();
  }

  /** A player teleporting and paying for themself. */
  static Ticket self(Player player, TeleportKind kind, Destination destination) {
    return new Ticket(player, player, kind, destination);
  }

  /** Whether the payer is someone other than the mover. */
  boolean paidByOther() {
    return !mover.getUniqueId().equals(payer.getUniqueId());
  }
}
