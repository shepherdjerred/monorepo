package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.players.VisitPass;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.SpawnArrivals;
import com.shepherdjerred.thestorm.core.world.TravelIntents;
import com.shepherdjerred.thestorm.core.world.TravelRoute;
import com.shepherdjerred.thestorm.core.world.WorldExits;
import com.shepherdjerred.thestorm.essentials.app.GuardRegistry;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments;
import com.shepherdjerred.thestorm.essentials.app.TeleportPayments.Charge;
import com.shepherdjerred.thestorm.essentials.app.TeleportRefusal;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import com.shepherdjerred.thestorm.essentials.domain.back.BackEntry;
import com.shepherdjerred.thestorm.essentials.domain.place.DurationText;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.domain.teleport.Exemptions;
import com.shepherdjerred.thestorm.essentials.domain.teleport.Quote;
import com.shepherdjerred.thestorm.essentials.domain.teleport.TeleportKind;
import com.shepherdjerred.thestorm.essentials.domain.teleport.Warmup;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Runs a paid teleport on the main thread: guards, quote, warmup, guards again, a safe landing
 * spot, charge, teleport, then the usage and {@code /back} records.
 *
 * <p>Each player is locked from the quote until the teleport finishes or fails, whichever way it
 * fails; leaving the server releases the lock. Crystals are taken only after the landing spot is
 * known to be safe, and returned if the teleport still does not happen. The cooldown is recorded
 * only once the player has arrived.
 */
final class TeleportFlow implements TeleportTravel {

  private static final String FAILED = EssentialsCopy.teleportFailed();

  private final PaperRuntime runtime;
  private final Services services;
  private final Duration warmup;
  private final Arrival arrival;
  private final Map<UUID, Pending> warmingUp = new HashMap<>();
  private final Map<UUID, Ticket> busy = new HashMap<>();
  private final Map<UUID, Landing> landings = new HashMap<>();
  private final Map<UUID, Quote> displayed = new HashMap<>();
  private final java.util.Set<UUID> bookkeepingFailed = new java.util.HashSet<>();
  private @Nullable Function<UUID, CompletableFuture<Instant>> rtpFirstSeen;
  private CompletableFuture<Void> legacyRecovery = CompletableFuture.completedFuture(null);

  TeleportFlow(PaperRuntime runtime, Services services, Duration warmup) {
    this(runtime, services, warmup, Player::teleportAsync);
  }

  TeleportFlow(PaperRuntime runtime, Services services, Duration warmup, Arrival arrival) {
    this.runtime = runtime;
    this.services = services;
    this.warmup = warmup;
    this.arrival = arrival;
  }

  /** Paper's asynchronous move, injectable so the outcome can be exercised without server I/O. */
  @FunctionalInterface
  interface Arrival {
    CompletableFuture<Boolean> move(Player player, Location destination);
  }

  /**
   * What the flow needs from the rest of the module.
   *
   * @param payments pricing and charging
   * @param guards the teleport guards other modules add
   * @param protection land protection, asked for {@code TELEPORT_INTO} on player-chosen places
   * @param back {@code /back} recording
   * @param sealed worlds no teleport may leave or enter
   * @param exits the way out of a sealed world, offered when a teleport out of it is refused
   * @param arrivals world-spawn squares where warmup is skipped
   * @param spawn the essentials spawn; nearby departures also skip warmup
   * @param newcomerSpawn the first-join arrival plaza; nearby departures also skip warmup
   * @param visits one accepted tpa or shared-home landing, so the move is not refused at the claim
   * @param travel the route telemetry reads when this move changes the player's world
   */
  record Services(
      TeleportPayments payments,
      GuardRegistry guards,
      Protection protection,
      BackRecorder back,
      SealedWorlds sealed,
      WorldExits exits,
      SpawnArrivals arrivals,
      Position spawn,
      Position newcomerSpawn,
      VisitPass visits,
      TravelIntents travel) {}

  private record Pending(Ticket ticket, Position start, Cancellable task) {}

  @Override
  public void configureRtp(
      Function<UUID, CompletableFuture<Instant>> firstSeen, CompletableFuture<Void> recovered) {
    if (rtpFirstSeen != null) {
      throw new IllegalStateException("RTP policy was already installed");
    }
    rtpFirstSeen = firstSeen;
    legacyRecovery = recovered;
  }

