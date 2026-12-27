package com.shepherdjerred.thestorm.voice.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.voice.domain.VoiceAudience;
import com.shepherdjerred.thestorm.voice.domain.VoiceCopy;
import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/**
 * In-memory, thread-safe cache of voice preferences backed by {@link VoiceStore}. Async audio
 * threads read from memory without blocking on storage.
 */
public final class VoicePreferenceService {

  private static final CompletableFuture<Void> COMPLETED = CompletableFuture.completedFuture(null);

  private record Entry(VoicePreference preference, CompletableFuture<Void> pendingWrite) {}

  private final VoiceStore store;
  private final Consumer<Throwable> onWriteFailure;
  private final Map<UUID, Entry> entries = new ConcurrentHashMap<>();
  private volatile boolean ready;

  public VoicePreferenceService(VoiceStore store, Consumer<Throwable> onWriteFailure) {
    this.store = store;
    this.onWriteFailure = onWriteFailure;
  }

  public CompletableFuture<Void> load() {
    return store
        .loadAll()
        .thenAccept(loaded -> {
          loaded.forEach((player, pref) -> entries.putIfAbsent(player, new Entry(pref, COMPLETED)));
          ready = true;
        });
  }

  public boolean ready() {
    return ready;
  }

  /** {@code player}'s current preference, or {@link VoicePreference#DEFAULT} when unset. */
  public VoicePreference preference(UUID player) {
    var entry = entries.get(player);
    return entry == null ? VoicePreference.DEFAULT : entry.preference();
  }

  /** Persists {@code player}'s audience choice and updates the cache in serialized write order. */
  public CompletableFuture<Result<VoiceAudience, String>> setAudience(
      UUID player, VoiceAudience audience) {
    if (!ready) {
      return CompletableFuture.completedFuture(Result.err(VoiceCopy.settingsLoading()));
    }
    var updated =
        entries.compute(
            player,
            (ignored, current) -> {
              var base = current == null ? VoicePreference.DEFAULT : current.preference();
              var next = base.withAudience(audience);
              var prior = current == null ? COMPLETED : current.pendingWrite();
              var write =
                  prior.handle((r, e) -> null).thenCompose(ignored2 -> store.save(player, next));
              return new Entry(next, write);
            });
    return updated
        .pendingWrite()
        .handle((ignored, failure) -> {
          if (failure != null) {
            onWriteFailure.accept(failure);
            return Result.<VoiceAudience, String>err(VoiceCopy.settingsSaveFailed());
          }
          return Result.<VoiceAudience, String>ok(audience);
        });
  }

  /**
   * Marks the one-time voice ground-rules notice as seen for {@code player}, returning true only on
   * the first transition from unseen to seen.
   */
  public boolean markNoticeSeenIfFirst(UUID player) {
    if (!ready) {
      return false;
    }
    var first = new AtomicBoolean();
    var updated =
        entries.compute(
            player,
            (ignored, current) -> {
              var base = current == null ? VoicePreference.DEFAULT : current.preference();
              if (base.noticeSeen()) {
                return current;
              }
              first.set(true);
              var next = base.withNoticeSeen();
              var prior = current == null ? COMPLETED : current.pendingWrite();
              var write =
                  prior.handle((r, e) -> null).thenCompose(ignored2 -> store.save(player, next));
              return new Entry(next, write);
            });
    if (first.get() && updated != null) {
      var _ =
          updated
              .pendingWrite()
              .whenComplete((ignored, failure) -> {
                if (failure != null) {
                  onWriteFailure.accept(failure);
                }
              });
    }
    return first.get();
  }

  /** Clears {@code player}'s stored voice preferences during an account reset. */
  public CompletableFuture<Void> resetPlayer(UUID player) {
    var updated =
        entries.compute(
            player,
            (ignored, current) -> {
              var prior = current == null ? COMPLETED : current.pendingWrite();
              var write =
                  prior.handle((r, e) -> null).thenCompose(ignored2 -> store.delete(player));
              return new Entry(VoicePreference.DEFAULT, write);
            });
    return updated.pendingWrite();
  }
}
