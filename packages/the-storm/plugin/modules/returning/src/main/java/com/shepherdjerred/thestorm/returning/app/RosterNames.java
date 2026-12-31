package com.shepherdjerred.thestorm.returning.app;

import com.shepherdjerred.thestorm.returning.domain.LegacyRoster;
import java.util.List;
import java.util.concurrent.CompletableFuture;

/** {@link LegacyNameRead} over the roster already held in memory. */
public final class RosterNames implements LegacyNameRead {

  private final List<RecordedName> names;

  public RosterNames(LegacyRoster roster) {
    this.names =
        roster.profiles().stream()
            .map(profile -> new RecordedName(profile.uuid(), profile.name(), null))
            .toList();
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return CompletableFuture.completedFuture(names);
  }
}