  @Override
  public Policy policy() {
    return new Policy(services.payments().pricing().rtpFreeFor());
  }

  @Override
  public void complimentary(
      Player player,
      String description,
      Supplier<CompletableFuture<Result<Landing, Component>>> preparation) {
    var ticket =
        Ticket.self(
            player, TeleportKind.RTP, Destination.fixed(Positions.current(player), description));
    if (!reserve(ticket)) {
      return;
    }
    next(
        preparation.get(),
        ticket,
        "preparing a teleport destination",
        result -> {
          switch (result) {
            case Result.Err<Landing, Component>(var reason) -> {
              release(ticket);
              ticket.payer().sendMessage(HouseStyle.error(Say.TELEPORT, reason));
            }
            case Result.Ok<Landing, Component>(var landing) -> {
              if (!active(ticket) || !bothOnline(ticket)) {
                landing.release().run();
                release(ticket);
                return;
              }
              var prepared =
                  Ticket.self(
                      ticket.mover(),
                      ticket.kind(),
                      Destination.fixed(landing.location(), ticket.destination().describe()));
              lock(prepared);
              landings.put(prepared.mover().getUniqueId(), landing);
              if (refused(prepared, landing.location())) {
                release(prepared);
                return;
              }
              var safe = SafeLocations.nearestSafe(landing.location());
              if (safe.isEmpty()) {
                release(prepared);
                Say.error(
                    prepared.payer(), Say.TELEPORT, EssentialsCopy.teleportCancelledNoSafeSpot());
                return;
              }
              deliver(prepared, null, safe.orElseThrow());
            }
          }
        });
  }

  private boolean reserve(Ticket ticket) {
    var mover = ticket.mover();
    if (isBusy(mover.getUniqueId())) {
      Say.error(mover, Say.TELEPORT, EssentialsCopy.teleportAlreadyUnderWay());
      return false;
    }
    if (services.sealed().isSealed(mover.getWorld())) {
      refuseOutOfSealed(mover);
      return false;
    }
    var guard = services.guards().check(mover.getUniqueId(), Positions.current(mover));
    if (guard.isPresent()) {
      mover.sendMessage(HouseStyle.error(Say.TELEPORT, guard.orElseThrow()));
      return false;
    }
    lock(ticket);
    return true;
  }

  @Override
  public void randomTeleport(
      Player player,
      String description,
      Supplier<CompletableFuture<Result<Landing, Component>>> preparation) {
    travel(player, TeleportKind.RTP, description, preparation);
  }

  @Override
  public void warp(
      Player player,
      String description,
      Supplier<CompletableFuture<Result<Landing, Component>>> preparation) {
    travel(player, TeleportKind.WARP, description, preparation);
  }

  @Override
  public CompletableFuture<Status> status(Player player) {
    var permissions = exemptions(player);
    var leavingSpawn = atSpawn(player);
    var firstSeen = rtpFirstSeen;
    var seen =
        firstSeen == null
            ? CompletableFuture.completedFuture(Instant.EPOCH)
            : legacyRecovery.thenCompose(ready -> firstSeen.apply(player.getUniqueId()));
    return seen.thenCombine(
        services.payments().history(player.getUniqueId()),
        (rtpSeen, history) -> {
          var rules = services.payments().pricing();
          var freeUntil = firstSeen == null ? Instant.EPOCH : rtpSeen.plus(rules.rtpFreeFor());
          var now = runtime.time().instant();
          var quotes = new EnumMap<TeleportKind, Quote>(TeleportKind.class);
          for (var kind : TeleportKind.values()) {
            var free =
                permissions.free()
                    || (kind == TeleportKind.RTP && now.isBefore(freeUntil))
                    || (kind != TeleportKind.SPAWN && leavingSpawn);
            quotes.put(
                kind,
                services
                    .payments()
                    .preview(
                        kind, history, new Exemptions(free, permissions.ignoresCooldown()), now));
          }
          return new Status(rules, history, quotes, now, freeUntil);
        });
  }

