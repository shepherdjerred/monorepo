package com.shepherdjerred.thestorm.towns.adapter.paper;

import static java.util.Objects.requireNonNull;
import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/** The {@code /lock info} line: who owns a lock, who may open it, and how it behaves. */
final class LockInfo {

  private LockInfo() {}

  static String describe(Lock lock, Map<UUID, String> names, boolean claimRuns) {
    Function<UUID, String> nameOf = id -> requireNonNull(names.get(id), "a name for " + id);
    var trusted =
        lock.trusted().isEmpty()
            ? TownsCopy.lockInfoTrustedNone()
            : lock.trusted().entrySet().stream()
                .map(entry ->
                    TownsCopy.lockInfoTrustedEntry(
                        nameOf.apply(entry.getKey()),
                        entry.getValue().name().toLowerCase(java.util.Locale.ROOT)))
                .sorted()
                .collect(joining(", "));
    return TownsCopy.lockInfoSummary(
        lock.owners().stream().map(nameOf).sorted().collect(joining(", ")),
        lock.blocks().size() == 2 ? TownsCopy.lockInfoBothHalves() : "",
        lock.options().sharedWithTown()
            ? TownsCopy.lockInfoSharedWithTown()
            : TownsCopy.lockInfoNotSharedWithTown(),
        lock.options().sharedWithFriends()
            ? TownsCopy.lockInfoSharedWithFriends()
            : TownsCopy.lockInfoNotSharedWithFriends(),
        trusted,
        redstone(lock, claimRuns),
        lock.options().type().name().toLowerCase(java.util.Locale.ROOT));
  }

  private static String redstone(Lock lock, boolean claimRuns) {
    if (lock.options().redstone()) {
      return TownsCopy.lockInfoRedstoneAllowed();
    }
    return claimRuns ? TownsCopy.lockInfoRedstonePrivate() : TownsCopy.lockInfoRedstoneBlocked();
  }
}
