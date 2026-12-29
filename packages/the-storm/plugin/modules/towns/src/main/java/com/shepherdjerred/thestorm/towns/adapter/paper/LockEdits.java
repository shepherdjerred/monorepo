package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.button;
import static com.shepherdjerred.thestorm.towns.adapter.paper.LockReviews.error;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.FriendDiscovery;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockBatch;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.bukkit.Particle;
import org.bukkit.entity.Player;

/** Reviews capture identities and exact old access, including dates, before asking the owner. */
final class LockEdits {
  private final ModuleContext context;
  private final LockService locks;
  private final TownsState towns;
  private final LockGuard guard;
  private final LockReviews reviews;
  private final Map<UUID, LockBatch> undo = new HashMap<>();
  private final Map<UUID, Streak> last = new HashMap<>();

  private record Streak(LockInvitation change, Instant until, Set<UUID> locks, boolean offered) {}

  private record Confirmation(
      List<Screen.Action> extra,
      java.util.function.BooleanSupplier valid,
      Optional<LockInvitation> invite) {}

  LockEdits(ModuleContext context, LockService locks, TownsState towns, LockGuard guard) {
    this.context = context;
    this.locks = locks;
    this.towns = towns;
    this.guard = guard;
    reviews = new LockReviews(context);
  }

  LockReviews reviews() {
    return reviews;
  }

  Optional<LockInvitation> last(Player player) {
    return Optional.ofNullable(last.get(player.getUniqueId())).map(Streak::change);
  }

  void forget(Player player) {
    reviews.forget(player);
    undo.remove(player.getUniqueId());
    last.remove(player.getUniqueId());
  }

  boolean available(Lock lock) {
    return LockArea.available(context.plugin().getServer(), towns, guard, lock);
  }

  boolean matches(Lock lock) {
    return available(lock)
        && locks
            .book()
            .byId(lock.id())
            .filter(current -> current.touched(lock.options().lastUsed()).equals(lock))
            .isPresent();
  }

  void setting(Player player, Lock lock, String label, Function<Lock, Lock> change) {
    var actor = player.getUniqueId();
    var town = towns.townIdOf(actor);
    var nation = towns.nationOf(actor);
    var place = lock.blocks().stream().map(block -> towns.claimAt(block.chunk())).toList();
    var batch = LockBatch.plan(actor, List.of(lock), false, change);
    review(
        player,
        batch,
        label,
        new Confirmation(
            List.of(),
            () ->
                town.equals(towns.townIdOf(actor))
                    && nation.equals(towns.nationOf(actor))
                    && place.equals(
                        lock.blocks().stream().map(block -> towns.claimAt(block.chunk())).toList()),
            Optional.empty()));
  }

  void single(Player player, Lock lock, LockInvitation invite, List<Screen.Action> extra) {
    var actor = player.getUniqueId();
    if (lock.ownedByPlayer(invite.target().id()) || lock.sharing().onlyMe() || !matches(lock)) {
      error(player, TownsCopy.workshopLook());
      return;
    }
    if (!LockBatch.editable(actor, lock)) {
      reviews.ask(
          player, invite.description(), viewer -> delegated(viewer, lock, invite), List.of());
      return;
    }
    var until = invite.deadline(locks.now());
    var batch =
        LockBatch.plan(actor, List.of(lock), false, current -> invite.change(current, until));
    review(
        player,
        batch,
        describe(invite, batch),
        new Confirmation(extra, () -> true, Optional.of(invite)));
  }

  /** Single delegated and specialist edits use the original lock rules, never a bulk exemption. */
  private void delegated(Player player, Lock lock, LockInvitation invite) {
    if (!matches(lock)) {
      error(player, TownsCopy.workshopStale());
      return;
    }
    var block = lock.blocks().iterator().next();
    var until = invite.deadline(locks.now());
    var result =
        locks.trust(
            player.getUniqueId(),
            block,
            new LockGrant.Named(invite.target(), invite.grant(), until));
    switch (result) {
      case Result.Ok(var change) -> {
        var _ =
            change
                .saved()
                .whenCompleteAsync(
                    (ignored, failure) -> {
                      if (failure != null) {
                        if (player.isOnline()) error(player, TownsCopy.commonSaveFailed());
                        return;
                      }
                      LockReceipts.publish(
                          context, towns, List.of(new LockBatch.Edit(lock, change.value())));
                      if (!player.isOnline()) return;
                      player.sendMessage(
                          Notices.success(Notices.LOCKS, TownsCopy.workshopSaved(1)));
                      suggest(player, invite, Optional.empty());
                    },
                    context.scheduler().mainThread());
      }
      case Result.Err(var problems) ->
          problems.forEach(problem -> error(player, Explanations.explain(problem)));
    }
  }