  private CompletableFuture<Exemptions> exemptionsFor(Player player, TeleportKind kind) {
    var permissions = exemptions(player);
    if (kind != TeleportKind.RTP) {
      return legacyRecovery.thenApply(ready -> permissions);
    }
    var firstSeen = java.util.Objects.requireNonNull(rtpFirstSeen, "RTP policy is required");
    return legacyRecovery
        .thenCompose(ready -> firstSeen.apply(player.getUniqueId()))
        .thenApply(seen ->
            new Exemptions(
                permissions.free()
                    || runtime
                        .time()
                        .instant()
                        .isBefore(seen.plus(services.payments().pricing().rtpFreeFor())),
                permissions.ignoresCooldown()));
  }

  /**
   * Leaving spawn is free: any teleport whose moving player stands at spawn costs nothing, except
   * {@code /spawn} itself. Getting back to spawn still takes a paid trip, so the free leg cannot
   * chain. The check runs again for the final price, so a mover who left spawn in the meantime is
   * quoted the paid price and the trip stops on the price change instead of charging silently.
   */
  private boolean freeDeparture(Player mover, TeleportKind kind) {
    return kind != TeleportKind.SPAWN && atSpawn(mover);
  }

  private CompletableFuture<Result<Quote, TeleportRefusal>> check(
      Player payer, Player mover, TeleportKind kind) {
    var free = freeDeparture(mover, kind);
    return exemptionsFor(payer, kind)
        .thenApply(
            exemptions -> free ? new Exemptions(true, exemptions.ignoresCooldown()) : exemptions)
        .thenCompose(
            exemptions -> services.payments().quote(payer.getUniqueId(), kind, exemptions));
  }

  @Override
  public void travel(
      Player player,
      TeleportKind kind,
      String description,
      Supplier<CompletableFuture<Result<Landing, Component>>> preparation) {
    var ticket =
        Ticket.self(player, kind, Destination.fixed(Positions.current(player), description));
    if (isBusy(player.getUniqueId())) {
      Say.error(player, Say.TELEPORT, EssentialsCopy.teleportAlreadyUnderWay());
      return;
    }
    if (services.sealed().isSealed(player.getWorld())) {
      refuseOutOfSealed(player);
      return;
    }
    var guard = services.guards().check(player.getUniqueId(), Positions.current(player));
    if (guard.isPresent()) {
      player.sendMessage(HouseStyle.error(Say.TELEPORT, guard.orElseThrow()));
      return;
    }
    lock(ticket);
    next(
        check(player, player, kind),
        ticket,
        "quoting a teleport",
        quoted -> {
          if (!active(ticket) || !bothOnline(ticket)) {
            release(ticket);
            return;
          }
          switch (quoted) {
            case Result.Err<Quote, TeleportRefusal>(var refusal) -> {
              release(ticket);
              tellRefusal(ticket, refusal);
            }
            case Result.Ok<Quote, TeleportRefusal>(var quote) ->
                prepare(ticket, quote, preparation);
          }
        });
  }

  private void prepare(
      Ticket ticket,
      Quote quote,
      Supplier<CompletableFuture<Result<Landing, Component>>> preparation) {
    next(
        preparation.get(),
        ticket,
        "preparing a teleport destination",
        result -> {
          switch (result) {
            case Result.Err<Landing, Component>(var reason) -> {
              release(ticket);
              ticket.payer().sendMessage(HouseStyle.error(Say.TELEPORT, reason));
            }
            case Result.Ok<Landing, Component>(var landing) -> {
              if (!active(ticket) || !bothOnline(ticket)) {
                landing.release().run();
                release(ticket);
                return;
              }
              var prepared =
                  Ticket.self(
                      ticket.mover(),
                      ticket.kind(),
                      Destination.fixed(landing.location(), ticket.destination().describe()));
              lock(prepared);
              landings.put(prepared.mover().getUniqueId(), landing);
              if (refused(prepared, landing.location())) {
                release(prepared);
                return;
              }
              beginWarmup(prepared, quote);
            }
          }
        });
  }

  private boolean active(Ticket ticket) {
    return java.util.Objects.equals(busy.get(ticket.mover().getUniqueId()), ticket);
  }

