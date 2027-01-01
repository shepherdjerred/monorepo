package com.shepherdjerred.thestorm.creative.adapter.paper;

import static com.shepherdjerred.thestorm.creative.adapter.paper.CreativeVisitMessages.error;
import static com.shepherdjerred.thestorm.creative.adapter.paper.CreativeVisitMessages.refusal;
import static com.shepherdjerred.thestorm.creative.adapter.paper.CreativeVisitMessages.success;
import static com.shepherdjerred.thestorm.creative.adapter.paper.CreativeVisitMessages.welcome;

import com.mojang.brigadier.Command;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.snapshot.PlayerSessions;
import com.shepherdjerred.thestorm.core.snapshot.PlayerStates;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.world.DuelReadiness;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.creative.app.BodyStore;
import com.shepherdjerred.thestorm.creative.app.BodySwap;
import com.shepherdjerred.thestorm.creative.app.VisitBody;
import com.shepherdjerred.thestorm.creative.app.VisitBook;
import com.shepherdjerred.thestorm.creative.domain.BodyRole;
import com.shepherdjerred.thestorm.creative.domain.CreativeCopy;
import java.time.Duration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.bukkit.GameMode;
import org.bukkit.World;
import org.bukkit.entity.Player;

/**
 * The sealed creative visit. Main thread only. Entering stores the survival body before the player
 * is emptied; leaving puts that body back and discards creative experience, effects and items. A
 * disconnect ends the visit. The survival row is recovered on the next login.
 */
public final class CreativeSessions {

  private static final String ENTERED = "entered";

  private final ModuleContext context;
  private final CreativeCallbacks callbacks;
  private final BodyStore store;
  private final World world;
  private final SavedPlayerData saved;
  private final SealedWorlds sealed;
  private final CreativeMarker marker;
  private final GameCounters counters;
  private final Set<UUID> opening = new HashSet<>();
  private final Map<UUID, Object> loading = new HashMap<>();
  private final Set<UUID> closing = new HashSet<>();
  private final Set<UUID> verifying = new HashSet<>();
  private final Set<UUID> crossing = new HashSet<>();
  private final Set<UUID> restoreOnRespawn = new HashSet<>();
  private final Set<UUID> creativeDeaths = new HashSet<>();
  private VisitBook book = VisitBook.EMPTY;

  /**
   * What a session needs.
   *
   * @param context module services, clock and scheduler
   * @param store stored bodies
   * @param world the creative world
   * @param saved player data used to prove a restore
   */
  public record Parts(ModuleContext context, BodyStore store, World world, SavedPlayerData saved) {}

  public CreativeSessions(Parts parts) {
    this.context = parts.context();
    this.callbacks = new CreativeCallbacks(context);
    this.store = parts.store();
    this.world = parts.world();
    this.saved = parts.saved();
    this.sealed = context.services().require(SealedWorlds.class);
    sealed
        .sessions()
        .register(
            PlayerSessions.Mode.CREATIVE,
            id -> loading.containsKey(id) || transitioning(id) || book.inside(id));
    sealed.sessions().registerFreeze(this::frozen);
    this.marker = new CreativeMarker(context.plugin());
    this.counters = context.services().require(GameCounters.class);
    counters.declare(GameCounter.CREATIVE_VISITS, List.of(ENTERED));
  }

