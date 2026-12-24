package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol.State;
import com.shepherdjerred.thestorm.seasonal.domain.FountainSeason;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** Reconciles Spawn Town on startup, a player joining, or an explicit Temporal console request. */
final class WinterVigilFountain {

  private final SeasonalRuntime runtime;
  private final FountainWorld site;
  private final FountainProtocol protocol;
  private final ChunkTickets tickets;
  private final List<FountainWorld.ChunkPosition> held = new ArrayList<>();
  private boolean loading;
  private boolean stopped;
  private @Nullable State lastReported;

  WinterVigilFountain(
      SeasonalRuntime runtime,
      FountainWorld site,
      FountainProtocol protocol,
      ChunkTickets tickets) {
    this.runtime = runtime;
    this.site = site;
    this.protocol = protocol;
    this.tickets = tickets;
  }

  String receipt() {
    runtime.live().refresh();
    return protocol.receipt(reconcile());
  }

  State reconcile() {
    var desired = desiredLantern();
    if (stopped || desired == null) {
      return State.PAUSED;
    }
    var world = site.world();
    if (!loading) {
      if (site.chunks().stream().allMatch(chunk -> world.isChunkLoaded(chunk.x(), chunk.z()))) {
        return apply(desired);
      }
      load();
    }
    return lastReported == State.DRIFT ? State.DRIFT : State.DEFERRED;
  }

  void stop() {
    stopped = true;
    release();
  }

  private @Nullable Boolean desiredLantern() {
    if (!FountainSeason.displaysLantern(runtime.config(), runtime.today())) {
      return false;
    }
    return runtime.live().resolved() ? runtime.live().live() : null;
  }

  private State apply(boolean lit) {
    var state = site.apply(lit);
    if (state == State.DRIFT && lastReported != state) {
      runtime.logger().warn("Winter Vigil fountain site differs from its reviewed block states");
    } else if (state == State.PLACED || state == State.RESTORED) {
      runtime.logger().info("Winter Vigil fountain reconciliation {}", state);
    }
    lastReported = state;
    return state;
  }

  private void load() {
    loading = true;
    var world = site.world();
    var loads =
        site.chunks().stream()
            .map(position ->
                world
                    .getChunkAtAsync(position.x(), position.z(), false)
                    .thenAccept(chunk -> {
                      // Paper completes chunk futures on the main thread. Hold each chunk until
                      // the entire prism is ready, even if neighbors finish in different ticks.
                      if (!stopped && chunk != null) {
                        tickets.hold(world, position.x(), position.z());
                        held.add(position);
                      }
                    }))
            .toArray(CompletableFuture[]::new);
    var _ =
        CompletableFuture.allOf(loads)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  loading = false;
                  try {
                    if (stopped) {
                      return;
                    }
                    if (failure != null) {
                      runtime
                          .logger()
                          .error("Could not load the Winter Vigil fountain chunks", failure);
                    } else if (held.size() == site.chunks().size()) {
                      var desired = desiredLantern();
                      if (desired != null) {
                        apply(desired);
                      }
                    } else if (lastReported != State.DRIFT) {
                      runtime.logger().warn("Winter Vigil fountain site has missing chunks");
                      lastReported = State.DRIFT;
                    }
                  } finally {
                    release();
                  }
                },
                runtime.scheduler().mainThread())
            .exceptionally(failure -> {
              runtime.logger().error("Could not reconcile the Winter Vigil fountain", failure);
              return null;
            });
  }

  private void release() {
    var world = site.world();
    held.forEach(position -> tickets.release(world, position.x(), position.z()));
    held.clear();
  }
}