  /** Starts {@code ticket}: checks guards and cooldown, then begins the warmup. */
  void start(Ticket ticket) {
    var mover = ticket.mover();
    var payer = ticket.payer();
    if (isBusy(mover.getUniqueId()) || isBusy(payer.getUniqueId())) {
      Say.error(payer, Say.TELEPORT, EssentialsCopy.teleportAlreadyUnderWay());
      notifyAcceptor(ticket, false);
      return;
    }
    var destination = ticket.destination().resolve();
    if (destination.isEmpty()) {
      Say.error(payer, Say.TELEPORT, EssentialsCopy.teleportCancelledDestinationMissing());
      notifyAcceptor(ticket, false);
      return;
    }
    if (refused(ticket, destination.orElseThrow())) {
      notifyAcceptor(ticket, false);
      return;
    }
    lock(ticket);
    next(
        check(payer, mover, ticket.kind()),
        ticket,
        "quoting a teleport",
        quoted -> afterQuote(ticket, quoted));
  }

  /** Whether {@code player} is moving or paying in a teleport that has not finished. */
  boolean isBusy(UUID player) {
    return busy.containsKey(player) || bookkeepingFailed.contains(player);
  }

  /** Cancels a warmup because {@code player} moved (or was carried) off its starting block. */
  void moved(Player player, Location to) {
    var pending = warmingUp.get(player.getUniqueId());
    if (pending != null && Warmup.interruptedBy(pending.start(), Positions.of(to))) {
      cancel(player.getUniqueId(), EssentialsCopy.teleportReasonMoved());
    }
  }

  /** Cancels a warmup because {@code player} took damage. */
  void damaged(Player player) {
    if (warmingUp.containsKey(player.getUniqueId())) {
      cancel(player.getUniqueId(), EssentialsCopy.teleportReasonDamaged());
    }
  }

  /** {@code player} left: cancels warmups and releases both participants' locks. */
  void left(UUID player) {
    List.copyOf(warmingUp.values()).stream()
        .filter(p -> involves(p.ticket(), player))
        .forEach(p ->
            cancel(p.ticket().mover().getUniqueId(), EssentialsCopy.teleportReasonPlayerLeft()));
    var ticket = busy.get(player);
    if (ticket != null) {
      release(ticket);
    }
  }

  /** Cancels every warmup, on disable. */
  void cancelAll() {
    warmingUp.values().forEach(pending -> pending.task().cancel());
    warmingUp.clear();
    landings.values().forEach(landing -> landing.release().run());
    landings.clear();
    displayed.clear();
    busy.clear();
  }

  private void afterQuote(Ticket ticket, Result<Quote, TeleportRefusal> quoted) {
    if (!active(ticket) || !bothOnline(ticket)) {
      release(ticket);
      return;
    }
    switch (quoted) {
      case Result.Err<Quote, TeleportRefusal>(var refusal) -> {
        release(ticket);
        tellRefusal(ticket, refusal);
      }
      case Result.Ok<Quote, TeleportRefusal>(var quote) -> beginWarmup(ticket, quote);
    }
  }

  private void beginWarmup(Ticket ticket, Quote quote) {
    displayed.put(ticket.mover().getUniqueId(), quote);
    var mover = ticket.mover();
    if (quote.cost() == 0 || ticket.paidByOther()) {
      Say.info(mover, Say.TELEPORT, EssentialsCopy.teleportStartingFree());
    }
    if (quote.cost() > 0) {
      var again =
          quote.cooldown().isZero()
              ? ""
              : EssentialsCopy.teleportCooldownSuffix(DurationText.format(quote.cooldown()));
      Say.info(
          ticket.payer(),
          Say.TELEPORT,
          EssentialsCopy.teleportStartingPaid(label(ticket.kind()), quote.cost(), again));
    }
    if (warmup.isZero() || atSpawn(mover)) {
      land(ticket);
      return;
    }
    Say.info(mover, Say.TELEPORT, EssentialsCopy.teleportWarmupHold(DurationText.format(warmup)));
    var id = mover.getUniqueId();
    var task =
        runtime
            .scheduler()
            .runOnMainThreadLater(
                warmup,
                () -> {
                  var pending = warmingUp.remove(id);
                  if (pending != null) {
                    guarded(pending.ticket(), () -> land(pending.ticket()));
                  }
                });
    warmingUp.put(id, new Pending(ticket, Positions.of(mover), task));
  }