  public void recoverOnline() {
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      load(player, false);
    }
  }

  public void shutdown() {
    for (var player : context.plugin().getServer().getOnlinePlayers()) {
      quit(player);
    }
  }

  public int enter(Player player) {
    return enter(player, () -> {});
  }

  public int enter(Player player, Runnable arrived) {
    if (!Humans.isHuman(player)) {
      return Command.SINGLE_SUCCESS;
    }
    var verdict = BodySwap.enter(attempt(player));
    if (verdict != BodySwap.Verdict.OPEN_AT_SPAWN) {
      error(player, refusal(verdict));
      return Command.SINGLE_SUCCESS;
    }
    var id = player.getUniqueId();
    if (!opening.add(id)) {
      error(player, refusal(BodySwap.Verdict.BUSY));
      return Command.SINGLE_SUCCESS;
    }
    if (!PlayerStates.settle(player)) {
      opening.remove(id);
      error(player, CreativeCopy.sessionCursorItem());
      return Command.SINGLE_SUCCESS;
    }
    if (blocked(id) || spellPending(id) || !PlayerStates.eligible(player)) {
      opening.remove(id);
      error(player, refusal(BodySwap.Verdict.BUSY));
      return Command.SINGLE_SUCCESS;
    }
    sealed.sessions().advance(id);
    var survival = CreativeBodies.capture(player, BodyRole.SURVIVAL, context.time().instant());
    book = book.hold(survival);
    onSaved(player, survival, arrived);
    return Command.SINGLE_SUCCESS;
  }

  public int leave(Player player) {
    if (!Humans.isHuman(player)) {
      return Command.SINGLE_SUCCESS;
    }
    var id = player.getUniqueId();
    var survival = book.survival(id);
    if (transitioning(id) || blocked(id)) {
      error(player, refusal(BodySwap.Verdict.BUSY));
      return Command.SINGLE_SUCCESS;
    }
    if (survival.isEmpty() || !inCreative(player)) {
      error(player, CreativeCopy.sessionNotInCreative());
      return Command.SINGLE_SUCCESS;
    }
    if (player.isDead()) {
      error(player, CreativeCopy.sessionRespawnFirst());
      return Command.SINGLE_SUCCESS;
    }
    sealed.sessions().advance(id);
    closing.add(id);
    PlayerStates.discardHeld(player);
    var creative = CreativeBodies.capture(player, BodyRole.CREATIVE, context.time().instant());
    var returning = BodySwap.restored(survival.orElseThrow(), creative);
    if (!CreativeBodies.survivalMode(player, returning)) {
      closing.remove(id);
      return Command.SINGLE_SUCCESS;
    }
    if (!apply(player, returning)) {
      var landing =
          player
              .getServer()
              .getServicesManager()
              .load(com.shepherdjerred.thestorm.core.snapshot.ReturnLanding.class);
      if (landing != null && landing.preparing(id)) {
        retryReturn(player, returning);
        return Command.SINGLE_SUCCESS;
      }
      if (inCreative(player)) {
        CreativeBodies.apply(player, creative, context.plugin().getServer());
        closing.remove(id);
      } else {
        retryReturn(player, returning);
      }
      error(player, CreativeCopy.sessionRefusalRestoreFirst());
      return Command.SINGLE_SUCCESS;
    }
    marker.record(player, returning);
    success(player, CreativeCopy.sessionBelongingsBack());
    prove(player, returning);
    return Command.SINGLE_SUCCESS;
  }

  public void joined(Player player) {
    load(player, true);
  }

  private void load(Player player, boolean freshLogin) {
    if (!Humans.isHuman(player)) {
      return;
    }
    var id = player.getUniqueId();
    var login = new Object();
    if (loading.putIfAbsent(id, login) != null) return;
    callbacks.listen(
        store.load(id),
        "read the creative visit of " + player.getName(),
        bodies -> arrived(player, bodies, login, freshLogin),
        () -> {
          if (player.isOnline() && loading.remove(id, login)) load(player, freshLogin);
        });
  }

  public void quit(Player player) {
    var id = player.getUniqueId();
    book = book.drop(id);
    loading.remove(id);
    opening.remove(id);
    closing.remove(id);
    crossing.remove(id);
    verifying.remove(id);
    creativeDeaths.remove(id);
    restoreOnRespawn.remove(id);
  }

  public void died(Player player) {
    if (inCreative(player)) creativeDeaths.add(player.getUniqueId());
  }

  public boolean diedInCreative(UUID player) {
    return creativeDeaths.remove(player);
  }

  public void respawned(Player player) {
    if (blocked(player.getUniqueId()) || !restoreOnRespawn.remove(player.getUniqueId())) {
      return;
    }
    book.survival(player.getUniqueId())
        .ifPresent(body -> context.scheduler().runOnMainThread(() -> putBack(player, body)));
  }

  public boolean allowsCross(UUID player) {
    return crossing.contains(player);
  }

  boolean frozen(UUID id) {
    return opening.contains(id)
        || verifying.contains(id)
        || (loading.containsKey(id) && !blocked(id));
  }

  private void arrived(Player player, List<VisitBody> bodies, Object login, boolean freshLogin) {
    var id = player.getUniqueId();
    if (!player.isOnline() || !login.equals(loading.get(id)) || book.inside(id)) {
      return;
    }
    var survival = role(bodies, BodyRole.SURVIVAL);
    if (survival.isPresent() && (blocked(id) || sealed.sessions().pending(id))) {
      // Other modules load their snapshot books asynchronously on startup. Never apply two
      // bodies at once. Quit clears loading and invalidates the scheduled continuation.
      context
          .scheduler()
          .runOnMainThreadLater(
              Duration.ofSeconds(1), () -> arrived(player, bodies, login, freshLogin));
      return;
    }
    loading.remove(id);
    if (BodySwap.onJoin(survival.isPresent()) == BodySwap.Arrival.RESTORE) {
      restore(player, survival.orElseThrow(), freshLogin);
    } else {
      sealed.sessions().returned(id);
    }
  }

  private void restore(Player player, VisitBody survival, boolean freshLogin) {
    sealed.sessions().advance(player.getUniqueId());
    book = book.hold(survival);
    if (marker.matches(player, survival)) {
      // An enable while already online can see a marker that has never reached disk.
      if (freshLogin) retire(player);
      else prove(player, survival);
      return;
    }
    if (player.isDead()) {
      restoreOnRespawn.add(player.getUniqueId());
      return;
    }
    putBack(player, survival);
  }

  private void putBack(Player player, VisitBody survival) {
    if (!current(player, survival)) return;
    closing.add(player.getUniqueId());
    verifying.remove(player.getUniqueId());
    if (!CreativeBodies.survivalMode(player, survival) || !apply(player, survival)) {
      retryReturn(player, survival);
      return;
    }
    marker.record(player, survival);
    prove(player, survival);
  }

  private void retryReturn(Player player, VisitBody survival) {
    verifying.add(player.getUniqueId());
    context
        .scheduler()
        .runOnMainThreadLater(Duration.ofSeconds(1), () -> putBack(player, survival));
  }

  private boolean apply(Player player, VisitBody survival) {
    PlayerStates.wipe(player, GameMode.SURVIVAL);
    player.getEnderChest().clear();
    return cross(
        player.getUniqueId(),
        () -> CreativeBodies.apply(player, survival, context.plugin().getServer()));
  }

  private void onSaved(Player player, VisitBody survival, Runnable arrived) {
    var _ =
        store
            .save(survival)
            .whenCompleteAsync(
                (stored, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error(
                            "Could not store the survival body of {}", player.getName(), failure);
                    if (current(player, survival)) {
                      opening.remove(player.getUniqueId());
                      book = book.drop(player.getUniqueId());
                      error(player, CreativeCopy.sessionSaveFailedReturned());
                    }
                    return;
                  }
                  callbacks.guarded(
                      "welcoming " + player.getName(), () -> opened(player, survival, arrived));
                },
                context.scheduler().mainThread());
  }

  private boolean current(Player player, VisitBody survival) {
    return player.isOnline()
        && book.survival(player.getUniqueId()).filter(survival::equals).isPresent();
  }

  private void opened(Player player, VisitBody survival, Runnable arrived) {
    var id = player.getUniqueId();
    if (!current(player, survival) || !opening.contains(id)) return;
    if (!canOpen(player, survival)) {
      opening.remove(id);
      retire(player);
      error(player, CreativeCopy.sessionRefusalBusy());
      return;
    }
    opening.remove(id);
    enterSaved(player, survival, arrived);
  }

  private boolean canOpen(Player player, VisitBody survival) {
    var id = player.getUniqueId();
    return !blocked(id)
        && !spellPending(id)
        && PlayerStates.eligible(player)
        && CreativeBodies.unchanged(player, survival);
  }

  private void enterSaved(Player player, VisitBody survival, Runnable arrived) {
    var id = player.getUniqueId();
    var destination = CreativeBodies.spawn(world);
    boolean moved = cross(id, () -> player.teleport(destination.clone()));
    if (!moved && CreativeBodies.unchanged(player, survival)) {
      retire(player);
      error(player, CreativeCopy.sessionSaveFailedReturned());
      return;
    }
    boolean reached =
        moved
            && inCreative(player)
            && destination.distanceSquared(((org.bukkit.entity.Entity) player).getLocation())
                < 0.000001;
    if (reached) CreativeBodies.openFresh(player);
    if (!reached || player.getGameMode() != GameMode.CREATIVE || !inCreative(player)) {
      putBack(player, survival);
      error(player, CreativeCopy.sessionSaveFailedReturned());
      return;
    }
    arrived.run();
    welcome(player);
    if (GameCounters.countable(player)) {
      counters.add(GameCounter.CREATIVE_VISITS, ENTERED, world);
    }
  }

  private void prove(Player player, VisitBody survival) {
    if (!saved.available() || !player.isOnline()) {
      closing.remove(player.getUniqueId());
      return;
    }
    var id = player.getUniqueId();
    verifying.add(id);
    callbacks.listen(
        saved
            .save(player)
            .thenCompose(ignored -> saved.marker(id, marker.key()))
            .thenApply(
                found -> found.filter(CreativeMarker.fingerprint(survival)::equals).orElseThrow()),
        "verifying the creative return of " + player.getName(),
        ignored -> {
          if (current(player, survival)) retire(player);
        },
        () -> {
          if (current(player, survival)) prove(player, survival);
        });
  }

  private void retire(Player player) {
    var id = player.getUniqueId();
    var original = book.survival(id).orElseThrow();
    closing.add(id);
    verifying.add(id);
    var _ =
        store
            .delete(id)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) {
                    context
                        .logger()
                        .error("Could not retire restored creative visit for {}", id, failure);
                    if (current(player, original)) {
                      context
                          .scheduler()
                          .runOnMainThreadLater(
                              Duration.ofSeconds(1),
                              () -> {
                                if (current(player, original)) retire(player);
                              });
                    }
                  } else if (current(player, original)) {
                    verifying.remove(id);
                    book = book.drop(id);
                    closing.remove(id);
                    sealed.sessions().returned(id);
                  }
                },
                context.scheduler().mainThread());
  }

  private BodySwap.Attempt attempt(Player player) {
    var id = player.getUniqueId();
    return new BodySwap.Attempt(
        inCreative(player),
        book.inside(id),
        loading.containsKey(id) || transitioning(id) || blocked(id) || spellPending(id),
        inArena(id),
        otherSealed(player));
  }

  private boolean blocked(UUID player) {
    return sealed.sessions().blocked(PlayerSessions.Mode.CREATIVE, player);
  }

  private boolean spellPending(UUID player) {
    return sealed.sessions().pending(player)
        || context.services().find(DuelReadiness.class).stream().anyMatch(s -> s.pending(player));
  }

  boolean transitioning(UUID player) {
    return opening.contains(player) || closing.contains(player);
  }

  private boolean inCreative(Player player) {
    return world.getName().equals(player.getWorld().getName());
  }

  private boolean inArena(UUID player) {
    return context
        .services()
        .find(ArenaPresence.class)
        .flatMap(presence -> presence.arenaOf(player))
        .isPresent();
  }

  private boolean otherSealed(Player player) {
    return !inCreative(player) && sealed.isSealed(player.getWorld());
  }

  private boolean cross(UUID player, BooleanSupplier teleport) {
    crossing.add(player);
    try {
      return teleport.getAsBoolean();
    } finally {
      crossing.remove(player);
    }
  }

  private static Optional<VisitBody> role(List<VisitBody> bodies, BodyRole role) {
    return bodies.stream().filter(body -> body.role() == role).findFirst();
  }
}