  void area(Player player, RoomEdit invite, LockArea area, List<Screen.Action> extra) {
    var actor = player.getUniqueId();
    Optional<LockInvitation> named =
        invite instanceof LockInvitation grant ? Optional.of(grant) : Optional.empty();
    var change = named.flatMap(grant -> grant.deadline(locks.now()));
    Supplier<LockBatch> plan =
        () -> {
          var selected =
              locks.book().all().stream()
                  .filter(lock -> lock.owner().equals(actor))
                  .filter(lock -> area.contains(towns, actor, lock))
                  .toList();
          return plan(actor, new Selection(invite, change), selected, area.chests());
        };
    var batch = plan.get();
    highlight(player, batch);
    review(
        player,
        batch,
        area.label()
            + " · "
            + (area.chests() ? TownsCopy.workshopChests() : TownsCopy.workshopAll())
            + "\n"
            + named.map(grant -> describe(grant, batch)).orElseGet(invite::description),
        new Confirmation(extra, () -> sameSelection(batch, plan.get()), named));
  }

  private static boolean sameSelection(LockBatch before, LockBatch current) {
    return before.edits().stream()
        .map(edit -> edit.before().id())
        .collect(Collectors.toUnmodifiableSet())
        .equals(
            current.edits().stream()
                .map(edit -> edit.before().id())
                .collect(Collectors.toUnmodifiableSet()));
  }

  void hand(Player player, LockInvitation invite, List<Lock> selected) {
    var batch =
        plan(
            player.getUniqueId(),
            new Selection(invite, invite.deadline(locks.now())),
            selected,
            false);
    review(
        player,
        batch,
        describe(invite, batch),
        new Confirmation(List.of(), () -> true, Optional.of(invite)));
  }

  private record Selection(RoomEdit invite, Optional<Instant> until) {}

  private LockBatch plan(UUID actor, Selection selection, List<Lock> selected, boolean chests) {
    var invite = selection.invite();
    if (invite instanceof LockInvitation grant && actor.equals(grant.target().id()))
      return new LockBatch(actor, List.of(), selected.size(), 0);
    var server = context.plugin().getServer();
    var filtered =
        selected.stream()
            .filter(this::available)
            .filter(lock -> invite.eligible(towns, lock))
            .filter(lock -> !chests || LockArea.shape(server, lock) == LockSharing.Shape.CHEST)
            .toList();
    var batch =
        LockBatch.plan(actor, filtered, true, lock -> invite.change(lock, selection.until()));
    return new LockBatch(
        actor,
        batch.edits(),
        batch.skipped() + selected.size() - filtered.size(),
        batch.unchanged());
  }

  private String describe(LockInvitation invite, LockBatch batch) {
    if (invite.grant().isPresent()) return invite.description();
    var target = invite.target();
    var online = Optional.ofNullable(context.plugin().getServer().getPlayer(target.id()));
    var rights = new TreeMap<String, Integer>();
    for (var edit : batch.edits()) {
      var lock = edit.after();
      boolean grouped = online.filter(player -> LockGroups.includes(player, lock)).isPresent();
      guard
          .remaining(lock, target.id(), grouped)
          .ifPresent(right -> {
            String reason =
                switch (right) {
                  case FRIEND -> TownsCopy.workshopFriends();
                  case TOWN -> TownsCopy.workshopTownGroup();
                  case NATION -> TownsCopy.workshopNation();
                  case PUBLIC -> TownsCopy.workshopPublic();
                  default -> TownsCopy.workshopAnotherGroup();
                };
            rights.merge(reason, 1, Integer::sum);
          });
    }
    var lines = new java.util.ArrayList<String>();
    lines.add(invite.description());
    rights.forEach(
        (reason, count) -> lines.add(TownsCopy.workshopRemaining(target.name(), count, reason)));
    return String.join("\n", lines);
  }

  private static void highlight(Player player, LockBatch batch) {
    batch.edits().stream()
        .limit(48)
        .flatMap(edit -> edit.before().blocks().stream())
        .filter(pos -> player.getWorld().getName().equals(pos.world()))
        .filter(pos -> player.getWorld().isChunkLoaded(pos.chunk().x(), pos.chunk().z()))
        .forEach(pos ->
            player.spawnParticle(
                Particle.HAPPY_VILLAGER,
                pos.x() + 0.5,
                pos.y() + 1.1,
                pos.z() + 0.5,
                6,
                0.25,
                0.1,
                0.25));
  }

  private void review(Player player, LockBatch batch, String detail, Confirmation confirmation) {
    reviews.forget(player);
    if (batch.edits().isEmpty()) {
      error(player, TownsCopy.workshopEmpty(batch.skipped(), batch.unchanged()));
      return;
    }
    var worldCounts = new TreeMap<String, Integer>();
    for (var edit : batch.edits()) {
      worldCounts.merge(edit.before().blocks().iterator().next().world(), 1, Integer::sum);
    }
    var worlds =
        worldCounts.entrySet().stream()
            .map(entry -> TownsCopy.workshopWorlds(entry.getKey(), entry.getValue()))
            .collect(Collectors.joining(", "));
    var message =
        detail
            + "\n"
            + TownsCopy.workshopSummary(batch.edits().size(), batch.skipped(), batch.unchanged())
            + "\n"
            + worlds;
    if (batch.skipped() > 0) message += "\n" + TownsCopy.workshopSkip();
    reviews.ask(
        player,
        message,
        viewer -> {
          if (!confirmation.valid().getAsBoolean()
              || batch.edits().stream().anyMatch(edit -> !available(edit.before()))) {
            error(viewer, TownsCopy.workshopStale());
            return;
          }
          commit(viewer, batch, confirmation.invite());
        },
        confirmation.extra());
  }