  /** The warmup is over: re-checks guards, finds a safe spot, then charges. */
  private void land(Ticket ticket) {
    if (!active(ticket) || !bothOnline(ticket)) {
      release(ticket);
      return;
    }
    var destination = ticket.destination().resolve();
    if (destination.isEmpty()) {
      release(ticket);
      Say.error(ticket.payer(), Say.TELEPORT, EssentialsCopy.teleportCancelledDestinationGone());
      return;
    }
    var target = destination.orElseThrow();
    if (refused(ticket, target)) {
      release(ticket);
      return;
    }
    if (SafeLocations.isLoaded(target)) {
      chargeFor(ticket, target);
      return;
    }
    next(
        target.getWorld().getChunkAtAsync(target),
        ticket,
        "loading the destination",
        chunk -> chargeFor(ticket, target));
  }

  private void chargeFor(Ticket ticket, Location target) {
    if (!active(ticket) || !bothOnline(ticket)) {
      release(ticket);
      return;
    }
    var safe = SafeLocations.nearestSafe(target);
    if (safe.isEmpty()) {
      release(ticket);
      Say.error(
          ticket.payer(),
          Say.TELEPORT,
          EssentialsCopy.teleportCancelledNoSafeSpotAt(ticket.destination().describe()));
      return;
    }
    if (refused(ticket, safe.orElseThrow())) {
      release(ticket);
      return;
    }
    var visit = ticket.visit();
    if (visit.isEmpty()) {
      quoteFinalPrice(ticket, safe.orElseThrow());
      return;
    }
    next(
        visit.orElseThrow().stillShared().get(),
        ticket,
        "rechecking a shared home",
        stillShared -> {
          if (!active(ticket) || !bothOnline(ticket)) {
            release(ticket);
          } else if (stillShared) {
            quoteFinalPrice(ticket, safe.orElseThrow());
          } else {
            release(ticket);
            Say.error(
                ticket.payer(), Say.TELEPORT, EssentialsCopy.teleportCancelledNoLongerShared());
          }
        });
  }

  private void quoteFinalPrice(Ticket ticket, Location target) {
    next(
        check(ticket.payer(), ticket.mover(), ticket.kind()),
        ticket,
        "checking the final teleport price",
        quoted -> {
          switch (quoted) {
            case Result.Err<Quote, TeleportRefusal>(var refusal) -> {
              release(ticket);
              tellRefusal(ticket, refusal);
            }
            case Result.Ok<Quote, TeleportRefusal>(var finalQuote) -> {
              if (!active(ticket) || !bothOnline(ticket)) {
                release(ticket);
                return;
              }
              var shown =
                  java.util.Objects.requireNonNull(displayed.get(ticket.mover().getUniqueId()));
              if (finalQuote.cost() > shown.cost()) {
                release(ticket);
                Say.error(ticket.payer(), Say.TELEPORT, EssentialsCopy.teleportPriceChanged());
              } else {
                next(
                    services.payments().charge(ticket.payer().getUniqueId(), finalQuote),
                    ticket,
                    "charging a teleport",
                    charged -> afterCharge(ticket, charged, target));
              }
            }
          }
        });
  }

  private void afterCharge(Ticket ticket, Result<Charge, TeleportRefusal> charged, Location safe) {
    switch (charged) {
      case Result.Err<Charge, TeleportRefusal>(var refusal) -> {
        release(ticket);
        if (bothOnline(ticket)) {
          tellRefusal(ticket, refusal);
        }
      }
      case Result.Ok<Charge, TeleportRefusal>(var payment) -> deliver(ticket, payment, safe);
    }
  }

  private void deliver(Ticket ticket, @Nullable Charge payment, Location safe) {
    var visit = ticket.visit();
    if (visit.isPresent()) {
      try {
        runtime.onMain(
            visit.orElseThrow().stillShared().get(),
            "rechecking a shared home before arrival",
            stillShared -> {
              if (stillShared) deliverChecked(ticket, payment, safe);
              else cancel(ticket, payment, EssentialsCopy.teleportReasonNoLongerShared());
            },
            failure -> cancel(ticket, payment, EssentialsCopy.teleportReasonSharedCheckFailed()));
      } catch (RuntimeException error) {
        runtime.report("rechecking a shared home before arrival", error);
        cancel(ticket, payment, EssentialsCopy.teleportReasonSharedCheckFailed());
      }
      return;
    }
    deliverChecked(ticket, payment, safe);
  }

