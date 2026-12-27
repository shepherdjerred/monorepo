package com.shepherdjerred.thestorm.voice.app;

import com.shepherdjerred.thestorm.voice.domain.VoicePreference;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Persistent storage for per-player voice chat preferences. */
public interface VoiceStore {

  CompletableFuture<Map<UUID, VoicePreference>> loadAll();

  CompletableFuture<Void> save(UUID player, VoicePreference preference);

  CompletableFuture<Void> delete(UUID player);
}
