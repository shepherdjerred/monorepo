package com.shepherdjerred.thestorm.friends.app;

import com.shepherdjerred.thestorm.friends.domain.FriendChange;
import com.shepherdjerred.thestorm.friends.domain.FriendSettings;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable friends. Futures complete off the main thread. */
public interface FriendsStore {

  CompletableFuture<FriendsSnapshot> loadAll();

  /** Saves one accepted change. */
  CompletableFuture<Void> save(FriendChange change);

  CompletableFuture<Void> saveSettings(UUID player, FriendSettings settings);

  CompletableFuture<Void> saveSuggestion(Suggestion tip);
}
