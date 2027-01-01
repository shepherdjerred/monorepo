package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.arena.ArenaDefinition;
import com.shepherdjerred.thestorm.arena.domain.geometry.ChunkPos;
import com.shepherdjerred.thestorm.arena.domain.geometry.Cuboid;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.World;

/** Asynchronously preloads and pins an arena's chunks until cancelled or released. */
final class ArenaPreloader {

  private final String id;
  private final Cuboid region;
  private final World world;
  private final PaperContext context;
  private final ChunkKeeper chunks;
  private final List<ChunkPos> heldChunks = new ArrayList<>();
  private boolean preloading;
  private boolean chunksReady;
  private boolean preloadFailed;
  private int preloadGeneration;
  private CompletableFuture<Void> preloadCompletion = CompletableFuture.completedFuture(null);

  record Site(String id, Cuboid region) {}

  ArenaPreloader(ArenaDefinition arena, World world, PaperContext context, ChunkKeeper chunks) {
    this(new Site(arena.id(), arena.region()), world, context, chunks);
  }

  ArenaPreloader(Site site, World world, PaperContext context, ChunkKeeper chunks) {
    this.id = site.id();
    this.region = site.region();
    this.world = world;
    this.context = context;
    this.chunks = chunks;
  }

  void preload(boolean prepared) {
    if (preloading || chunksReady || preloadFailed || prepared) {
      return;
    }
    preloading = true;
    preloadCompletion = new CompletableFuture<>();
    var generation = ++preloadGeneration;
    var loads =
        region.chunks().stream()
            .map(chunk ->
                world
                    .getChunkAtAsync(chunk.x(), chunk.z(), false)
                    .thenAccept(loaded -> {
                      if (generation != preloadGeneration) {
                        return;
                      }
                      if (loaded == null || !world.isChunkLoaded(chunk.x(), chunk.z())) {
                        throw new IllegalStateException("arena chunk " + chunk + " is unavailable");
                      }
                      chunks.keep(world, List.of(chunk));
                      heldChunks.add(chunk);
                    }))
            .toArray(CompletableFuture[]::new);
    var _ =
        CompletableFuture.allOf(loads)
            .whenCompleteAsync(
                (ignored, failure) -> {
                  if (generation != preloadGeneration) {
                    return;
                  }
                  preloading = false;
                  if (failure != null) {
                    context.logger().error("Could not preload arena {}", id, failure);
                    preloadFailed = true;
                    releaseChunks();
                    preloadCompletion.completeExceptionally(failure);
                  } else {
                    chunksReady = true;
                    preloadCompletion.complete(null);
                  }
                },
                context.mainThread());
  }

  CompletableFuture<Void> startupPreload(boolean prepared) {
    preload(prepared);
    return preloadCompletion;
  }

  boolean chunksReady() {
    return chunksReady;
  }

  boolean preloadFailed() {
    return preloadFailed;
  }

  void cancel() {
    preloadGeneration++;
    if (!preloadCompletion.isDone()) {
      preloadCompletion.completeExceptionally(
          new IllegalStateException("arena " + id + " preload cancelled"));
    }
    preloading = false;
    preloadFailed = false;
    chunksReady = false;
    releaseChunks();
  }

  private void releaseChunks() {
    for (var chunk : heldChunks) {
      chunks.release(world, List.of(chunk));
    }
    heldChunks.clear();
  }
}