  private void deliverChecked(Ticket ticket, @Nullable Charge payment, Location safe) {
    if (!active(ticket) || !bothOnline(ticket)) {
      abort(ticket, payment, EssentialsCopy.teleportReasonPlayerLeft());
      return;
    }
    if (refused(ticket, safe)) {
      abort(ticket, payment, EssentialsCopy.teleportReasonProtectionChanged());
      return;
    }
    var mover = ticket.mover();
    var left = Positions.of(mover);
    services.travel().markIfAbsent(mover.getUniqueId(), route(ticket.kind()));
    if (ticket.entersClaims()) {
      services.visits().allowNextPluginTeleport(mover.getUniqueId());
    }
    CompletableFuture<Boolean> arrival;
    try {
      var landing = landings.get(mover.getUniqueId());
      arrival =
          landing != null && landing.move() != null
              ? landing.move().move(mover, safe)
              : this.arrival.move(mover, safe);
    } catch (RuntimeException e) {
      if (ticket.entersClaims()) {
        services.visits().consumePluginTeleport(mover.getUniqueId());
      }
      runtime.report("teleporting a player", e);
      cancel(ticket, payment, EssentialsCopy.teleportReasonFailed());
      return;
    }
    runtime.onMain(
        arrival,
        "teleporting a player",
        moved -> {
          if (ticket.entersClaims() && !Boolean.TRUE.equals(moved)) {
            services.visits().consumePluginTeleport(mover.getUniqueId());
          }
          landed(ticket, payment, left, Boolean.TRUE.equals(moved));
        },
        failure -> cancel(ticket, payment, EssentialsCopy.teleportReasonFailed()));
  }

  /** Complimentary trips only unlock. Paid trips refund. */
  private void abort(Ticket ticket, @Nullable Charge payment, String why) {
    if (payment == null) release(ticket);
    else refundAndRelease(ticket, payment, why);
  }

  /** {@link #abort}, and a complimentary payer hears why. */
  private void cancel(Ticket ticket, @Nullable Charge payment, String why) {
    if (payment == null) {
      release(ticket);
      Say.error(ticket.payer(), Say.TELEPORT, EssentialsCopy.teleportCancelled(why));
      return;
    }
    refundAndRelease(ticket, payment, why);
  }

  private void landed(Ticket ticket, @Nullable Charge payment, Position left, boolean moved) {
    if (!moved) {
      cancel(ticket, payment, EssentialsCopy.teleportReasonBlocked());
      return;
    }
    var mover = ticket.mover();
    services.back().record(mover.getUniqueId(), left, BackEntry.Cause.TELEPORT);
    recordInteraction(ticket);
    if (payment == null) {
      release(ticket, true);
      if (mover.isOnline())
        Say.success(mover, Say.TELEPORT, EssentialsCopy.teleportArrivedSimple());
      return;
    }
    runtime.onMain(
        services.payments().confirm(ticket.payer().getUniqueId(), payment),
        "recording teleport usage",
        done -> {
          release(ticket, true);
          if (mover.isOnline()) {
            Say.success(
                mover,
                Say.TELEPORT,
                EssentialsCopy.teleportArrivedAt(ticket.destination().describe()));
          }
        },
        failure -> {
          bookkeepingFailed.add(ticket.payer().getUniqueId());
          release(ticket, true);
          if (ticket.payer().isOnline()) {
            Say.error(ticket.payer(), Say.TELEPORT, EssentialsCopy.teleportBookkeepingFailed());
          }
        });
  }

  /** Returns the crystals, then releases the lock and tells the payer once the refund is done. */
  private void refundAndRelease(Ticket ticket, Charge payment, String why) {
    var payer = ticket.payer();
    runtime.onMain(
        services.payments().refund(payment),
        "refunding a teleport",
        refunded -> {
          release(ticket);
          if (payment.quote().cost() == 0) {
            Say.error(payer, Say.TELEPORT, EssentialsCopy.teleportCancelled(why));
          } else {
            Say.error(
                payer,
                Say.TELEPORT,
                EssentialsCopy.teleportCancelledRefunded(why, payment.quote().cost()));
          }
        },
        failure -> {
          release(ticket);
          Say.error(payer, Say.TELEPORT, EssentialsCopy.teleportCancelledRefundFailed(why));
        });
  }