  private void commit(Player player, LockBatch batch, Optional<LockInvitation> invite) {
    var actor = player.getUniqueId();
    var _ =
        locks
            .batches()
            .apply(actor, batch)
            .whenCompleteAsync(
                (applied, failure) -> {
                  if (failure != null || !Boolean.TRUE.equals(applied)) {
                    if (player.isOnline())
                      error(
                          player,
                          failure != null
                              ? TownsCopy.commonSaveFailed()
                              : TownsCopy.workshopStale());
                    return;
                  }
                  LockReceipts.publish(context, towns, batch.edits());
                  if (!player.isOnline()) return;
                  undo.put(actor, batch);
                  player.sendMessage(
                      Notices.success(Notices.LOCKS, TownsCopy.workshopSaved(batch.edits().size()))
                          .append(button(TownsCopy.workshopUndo(), "/lock undo")));
                  var single =
                      batch.edits().size() == 1
                          ? Optional.of(batch.edits().getFirst().after().id())
                          : Optional.<UUID>empty();
                  invite.ifPresent(value -> suggest(player, value, single));
                },
                context.scheduler().mainThread());
  }

  void undo(Player player) {
    var batch = undo.get(player.getUniqueId());
    if (batch == null) {
      error(player, TownsCopy.workshopFirst());
      return;
    }
    review(
        player,
        batch.undo(locks.book()::byId),
        TownsCopy.workshopUndoDetail(),
        new Confirmation(
            List.of(), () -> batch.equals(undo.get(player.getUniqueId())), Optional.empty()));
  }

  private void suggest(Player player, LockInvitation invite, Optional<UUID> single) {
    var actor = player.getUniqueId();
    var target = invite.target();
    var tip = single.filter(id -> matching(actor, id, invite)).isPresent();
    if (tip) {
      player.sendMessage(
          Notices.info(Notices.LOCKS, TownsCopy.workshopRepeat(target.name()))
              .append(button(TownsCopy.workshopHand(), "/lock repeat"))
              .append(button(TownsCopy.workshopMore(), "/lock area"))
              .append(button(TownsCopy.workshopDismiss(), "/lock dismiss")));
    }
    if (invite.grant().isPresent()) {
      context
          .services()
          .find(FriendDiscovery.class)
          .ifPresent(tips -> tips.shared(actor, target.id(), tip));
    }
  }

  private boolean matching(UUID actor, UUID lock, LockInvitation invite) {
    var previous = last.get(actor);
    var now = locks.now();
    if (previous == null || !previous.change().equals(invite) || !now.isBefore(previous.until())) {
      last.put(actor, new Streak(invite, now.plusSeconds(120), Set.of(lock), false));
      return false;
    }
    var ids = new java.util.HashSet<>(previous.locks());
    ids.add(lock);
    var offer = !previous.offered() && ids.size() >= 3;
    last.put(
        actor, new Streak(invite, previous.until(), Set.copyOf(ids), previous.offered() || offer));
    return offer;
  }

  void persist(Player player, Optional<Lock> source) {
    if (locks.modes().get(player.getUniqueId()).persist()) {
      saveTemplate(player, Optional.empty());
      return;
    }
    var template = source.filter(lock -> LockBatch.editable(player.getUniqueId(), lock));
    if (template.isEmpty()) {
      error(player, TownsCopy.workshopLook());
      return;
    }
    var lock = template.get();
    reviews.ask(
        player,
        TownsCopy.workshopTemplate() + "\n" + LockPanels.summary(towns, lock.activeAt(locks.now())),
        viewer -> {
          if (!matches(lock) || locks.modes().get(viewer.getUniqueId()).persist()) {
            error(viewer, TownsCopy.workshopStale());
            return;
          }
          saveTemplate(viewer, Optional.of(lock.id()));
        },
        List.of());
  }

  private void saveTemplate(Player player, Optional<UUID> template) {
    var change =
        locks.setModeSaved(
            player.getUniqueId(), LockModes.Mode.PERSIST, template.isPresent(), template);
    var _ =
        change
            .saved()
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (failure != null) error(player, TownsCopy.commonSaveFailed());
                  else if (template.isPresent())
                    player.sendMessage(
                        Notices.success(Notices.LOCKS, TownsCopy.workshopCopying())
                            .append(button(TownsCopy.workshopStop(), "/cpersist")));
                  else
                    player.sendMessage(Notices.success(Notices.LOCKS, TownsCopy.workshopStopped()));
                },
                context.scheduler().mainThread());
  }
}
