package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.adapter.paper.GearItems.Gear;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Kept;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.DeploymentBook;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import com.shepherdjerred.thestorm.skygear.domain.SkygearCopy;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;

/**
 * Builds bridges and vents and takes them down again.
 *
 * <p>An item that can be built has a serial number, and the database records where that number
 * stands. So one item can never be in two places, whatever a crash, a full inventory or an unloaded
 * chunk does: the database decides first, then {@link BuildBlocks} makes each chunk agree with it,
 * and a copy of an item that already stands is worthless. Main thread only.
 */
final class Builds {

  private final GearRuntime runtime;
  private final GearItems items;
  private final SkygearStore store;
  private final BuildBlocks blocks;
  private final DeploymentBook book;

  /** Serial numbers waiting for the database. */
  private final Set<UUID> busy = new HashSet<>();

  /**
   * Items handed back whose record waits for the owner to leave, when the server saves their
   * inventory. After a crash before that, the record is still there and the item is handed over
   * again.
   */
  private final Map<UUID, UUID> handedBack = new HashMap<>();

  /** Owners already told that an item waits for a free slot. */
  private final Set<UUID> told = new HashSet<>();

  private boolean loaded;

  Builds(GearRuntime runtime, GearItems items, SkygearStore store, BuildBlocks blocks) {
    this.runtime = runtime;
    this.items = items;
    this.store = store;
    this.blocks = blocks;
    this.book = blocks.book();
  }

  DeploymentBook book() {
    return book;
  }

  /** Takes over what the last run left, and makes the loaded chunks agree with it. */
  void load(List<Kept> stored) {
    for (var kept : stored) {
      if (kept.standing()) {
        book.stand(kept.deployment());
      } else {
        book.owe(kept.deployment());
      }
    }
    loaded = true;
    runtime.server().getWorlds().forEach(this::worldLoaded);
  }

  boolean loaded() {
    return loaded;
  }

  /**
   * A world that was reset under the same name has none of its bridges any more, and their places
   * may be inside new ground. Their owners get the items back.
   */
  void worldLoaded(World world) {
    if (!loaded) {
      return;
    }
    for (var built : book.standing()) {
      var site = built.site();
      if (site.world().equals(world.getName()) && !site.worldId().equals(world.getUID())) {
        book.owe(built);
        var _ = store.keep(new Kept(built, false)).whenComplete((_, e) -> runtime.report(e));
      }
    }
    for (var chunk : world.getLoadedChunks()) {
      blocks.reconcile(chunk);
    }
  }

  /** What holds {@code block}. */
  Optional<Deployment> holding(Block block) {
    return book.at(block.getWorld().getName(), GearRuntime.cell(block));
  }

  /** Builds {@code gear}, which {@code player} holds, out of {@code pieces}. */
  void build(Player player, Gear gear, List<Piece> pieces) {
    var id = gear.serial().orElseThrow();
    if (!loaded) {
      runtime.refuse(player, SkygearCopy.refusedNotReady());
      return;
    }
    if (book.standing(id).isPresent()) {
      // A crash can restore an inventory from before the item was used.
      take(player, id);
      GearRuntime.tell(player, SkygearCopy.refusedAlreadyBuilt());
      return;
    }
    if (!busy.add(id)) {
      return;
    }
    var world = player.getWorld();
    var built =
        new Deployment(
            id,
            gear.kind(),
            player.getUniqueId(),
            new Deployment.Site(world.getName(), world.getUID(), pieces));
    var _ =
        store
            .keep(new Kept(built, true))
            .whenCompleteAsync(
                (_, failure) -> {
                  busy.remove(id);
                  if (failure == null) {
                    finish(player, built);
                  } else {
                    runtime.report(failure);
                    GearRuntime.tell(player, SkygearCopy.refusedStorage());
                  }
                },
                runtime.scheduler().mainThread());
  }