  /**
   * Continues with {@code then} on the main thread; any failure (including one thrown by {@code
   * then}) releases the lock and tells the payer.
   */
  private <T> void next(CompletableFuture<T> future, Ticket ticket, String what, Consumer<T> then) {
    runtime.onMain(future, what, then, failure -> failed(ticket));
  }

  /** Runs {@code step}; if it throws, releases the lock and tells the payer. */
  private void guarded(Ticket ticket, Runnable step) {
    try {
      step.run();
    } catch (RuntimeException e) {
      runtime.report("teleporting", e);
      failed(ticket);
    }
  }

  private void failed(Ticket ticket) {
    release(ticket);
    if (ticket.payer().isOnline()) {
      Say.error(ticket.payer(), Say.TELEPORT, FAILED);
    }
  }

  private void cancel(UUID mover, String why) {
    var pending = warmingUp.remove(mover);
    if (pending == null) {
      return;
    }
    pending.task().cancel();
    release(pending.ticket());
    Say.error(pending.ticket().mover(), Say.TELEPORT, EssentialsCopy.teleportCancelled(why));
    if (pending.ticket().paidByOther()) {
      Say.error(pending.ticket().payer(), Say.TELEPORT, EssentialsCopy.teleportCancelled(why));
    }
  }

  private boolean refused(Ticket ticket, Location destination) {
    var refusal = refusal(ticket, destination);
    if (refusal.isEmpty()) {
      return false;
    }
    var message =
        Component.text(EssentialsCopy.teleportRefusedPrefix()).append(refusal.orElseThrow());
    var mover = ticket.mover();
    var toMover =
        services.sealed().isSealed(mover.getWorld()) ? message.append(exitHint(mover)) : message;
    if (ticket.paidByOther()) {
      ticket.payer().sendMessage(HouseStyle.error(Say.TELEPORT, message));
    }
    mover.sendMessage(HouseStyle.error(Say.TELEPORT, toMover));
    return true;
  }

  /**
   * Takes the registered way out of the sealed world {@code player} stands in, without a charge or
   * a warmup. False when the world is not sealed or has no exit.
   */
  boolean leftThroughExit(Player player) {
    if (!services.sealed().isSealed(player.getWorld())) {
      return false;
    }
    var exit = services.exits().exitFor(player.getWorld());
    exit.ifPresent(way -> way.leave(player));
    return exit.isPresent();
  }

  private void refuseOutOfSealed(Player player) {
    player.sendMessage(
        HouseStyle.error(
            Say.TELEPORT,
            Component.text(EssentialsCopy.teleportSealedOrigin()).append(exitHint(player))));
  }

  /** The sentence naming the way out of {@code player}'s world, or nothing. */
  private Component exitHint(Player player) {
    return services
        .exits()
        .exitFor(player.getWorld())
        .map(exit -> Component.space().append(exit.hint()))
        .orElseGet(Component::empty);
  }

  private Optional<Component> refusal(Ticket ticket, Location destination) {
    if (services.sealed().isSealed(ticket.mover().getWorld())) {
      return Optional.of(Component.text(EssentialsCopy.teleportRefusedSealedOrigin()));
    }
    if (services.sealed().isSealed(destination)) {
      return Optional.of(Component.text(EssentialsCopy.teleportRefusedSealedDestination()));
    }
    var mover = ticket.mover().getUniqueId();
    var guard = services.guards().check(mover, destination);
    if (guard.isPresent() || !playerChosen(ticket.kind())) {
      return guard;
    }
    var visit = ticket.visit();
    if (visit.isPresent() && !visit.orElseThrow().stillFriends().getAsBoolean()) {
      return Optional.of(Component.text(EssentialsCopy.teleportRefusedNoLongerShared()));
    }
    if (ticket.entersClaims()) {
      return Optional.empty();
    }
    return switch (services.protection().check(mover, ProtectedAction.TELEPORT_INTO, destination)) {
      case Decision.Allowed() -> Optional.empty();
      case Decision.Denied(var reason) -> Optional.of(reason);
    };
  }

