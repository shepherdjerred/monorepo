package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.towns.app.LandReceipt.Kind;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** Both menu renderers delegate to the same writers as the visitor and builder commands. */
public final class TownInvitations {
  public enum Right {
    VISIT,
    BUILD
  }

  public record Offer(PlayerRef player, Right right, boolean remove, Optional<Duration> length) {}

  public record Scope(UUID town, TownRole role, TownCharter rules, Set<ChunkPos> shared) {
    public Scope {
      shared = Set.copyOf(shared);
    }

    public boolean manages() {
      return role.manages();
    }

    public boolean canInvite() {
      return manages() || rules.memberGuests();
    }
  }

  public record Window(long token, Instant deadline) {}

  public record Review(Scope scope, Offer offer, Window window, Optional<LandReceipt> builder) {}

  public record Invite(LandReceipt.Key key, Optional<UUID> issuer, Optional<Instant> expires) {
    public UUID player() {
      return key.target();
    }
  }

  private record Pending(Review review, Optional<GuestPass> guest) {}

  private final TownService towns;
  private final TownsState state;
  private final AccessService access;
  private final Map<UUID, Pending> pending = new HashMap<>();

  public TownInvitations(TownService towns) {
    this.towns = towns;
    state = towns.settling().state();
    access = new AccessService(towns.settling());
  }

  private Instant now() {
    return towns.settling().clocks().time().instant();
  }

  public Optional<Scope> scope(UUID actor) {
    if (DelegatedCommand.active() || towns.settling().isPlayerBusy(actor)) return Optional.empty();
    return state.townOf(actor).map(held -> scope(actor, held));
  }

  private Scope scope(UUID actor, Town town) {
    var shared =
        state.claimsOf(town.id()).stream()
            .filter(c -> c.resident().isEmpty())
            .map(c -> c.chunk())
            .collect(Collectors.toUnmodifiableSet());
    return new Scope(town.id(), town.roleOf(actor).orElseThrow(), state.charter(town.id()), shared);
  }

  /** Legacy guest passes can predate the receipt table. Never synthesize a missing expiry. */
  public List<Invite> active(UUID actor) {
    var held = scope(actor).filter(Scope::manages);
    if (held.isEmpty()) return List.of();
    var id = held.orElseThrow().town();
    var instant = now();
    var list = new java.util.ArrayList<Invite>();
    for (var pass : state.guests().guestPassesOf(id)) {
      if (pass.active(instant))
        list.add(
            new Invite(
                new LandReceipt.Key(id, pass.guest(), Kind.VISITOR, Optional.empty()),
                Optional.of(pass.grantedBy()),
                Optional.of(pass.expiresAt())));
    }
    var grants = state.land().grants();
    for (var grant : grants.of(id)) {
      if (grant.scope() != Kind.VISITOR && grant.active(instant)) {
        list.add(new Invite(grant.key(), Optional.of(grant.actor()), grant.expires()));
      }
    }
    legacy(id, grants, list);
    return List.copyOf(list);
  }

  private void legacy(UUID id, LandGrants grants, List<Invite> list) {
    for (var claim : state.claimsOf(id)) {
      var kind = claim.resident().isPresent() ? Kind.HOME : Kind.TRUST;
      for (var target : claim.trusted()) {
        var key = new LandReceipt.Key(id, target, kind, Optional.of(claim.chunk()));
        if (grants.get(key).isEmpty())
          list.add(new Invite(key, Optional.empty(), Optional.empty()));
      }
    }
  }

  public Optional<Review> preview(UUID actor, Scope shown, Offer offer) {
    var current = scope(actor);
    pending.remove(actor);
    if (!current.equals(Optional.of(shown))
        || !shown.canInvite()
        || (offer.remove() && !shown.manages())) return Optional.empty();
    var target = offer.player().id();
    if (!offer.remove() && state.isMember(target, shown.town())) return Optional.empty();
    var guest = state.guests().guestPass(target, shown.town()).filter(pass -> pass.active(now()));
    Optional<LandReceipt> grant = Optional.empty();
    if (offer.right() == Right.VISIT) {
      if (guest.isPresent() != offer.remove() || (!offer.remove() && offer.length().isEmpty()))
        return Optional.empty();
    } else {
      grant =
          access
              .preview(
                  actor,
                  target,
                  new AccessService.Request(false, offer.remove(), offer.length(), ""))
              .fold(Optional::of, problem -> Optional.empty());
      if (grant.isEmpty()) return Optional.empty();
    }
    var review =
        new Review(
            shown,
            offer,
            new Window(towns.settling().clocks().random().nextLong(), now().plusSeconds(30)),
            grant);
    pending.put(actor, new Pending(review, guest));
    return Optional.of(review);
  }

  public void cancel(UUID actor) {
    pending.remove(actor);
  }

  public Optional<CompletableFuture<Void>> confirm(UUID actor, Review shown) {
    var ticket = pending.get(actor);
    if (ticket == null || !ticket.review().equals(shown)) return Optional.empty();
    pending.remove(actor);
    if (!now().isBefore(shown.window().deadline())
        || !scope(actor).equals(Optional.of(shown.scope()))) return Optional.empty();
    if (shown.builder().isPresent()) {
      return access
          .confirm(actor, shown.builder().orElseThrow())
          .fold(change -> Optional.of(change.saved()), problem -> Optional.empty());
    }
    var offer = shown.offer();
    var guest =
        state
            .guests()
            .guestPass(offer.player().id(), shown.scope().town())
            .filter(pass -> pass.active(now()));
    if (!guest.equals(ticket.guest())) return Optional.empty();
    var result =
        offer.remove()
            ? towns.guests().revokeGuest(actor, offer.player())
            : towns.guests().grantGuest(actor, offer.player(), offer.length().orElseThrow());
    return result.fold(change -> Optional.of(change.saved()), problem -> Optional.empty());
  }
}
