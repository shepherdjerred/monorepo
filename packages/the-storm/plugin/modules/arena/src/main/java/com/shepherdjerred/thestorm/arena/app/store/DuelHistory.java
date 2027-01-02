package com.shepherdjerred.thestorm.arena.app.store;

import com.shepherdjerred.thestorm.arena.app.DuelResults;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelReport;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

public interface DuelHistory extends DuelResults {
  CompletableFuture<Boolean> record(UUID id, DuelReport report);

  CompletableFuture<List<DuelReport>> visible(UUID viewer, boolean includePrivate);
}
