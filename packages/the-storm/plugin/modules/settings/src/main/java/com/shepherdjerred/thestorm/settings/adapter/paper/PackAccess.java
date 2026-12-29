package com.shepherdjerred.thestorm.settings.adapter.paper;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.bukkit.event.player.PlayerResourcePackStatusEvent.Status;
import org.jspecify.annotations.Nullable;

/** Session-only opt-in. Success for another pack or a past connection never enables glyphs. */
final class PackAccess {
  private enum State {
    OFFERED,
    REQUESTED,
    READY,
    FAILED
  }

  private final UUID pack;
  private final Map<UUID, State> states = new HashMap<>();

  PackAccess(UUID pack) {
    this.pack = pack;
  }

  static boolean bedrock(UUID player, @Nullable String brand) {
    return player.getMostSignificantBits() == 0L
        || (brand != null && brand.toLowerCase(Locale.ROOT).contains("geyser"));
  }

  boolean request(UUID viewer, boolean retry) {
    var state = states.get(viewer);
    if (state == State.READY || state == State.REQUESTED || (state == State.FAILED && !retry)) {
      return false;
    }
    states.put(viewer, State.REQUESTED);
    return true;
  }

  boolean offer(UUID viewer) {
    return states.putIfAbsent(viewer, State.OFFERED) == null;
  }

  /** True only on a transition to success or failure. */
  boolean update(UUID viewer, UUID id, Status status) {
    var before = states.get(viewer);
    if (!pack.equals(id) || before == null || before == State.FAILED || before == State.OFFERED) {
      return false;
    }
    var next =
        switch (status) {
          case ACCEPTED, DOWNLOADED -> before;
          case SUCCESSFULLY_LOADED -> State.READY;
          case DECLINED, FAILED_DOWNLOAD, FAILED_RELOAD, DISCARDED, INVALID_URL -> State.FAILED;
        };
    states.put(viewer, next);
    return next != before;
  }

  boolean ready(UUID viewer) {
    return states.get(viewer) == State.READY;
  }

  void forget(UUID viewer) {
    states.remove(viewer);
  }
}