  private boolean atSpawn(Player player) {
    return SpawnDeparture.atSpawn(services, player);
  }

  private static String label(TeleportKind kind) {
    return switch (kind) {
      case SPAWN -> EssentialsCopy.teleportKindSpawn();
      case HOME -> EssentialsCopy.teleportKindHome();
      case TPA -> EssentialsCopy.teleportKindTpa();
      case BACK -> EssentialsCopy.teleportKindBack();
      case WARP -> EssentialsCopy.teleportKindWarp();
      case RTP -> EssentialsCopy.teleportKindRtp();
    };
  }

  private static boolean playerChosen(TeleportKind kind) {
    return switch (kind) {
      case HOME, TPA, BACK, RTP -> true;
      case SPAWN, WARP -> false;
    };
  }

  private static void tellRefusal(Ticket ticket, TeleportRefusal refusal) {
    var message =
        switch (refusal) {
          case TeleportRefusal.Cooldown(var cooldown) ->
              EssentialsCopy.teleportRefusedCooldown(DurationText.format(cooldown.remaining()));
          case TeleportRefusal.CannotAfford(var balance, var required) ->
              EssentialsCopy.teleportRefusedCannotAfford(required, balance);
        };
    Say.error(ticket.payer(), Say.TELEPORT, message);
  }

  private void lock(Ticket ticket) {
    busy.put(ticket.mover().getUniqueId(), ticket);
    busy.put(ticket.payer().getUniqueId(), ticket);
  }

  private void release(Ticket ticket) {
    release(ticket, false);
  }

  private void recordInteraction(Ticket ticket) {
    switch (ticket.kind()) {
      case HOME ->
          runtime
              .analytics()
              .interaction(ticket.mover().getUniqueId(), ProductAnalytics.Action.HOME_USED);
      case WARP ->
          runtime
              .analytics()
              .interaction(ticket.mover().getUniqueId(), ProductAnalytics.Action.WARP_USED);
      case RTP ->
          runtime
              .analytics()
              .interaction(ticket.mover().getUniqueId(), ProductAnalytics.Action.RANDOM_TELEPORT);
      case SPAWN, TPA, BACK -> {
        /* Outside the first feature inventory. */
      }
    }
  }

  private void release(Ticket ticket, boolean arrived) {
    var owned = busy.remove(ticket.mover().getUniqueId(), ticket);
    busy.remove(ticket.payer().getUniqueId(), ticket);
    if (owned) {
      displayed.remove(ticket.mover().getUniqueId());
      var landing = landings.remove(ticket.mover().getUniqueId());
      if (landing != null) {
        try {
          if (arrived) {
            landing.arrived().run();
          }
        } finally {
          landing.release().run();
        }
      }
      notifyAcceptor(ticket, arrived);
    }
  }

  private static void notifyAcceptor(Ticket ticket, boolean arrived) {
    ticket
        .acceptor()
        .ifPresent(player -> {
          if (player.isOnline()) {
            if (arrived) {
              Say.success(player, Say.TELEPORT, EssentialsCopy.teleportTpaAcceptorCompleted());
            } else {
              Say.error(player, Say.TELEPORT, EssentialsCopy.teleportTpaAcceptorCancelled());
            }
          }
        });
  }

  private static boolean involves(Ticket ticket, UUID player) {
    return ticket.mover().getUniqueId().equals(player)
        || ticket.payer().getUniqueId().equals(player);
  }

  private static boolean bothOnline(Ticket ticket) {
    return ticket.mover().isOnline() && ticket.payer().isOnline();
  }

  private static Exemptions exemptions(Player payer) {
    return new Exemptions(
        payer.hasPermission(EssentialsPermissions.TELEPORT_FREE),
        payer.hasPermission(EssentialsPermissions.TELEPORT_NO_COOLDOWN));
  }

  private static TravelRoute route(TeleportKind kind) {
    return switch (kind) {
      case SPAWN -> TravelRoute.SPAWN;
      case HOME -> TravelRoute.HOME;
      case TPA -> TravelRoute.TPA;
      case BACK -> TravelRoute.BACK;
      case WARP -> TravelRoute.WARP;
      case RTP -> TravelRoute.RTP;
    };
  }
}
