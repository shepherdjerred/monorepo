package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.LandVerdict.Source;
import com.shepherdjerred.thestorm.towns.domain.town.ClaimTrust;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Every guest pass and town alliance, in memory beside the towns they belong to. */
public final class GuestBook {

  private final Map<UUID, Map<UUID, GuestPass>> guestPasses = new HashMap<>();
  private final Map<String, TownAlliance> alliances = new HashMap<>();

  void load(List<GuestPass> passes, List<TownAlliance> loaded) {
    passes.forEach(this::putGuestPass);
    loaded.forEach(alliance -> alliances.put(alliance.key(), alliance));
  }

  void clear() {
    guestPasses.clear();
    alliances.clear();
  }

  /** Drops everything that belonged to a town that no longer exists. */
  void forgetTown(UUID townId) {
    guestPasses.remove(townId);
    alliances.values().removeIf(alliance -> alliance.involves(townId));
  }

  /** Records {@code pass}, replacing any pass the same guest already held in that town. */
  public void putGuestPass(GuestPass pass) {
    guestPasses.computeIfAbsent(pass.townId(), town -> new HashMap<>()).put(pass.guest(), pass);
  }

  /** Removes {@code guest}'s pass in {@code townId}, returning it when there was one. */
  public Optional<GuestPass> removeGuestPass(UUID townId, UUID guest) {
    var passes = guestPasses.get(townId);
    if (passes == null) {
      return Optional.empty();
    }
    var removed = passes.remove(guest);
    if (passes.isEmpty()) {
      guestPasses.remove(townId);
    }
    return Optional.ofNullable(removed);
  }

  /** Every pass in {@code townId}, expired ones included. */
  public List<GuestPass> guestPassesOf(UUID townId) {
    return List.copyOf(guestPasses.getOrDefault(townId, Map.of()).values());
  }

  /** Whether {@code player} holds an unexpired pass in {@code townId} at {@code now}. */
  public boolean isGuest(UUID player, UUID townId, java.time.Instant now) {
    return guestPass(player, townId).filter(pass -> pass.active(now)).isPresent();
  }

  /** {@code player}'s pass in {@code townId}, expired or not. */
  public Optional<GuestPass> guestPass(UUID player, UUID townId) {
    return Optional.ofNullable(guestPasses.getOrDefault(townId, Map.of()).get(player));
  }

  /** Records {@code alliance}, replacing any record of the same pair. */
  public void putAlliance(TownAlliance alliance) {
    alliances.put(alliance.key(), alliance);
  }

  /** Removes the alliance between {@code a} and {@code b}, returning it when there was one. */
  public Optional<TownAlliance> removeAlliance(UUID a, UUID b) {
    return Optional.ofNullable(
        alliances.remove(TownAlliance.between(a, b, a, TownAlliance.Status.PENDING).key()));
  }

  /** The alliance between {@code a} and {@code b}, whatever its status. */
  public Optional<TownAlliance> allianceBetween(UUID a, UUID b) {
    return Optional.ofNullable(
        alliances.get(TownAlliance.between(a, b, a, TownAlliance.Status.PENDING).key()));
  }

  /** Every alliance {@code townId} takes part in. */
  public List<TownAlliance> alliancesOf(UUID townId) {
    return alliances.values().stream().filter(alliance -> alliance.involves(townId)).toList();
  }

  /** Town agreements never grant access to a resident's home or private locks. */
  Set<Source> sources(ClaimTrust.Request request, SettlementIndex state, java.time.Instant now) {
    var player = request.player();
    var claim = request.claim();
    var act = request.act();
    var town = claim.townId();
    if (claim.resident().isPresent()) return Set.of();
    var sources = EnumSet.noneOf(Source.class);
    var action = act.action();
    boolean build = action == Action.BUILD || action == Action.BREAK;
    if (build && state.land().grants().active(town, player, LandReceipt.Kind.BUILDER, now))
      sources.add(Source.BUILDER);
    if (!build && action != Action.INTERACT && action != Action.USE_REDSTONE) return sources;
    // Before receipts, a guest pass also covered doors and switches.
    if (isGuest(player, town, now)
        && (build
            || state
                .land()
                .grants()
                .get(new LandReceipt.Key(town, player, LandReceipt.Kind.VISITOR, Optional.empty()))
                .isEmpty())) sources.add(Source.GUEST);
    state
        .townIdOf(player)
        .filter(home -> !home.equals(town))
        .ifPresent(home -> {
          if (allied(home, town)) sources.add(Source.ALLIANCE);
          if (build && state.land().nations().together(home, town)) sources.add(Source.NATION);
        });
    return sources;
  }

  /** Whether {@code a} and {@code b} are actively allied at {@code now}. */
  public boolean allied(UUID a, UUID b) {
    return allianceBetween(a, b)
        .filter(alliance -> alliance.status() == TownAlliance.Status.ACTIVE)
        .isPresent();
  }
}
