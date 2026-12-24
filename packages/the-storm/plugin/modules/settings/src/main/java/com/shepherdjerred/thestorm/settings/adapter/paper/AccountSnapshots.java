package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountHttp;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountWire;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BooleanSupplier;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Coalesces and serializes snapshots for each player, including across a reconnect. */
final class AccountSnapshots {

  private static final Duration RECONCILE = Duration.ofSeconds(20);
  private static final Duration FINAL_RETRY = Duration.ofMinutes(2);
  private static final Duration SCAN = Duration.ofSeconds(1);
  private final Map<UUID, Entry> sessions = new HashMap<>();
  private final ModuleContext context;
  private final AccountPlayerSettings settings;
  private final AccountHttp http;
  private final BooleanSupplier enabled;
  private final DependencyHealth health;
  private final Cancellable scan;
  private boolean closed;

  private static final class Entry {
    private long generation;
    private @Nullable Player player;
    private AccountWire.@Nullable Snapshot sent;
    private @Nullable CompletableFuture<AccountWire.Snapshot> leaving;
    private Instant forgetAt = Instant.MAX;
    private Instant due = Instant.MIN;
    private boolean sending;
  }

  private record Refresh(UUID id, Entry entry, long generation) {
    boolean current() {
      return entry.generation == generation;
    }
  }

  AccountSnapshots(
      ModuleContext context,
      AccountPlayerSettings settings,
      AccountHttp http,
      BooleanSupplier enabled) {
    this.context = context;
    this.settings = settings;
    this.http = http;
    this.enabled = enabled;
    this.health =
        DependencyHealth.of(
            context,
            DependencyHealth.Dependency.STORM_ACCOUNT_SYNC,
            DependencyHealth.Tolerance.TRANSIENT);
    this.scan = context.scheduler().repeatOnMainThread(SCAN, SCAN, this::scan);
  }

  void joined(Player player) {
    var entry = sessions.computeIfAbsent(player.getUniqueId(), _ -> new Entry());
    entry.generation++;
    entry.player = player;
    entry.leaving = null;
    entry.forgetAt = Instant.MAX;
    entry.sent = null;
    entry.due = Instant.MIN;
  }

  void quit(Player player) {
    var entry = sessions.get(player.getUniqueId());
    if (entry == null) return;
    entry.generation++;
    entry.player = null;
    entry.forgetAt = context.time().instant().plus(FINAL_RETRY);
    entry.due = Instant.MIN;
    if (!lastSnapshotNeeded(entry)) {
      sessions.remove(player.getUniqueId(), entry);
      return;
    }
    var subject = settings.subject(player);
    // Await the writer queue so a direct command committed just before logout is included.
    entry.leaving =
        context
            .database()
            .read(_ -> true)
            .thenComposeAsync(_ -> settings.snapshot(subject), context.scheduler().mainThread());
  }

  private boolean lastSnapshotNeeded(Entry entry) {
    return entry.sending || enabled.getAsBoolean();
  }

  void changed(UUID player) {
    var entry = sessions.get(player);
    if (entry != null) entry.due = Instant.MIN;
  }

  private void scan() {
    var now = context.time().instant();
    sessions.values().removeIf(entry -> !entry.sending && !now.isBefore(entry.forgetAt));
    if (!enabled.getAsBoolean()) return;
    sessions.entrySet().stream()
        .filter(row ->
            !row.getValue().sending
                && (row.getValue().player != null || row.getValue().leaving != null)
                && !now.isBefore(row.getValue().due))
        .sorted(Comparator.comparing(row -> row.getValue().due))
        .limit(4)
        .forEach(row -> refresh(row.getKey(), row.getValue(), now));
  }

  private void refresh(UUID id, Entry entry, Instant now) {
    var player = entry.player;
    var departure = entry.leaving;
    var read = player == null ? departure : settings.snapshot(settings.subject(player));
    if (read == null) return;
    entry.sending = true;
    entry.due = now.plus(RECONCILE);
    var refresh = new Refresh(id, entry, entry.generation);
    var mainThread = context.scheduler().mainThread();
    var _ =
        read.thenComposeAsync(snapshot -> publish(refresh, snapshot), mainThread)
            .whenCompleteAsync(
                (snapshot, failure) -> finish(refresh, snapshot, failure), mainThread);
  }

  private CompletableFuture<AccountWire.@Nullable Snapshot> publish(
      Refresh refresh, AccountWire.Snapshot snapshot) {
    if (closed
        || !refresh.current()
        || !enabled.getAsBoolean()
        || snapshot.equals(refresh.entry().sent)) {
      return CompletableFuture.completedFuture(null);
    }
    return http.snapshot(refresh.id(), snapshot).thenApply(_ -> snapshot);
  }

  private void finish(
      Refresh refresh, AccountWire.@Nullable Snapshot snapshot, @Nullable Throwable failure) {
    var entry = refresh.entry();
    entry.sending = false;
    if (closed) return;
    if (refresh.current() && entry.player == null && failure == null) {
      sessions.remove(refresh.id(), entry);
    } else if (refresh.current() && snapshot != null) {
      entry.sent = snapshot;
    }
    if (failure != null) {
      health.failed("player settings on the website are out of date", failure);
    } else if (snapshot != null) {
      health.succeeded();
    }
  }

  void close() {
    closed = true;
    scan.cancel();
    sessions.clear();
  }
}
