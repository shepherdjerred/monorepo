package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;

/**
 * Who may enter Skylands. Before it opens, the players the operator lists and nobody else. Once it
 * is open, everyone who has helped defeat each {@link EntryBoss}, listed or not.
 *
 * <p>Until the list and the kills have been read nobody may enter, and nobody already inside is
 * moved. A later failed read keeps the last list.
 */
public final class AccessList implements WorldEntry.Rule {
  private final AtomicReference<Optional<SkylandsAccess>> current =
      new AtomicReference<>(Optional.empty());
  private final BossKills kills;

  public AccessList(BossKills kills) {
    this.kills = kills;
  }

  public void update(SkylandsAccess access) {
    current.set(Optional.of(access));
  }

  @Override
  public Optional<WorldEntry.Refusal> refusal(WorldEntry.Visitor visitor) {
    var read = current.get();
    if (read.isEmpty()) return refuse(SkylandsCopy.entryRebuilding(), false);
    var access = read.orElseThrow();
    if (!access.open()) {
      return access.lists(visitor.name())
          ? Optional.empty()
          : refuse(SkylandsCopy.entryRebuilding(), true);
    }
    var missing = kills.missing(visitor.id());
    if (missing.isEmpty()) return refuse(SkylandsCopy.entryChecking(), false);
    var left = missing.orElseThrow();
    return left.isEmpty() ? Optional.empty() : refuse(toldTo(left), true);
  }

  private static String toldTo(Set<EntryBoss> left) {
    if (left.size() == EntryBoss.values().length) return SkylandsCopy.entryNeedsBoth();
    return left.contains(EntryBoss.WITHER)
        ? SkylandsCopy.entryNeedsWither()
        : SkylandsCopy.entryNeedsDragon();
  }

  private static Optional<WorldEntry.Refusal> refuse(String message, boolean settled) {
    return Optional.of(new WorldEntry.Refusal(Component.text(message), settled));
  }
}
