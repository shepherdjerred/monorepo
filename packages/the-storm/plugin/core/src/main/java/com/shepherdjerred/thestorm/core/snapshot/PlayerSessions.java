package com.shepherdjerred.thestorm.core.snapshot;

import java.util.EnumMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * Main-thread ownership of the player's inventory and flags, independent of their current world.
 * Read the authoritative state machines directly so pending saves, recovery and stalled cleanup
 * cannot diverge from a second set of membership flags.
 */
public final class PlayerSessions {
  public enum Mode {
    ARENA,
    RWF,
    CREATIVE
  }

  private final java.util.List<java.util.function.Consumer<UUID>> returns =
      new java.util.ArrayList<>();

  public void onReturn(java.util.function.Consumer<UUID> listener) {
    returns.add(listener);
  }

  public void returned(UUID player) {
    if (starting()) {
      pendingReturns.add(player);
      return;
    }
    if (!occupied(player)) returns.forEach(listener -> listener.accept(player));
  }

  private java.util.Set<UUID> conflicts = java.util.Set.of();
  private final java.util.Set<UUID> pendingReturns = new java.util.HashSet<>();
  private final java.util.List<java.util.function.BooleanSupplier> books =
      new java.util.ArrayList<>();
  private boolean loading;
  private final java.util.List<Runnable> ready = new java.util.ArrayList<>();

  /** After every module has migrated, check for historical competing survival bodies. */
  public void reconcile(com.shepherdjerred.thestorm.core.module.ModuleContext context) {
    var enabled =
        owners.keySet().stream()
            .map(mode ->
                switch (mode) {
                  case ARENA -> "arena";
                  case RWF -> "snd";
                  case CREATIVE -> "creative";
                })
            .toList();
    loading = true;
    var _ =
        context
            .database()
            .read(dsl -> {
              if (enabled.isEmpty()
                  && !dsl.fetchExists(
                      org.jooq.impl.DSL.table("sqlite_master"),
                      org.jooq.impl.DSL.field("name", String.class).eq("storm_snapshot_owner"))) {
                return java.util.Set.<UUID>of();
              }
              return dsl.select(org.jooq.impl.DSL.field("player", String.class))
                  .from(org.jooq.impl.DSL.table("storm_snapshot_owner"))
                  .where(org.jooq.impl.DSL.field("mode", String.class).notIn(enabled))
                  .fetchSet(row -> UUID.fromString(row.value1()));
            })
            .whenCompleteAsync(
                (found, failure) -> {
                  if (failure != null || found == null) {
                    context
                        .logger()
                        .error("Cannot reconcile player snapshot owners, retrying", failure);
                    var _ =
                        context
                            .scheduler()
                            .runOnMainThreadLater(
                                java.time.Duration.ofSeconds(5), () -> reconcile(context));
                    return;
                  }
                  conflicts = java.util.Set.copyOf(found);
                  if (!conflicts.isEmpty())
                    context
                        .logger()
                        .error(
                            "Conflicting or disabled player snapshot owners require reconciliation: {}",
                            conflicts);
                  loading = false;
                  flushReady();
                },
                context.scheduler().mainThread());
  }

  /**
   * Recovery must wait for all enabled games. Otherwise another game's startup freeze can veto a
   * restore teleport or potion change halfway through applying a survival body.
   */
  void registerBook(java.util.function.BooleanSupplier loaded) {
    books.add(loaded);
  }

  private boolean starting() {
    return loading || books.stream().anyMatch(book -> !book.getAsBoolean());
  }

  void whenReady(Runnable callback) {
    ready.add(callback);
    flushReady();
  }

  private void flushReady() {
    if (starting()) return;
    var callbacks = java.util.List.copyOf(ready);
    ready.clear();
    callbacks.forEach(Runnable::run);
    var players = java.util.Set.copyOf(pendingReturns);
    pendingReturns.clear();
    players.forEach(this::returned);
  }

  boolean unavailable(UUID id) {
    return starting() || conflicts.contains(id);
  }

  private final Map<Mode, Predicate<UUID>> owners = new EnumMap<>(Mode.class);

  private final Map<UUID, Long> revisions = new java.util.HashMap<>();
  private final java.util.Set<UUID> frozen = new java.util.HashSet<>();

  private final java.util.List<Predicate<UUID>> operations = new java.util.ArrayList<>();

  public void registerOperation(Predicate<UUID> busy) {
    operations.add(busy);
  }

  public boolean pending(UUID id) {
    return operations.stream().anyMatch(check -> check.test(id));
  }

  public long revision(UUID id) {
    return revisions.getOrDefault(id, 0L);
  }

  public void advance(UUID id) {
    revisions.merge(id, 1L, Long::sum);
  }

  private final java.util.List<Predicate<UUID>> freezes = new java.util.ArrayList<>();

  public void registerFreeze(Predicate<UUID> guard) {
    freezes.add(guard);
  }

  public boolean frozen(UUID id) {
    return unavailable(id)
        || frozen.contains(id)
        || freezes.stream().anyMatch(check -> check.test(id));
  }

  void freeze(UUID id) {
    frozen.add(id);
  }

  void thaw(UUID id) {
    frozen.remove(id);
  }

  public void register(Mode mode, Predicate<UUID> owns) {
    if (owners.putIfAbsent(mode, owns) != null) {
      throw new IllegalStateException("Duplicate player session owner " + mode);
    }
  }

  public boolean blocked(Mode requester, UUID player) {
    return unavailable(player)
        || owners.entrySet().stream()
            .anyMatch(entry -> entry.getKey() != requester && entry.getValue().test(player));
  }

  /** Reserve the player across synchronous inventory-close callbacks, then recheck admission. */
  Predicate<org.bukkit.entity.Player> admission(
      Mode mode, Predicate<UUID> owner, Predicate<UUID> pending) {
    var settling = new java.util.HashSet<UUID>();
    register(mode, id -> settling.contains(id) || owner.test(id));
    return player -> {
      var id = player.getUniqueId();
      if (occupied(id) || pending.test(id) || pending(id) || !PlayerStates.eligible(player))
        return false;
      advance(id);
      settling.add(id);
      try {
        return PlayerStates.settle(player)
            && !blocked(mode, id)
            && !pending.test(id)
            && !pending(id)
            && PlayerStates.eligible(player);
      } finally {
        settling.remove(id);
      }
    };
  }

  public boolean occupied(UUID player) {
    return unavailable(player) || owners.values().stream().anyMatch(owns -> owns.test(player));
  }
}
