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

  private final VoiceStore store;
  private final Consumer<Throwable> onWriteFailure;
  private final Map<UUID, VoicePreference> preferences = new ConcurrentHashMap<>();
  private volatile boolean ready;

  public VoicePreferenceService(VoiceStore store, Consumer<Throwable> onWriteFailure) {
    this.store = store;
    this.onWriteFailure = onWriteFailure;
  }

  public CompletableFuture<Void> load() {
    return store
        .loadAll()
        .thenAccept(loaded -> {
          loaded.forEach(preferences::putIfAbsent);
          ready = true;
        });
  }

  public boolean ready() {
    return ready;
  }

  /** {@code player}'s current preference, or {@link VoicePreference#DEFAULT} when unset. */
  public VoicePreference preference(UUID player) {
    return preferences.getOrDefault(player, VoicePreference.DEFAULT);
  }

  /** Persists {@code player}'s audience choice and updates the cache. */
  public CompletableFuture<Result<VoiceAudience, String>> setAudience(
      UUID player, VoiceAudience audience) {
    if (!ready) {
      return CompletableFuture.completedFuture(Result.err(VoiceCopy.settingsLoading()));
    }
    var updated =
        preferences.compute(
            player,
            (ignored, current) ->
                (current == null ? VoicePreference.DEFAULT : current).withAudience(audience));
    return store
        .save(player, updated)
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
        preferences.compute(
            player,
            (ignored, current) -> {
              var existing = current == null ? VoicePreference.DEFAULT : current;
              if (existing.noticeSeen()) {
                return existing;
              }
              first.set(true);
              return existing.withNoticeSeen();
            });
    if (first.get()) {
      var _ =
          store
              .save(player, updated)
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
    preferences.remove(player);
    return store.delete(player);
  }
}
