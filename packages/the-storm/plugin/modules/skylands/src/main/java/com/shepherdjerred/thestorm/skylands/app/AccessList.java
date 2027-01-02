package com.shepherdjerred.thestorm.skylands.app;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsAccess;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import net.kyori.adventure.text.Component;

/**
 * The last access list read. Until one has been read nobody may enter, and nobody already inside is
 * moved. A later failed read keeps the last list.
 */
public final class AccessList implements WorldEntry.Rule {
  private final AtomicReference<Optional<SkylandsAccess>> current =
      new AtomicReference<>(Optional.empty());

  public void update(SkylandsAccess access) {
    current.set(Optional.of(access));
  }

  @Override
  public Optional<WorldEntry.Refusal> refusal(String player) {
    var access = current.get();
    if (access.isPresent() && access.orElseThrow().admits(player)) return Optional.empty();
    return Optional.of(
        new WorldEntry.Refusal(Component.text(SkylandsCopy.entryRebuilding()), access.isPresent()));
  }

  @Override
  public boolean open() {
    return current.get().filter(SkylandsAccess::open).isPresent();
  }
}
