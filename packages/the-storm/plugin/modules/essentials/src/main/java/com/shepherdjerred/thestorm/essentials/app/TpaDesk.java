package com.shepherdjerred.thestorm.essentials.app;

import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaError;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaRequest;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaRequests;
import com.shepherdjerred.thestorm.essentials.domain.tpa.TpaSelector;
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;

/** The outstanding {@code /tpa} and {@code /tpahere} requests. Main thread only. */
public final class TpaDesk {

  private final InstantSource time;
  private final IgnoreLookup ignores;
  private TpaRequests requests;
  private final java.util.Set<UUID> automatic = new java.util.HashSet<>();

  public boolean toggleAuto(UUID player) {
    if (automatic.remove(player)) return false;
    automatic.add(player);
    return true;
  }

  public boolean automatic(UUID player) {
    return automatic.contains(player);
  }

  public Result<TpaRequest, TpaError> sendStaff(UUID requester, UUID target) {
    return requests
        .sendStaff(requester, target, TpaRequest.Direction.TO_REQUESTER, time.instant())
        .map(sent -> {
          requests = sent.remaining();
          return sent.request();
        });
  }

  /**
   * An empty desk.
   *
   * @param ignores whose requests a target refuses; an ignored requester's request is not delivered
   */
  public TpaDesk(InstantSource time, TpaRequests.Rules rules, IgnoreLookup ignores) {
    this.time = time;
    this.ignores = ignores;
    this.requests = TpaRequests.empty(rules);
  }

  /**
   * Sends a request. A target who ignores the requester never receives it ({@link
   * TpaError.Undeliverable}); otherwise see {@link TpaRequests#send} for when one is refused.
   */
  public Result<TpaRequest, TpaError> send(
      UUID requester, UUID target, TpaRequest.Direction direction) {
    if (ignores.ignores(target, requester)) {
      return Result.err(new TpaError.Undeliverable());
    }
    return requests
        .send(requester, target, direction, time.instant())
        .map(sent -> {
          requests = sent.remaining();
          return sent.request();
        });
  }

  /** The request {@code selector} names, left in place. */
  public Result<TpaRequest, TpaError> peek(UUID target, TpaSelector selector) {
    return requests.peek(target, selector, time.instant());
  }

  /** Removes and returns the request {@code selector} names. */
  public Result<TpaRequest, TpaError> take(UUID target, TpaSelector selector) {
    return requests
        .take(target, selector, time.instant())
        .map(taken -> {
          requests = taken.remaining();
          return taken.request();
        });
  }

  /** Withdraws every live request {@code requester} sent and returns them, oldest first. */
  public Result<List<TpaRequest>, TpaError> withdraw(UUID requester) {
    return requests
        .withdraw(requester, time.instant())
        .map(withdrawal -> {
          requests = withdrawal.remaining();
          return withdrawal.withdrawn();
        });
  }

  /** Drops lapsed requests and returns them, so both players can be told. */
  public List<TpaRequest> expire() {
    var expiry = requests.expire(time.instant());
    requests = expiry.remaining();
    return expiry.expired();
  }

  /** Drops every request to or from {@code player}. */
  public void forget(UUID player) {
    requests = requests.forget(player);
  }

  /** {@code /tptoggle}: flips whether {@code player} receives requests; returns the new setting. */
  public boolean toggle(UUID player) {
    var accepting = !requests.isAccepting(player);
    setAccepting(player, accepting);
    return accepting;
  }

  /** Whether {@code player} receives requests. */
  public boolean isAccepting(UUID player) {
    return requests.isAccepting(player);
  }

  /** Sets whether {@code player} receives requests; turning them off drops theirs. */
  public void setAccepting(UUID player, boolean accepting) {
    requests = requests.accepting(player, accepting);
  }
}