  /** The record is saved; now the world may change, if nothing else did meanwhile. */
  private void finish(Player player, Deployment built) {
    var possible =
        player.isOnline()
            && runtime.works(player)
            && player.getWorld().getName().equals(built.site().world())
            && items.find(player.getInventory(), built.id()).isPresent()
            && blocks.free(player.getWorld(), built.site().pieces())
            && ventProblem(built).isEmpty();
    if (!possible) {
      book.forget(built.id());
      var _ = store.forget(built.id()).whenComplete((_, e) -> runtime.report(e));
      return;
    }
    take(player, built.id());
    handedBack.remove(built.id());
    book.stand(built);
    blocks.place(player.getWorld(), built);
  }

  private Optional<DeploymentBook.VentProblem> ventProblem(Deployment built) {
    return built.kind() == GearKind.UPDRAFT_VENT
        ? book.ventProblem(
            runtime.config().building().vents(), built.owner(), built.site().world(), built.first())
        : Optional.empty();
  }

  private void take(Player player, UUID id) {
    var inventory = player.getInventory();
    items.find(inventory, id).ifPresent(slot -> GearItems.takeOne(inventory, slot));
  }

  /** {@code player}, who is allowed to, takes {@code built} down. */
  void takeDown(Player player, Deployment built) {
    if (blocks.occupied(built)) {
      runtime.refuse(player, SkygearCopy.refusedOccupied());
      return;
    }
    if (!busy.add(built.id())) {
      return;
    }
    var _ =
        store
            .keep(new Kept(built, false))
            .whenCompleteAsync(
                (_, failure) -> {
                  busy.remove(built.id());
                  if (failure != null) {
                    runtime.report(failure);
                    GearRuntime.tell(player, SkygearCopy.refusedStorage());
                    return;
                  }
                  rollUp(player, built);
                },
                runtime.scheduler().mainThread());
  }

  /** The record says it is owed; now the blocks may go, if nobody stepped on them meanwhile. */
  private void rollUp(Player player, Deployment built) {
    if (book.standing(built.id()).isEmpty()) {
      return;
    }
    if (blocks.occupied(built)) {
      runtime.refuse(player, SkygearCopy.refusedOccupied());
      // If this fails, the next start takes the blocks away and the owner still gets the item.
      var _ = store.keep(new Kept(built, true)).whenComplete((_, e) -> runtime.report(e));
      return;
    }
    book.owe(built);
    blocks.clear(built);
    runtime.bar(player, SkygearCopy.doneRolledUp());
    deliver();
  }

  /** Hands over every item that waits for its owner, when they are here and have room. */
  void deliver() {
    for (var owner : book.creditors()) {
      var player = runtime.server().getPlayer(owner);
      if (player != null && runtime.works(player)) {
        book.owedTo(owner).forEach(built -> deliver(player, built));
      }
    }
  }

  private void deliver(Player player, Deployment built) {
    if (busy.contains(built.id())) {
      return;
    }
    var inventory = player.getInventory();
    if (items.find(inventory, built.id()).isEmpty()) {
      if (inventory.firstEmpty() < 0) {
        if (told.add(built.id())) {
          GearRuntime.tell(player, SkygearCopy.doneMakeRoom(name(built)));
        }
        return;
      }
      inventory.addItem(items.create(new Gear(built.kind(), Optional.of(built.id()))));
      if (told.remove(built.id())) {
        GearRuntime.tell(player, SkygearCopy.doneReturned(name(built)));
      }
    }
    book.forget(built.id());
    handedBack.put(built.id(), player.getUniqueId());
  }

  private String name(Deployment built) {
    return items.plainName(built.kind());
  }

  /** The server saves {@code player} right after this. */
  void left(Player player) {
    var given =
        handedBack.entrySet().stream()
            .filter(entry -> entry.getValue().equals(player.getUniqueId()))
            .map(Map.Entry::getKey)
            .toList();
    for (var id : given) {
      handedBack.remove(id);
      var _ = store.forget(id).whenComplete((_, e) -> runtime.report(e));
    }
  }

  /** Removes everything {@code player} built; the store forgets it with the player. */
  CompletableFuture<Void> reset(UUID player) {
    return CompletableFuture.runAsync(
        () -> {
          for (var built : book.of(player)) {
            book.forget(built.id());
            blocks.clear(built);
          }
          book.owedTo(player).forEach(built -> book.forget(built.id()));
          handedBack.values().removeIf(player::equals);
        },
        runtime.scheduler().mainThread());
  }
}
