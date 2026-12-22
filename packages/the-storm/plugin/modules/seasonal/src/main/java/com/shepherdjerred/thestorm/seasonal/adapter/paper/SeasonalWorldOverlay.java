package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.seasonal.domain.WorldOverlaySpec;
import io.papermc.paper.registry.RegistryAccess;
import io.papermc.paper.registry.RegistryKey;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.block.Biome;
import org.bukkit.block.data.BlockData;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Chunk-budgeted, crash-safe seasonal world overlay controller (e.g. Spawn winter snow + biome
 * shift Dec 21 – Jan 24 with automatic thaw Jan 25, and festive props Dec 21 – Jan 4).
 */
final class SeasonalWorldOverlay implements Listener {

  private static final int CHUNKS_PER_TICK = 4;

  private final SeasonalRuntime runtime;
  private final ChunkTickets tickets;
  private final List<LoadedOverlay> overlays;
  private final Deque<ChunkWork> queue = new ArrayDeque<>();
  private final Set<ChunkWork> queued = new HashSet<>();
  private @Nullable Cancellable pump;
  private boolean stopped;

  record ChunkKey(int x, int z) {}

  private record ChunkWork(LoadedOverlay overlay, ChunkKey chunk, boolean apply) {}

  private record Marker(NamespacedKey key, NamespacedKey biomeBackupKey, String appliedValue) {}

  private record BlockPos(int x, int y, int z) {}

  private record BlockChange(BlockPos pos, BlockData original, BlockData overlay) {}

  private record YRange(int min, int max) {}

  private record BiomePair(Biome original, Biome overlay) {}

  private record BiomeChange(int x, int z, YRange y, BiomePair biomes) {}

  private record ChunkEdits(List<BlockChange> blocks, List<BiomeChange> biomes) {}

  private record LoadedOverlay(
      WorldOverlaySpec spec, World world, Marker marker, Map<ChunkKey, ChunkEdits> chunks) {}

  private static final class ReconcileTally {
    int loadedQueued;
    int asyncLoads;
    boolean anyApplied;
    boolean anyRestored;
  }

  private SeasonalWorldOverlay(
      SeasonalRuntime runtime, ChunkTickets tickets, List<LoadedOverlay> overlays) {
    this.runtime = runtime;
    this.tickets = tickets;
    this.overlays = List.copyOf(overlays);
  }

  static SeasonalWorldOverlay create(
      SeasonalRuntime runtime, ChunkTickets tickets, List<WorldOverlaySpec> specs) {
    var biomeRegistry = RegistryAccess.registryAccess().getRegistry(RegistryKey.BIOME);
    var loaded = specs.stream().map(spec -> loadOverlay(runtime, biomeRegistry, spec)).toList();
    return new SeasonalWorldOverlay(runtime, tickets, loaded);
  }

  private static LoadedOverlay loadOverlay(
      SeasonalRuntime runtime, Registry<Biome> biomeRegistry, WorldOverlaySpec spec) {
    var plugin = runtime.plugin();
    var server = plugin.getServer();
    var world = server.getWorld(spec.world());
    if (world == null) {
      throw new IllegalStateException(
          "Seasonal overlay " + spec.id() + " references unloaded world: " + spec.world());
    }
    var blockPalette = spec.palette().stream().map(server::createBlockData).toList();
    var biomePalette =
        spec.biomePalette().stream().map(name -> resolveBiome(biomeRegistry, name)).toList();
    var byChunk = new HashMap<ChunkKey, ChunkEdits>();
    for (var delta : spec.blocks()) {
      var key = new ChunkKey(delta.x() >> 4, delta.z() >> 4);
      byChunk
          .computeIfAbsent(key, _ -> new ChunkEdits(new ArrayList<>(), new ArrayList<>()))
          .blocks()
          .add(
              new BlockChange(
                  new BlockPos(delta.x(), delta.y(), delta.z()),
                  blockPalette.get(delta.original()),
                  blockPalette.get(delta.overlay())));
    }
    for (var col : spec.biomes()) {
      var key = new ChunkKey(col.x() >> 4, col.z() >> 4);
      byChunk
          .computeIfAbsent(key, _ -> new ChunkEdits(new ArrayList<>(), new ArrayList<>()))
          .biomes()
          .add(
              new BiomeChange(
                  col.x(),
                  col.z(),
                  new YRange(col.minY(), col.maxY()),
                  new BiomePair(
                      biomePalette.get(col.original()), biomePalette.get(col.overlay()))));
    }
    var markerId = "seasonal_overlay_" + spec.id().replace('-', '_');
    var marker =
        new Marker(
            new NamespacedKey(plugin, markerId),
            new NamespacedKey(plugin, markerId + "_biomes"),
            "applied:" + fingerprint(spec));
    return new LoadedOverlay(spec, world, marker, byChunk);
  }

  private static Biome resolveBiome(Registry<Biome> registry, String keyString) {
    var key = NamespacedKey.fromString(keyString);
    if (key == null) {
      throw new IllegalArgumentException("Invalid biome key: " + keyString);
    }
    var biome = registry.get(key);
    if (biome == null) {
      throw new IllegalArgumentException("Unknown biome key: " + keyString);
    }
    return biome;
  }

  private static boolean wantApplied(LoadedOverlay overlay, boolean live, java.time.LocalDate day) {
    return live && overlay.spec().enabled() && overlay.spec().activeOn(day);
  }

  /** Reconciles all currently loaded chunks for every overlay. */
  void reconcileLoaded() {
    if (stopped || overlays.isEmpty()) {
      return;
    }
    var today = runtime.today();
    var live = runtime.live().resolved() && runtime.live().live();
    for (var overlay : overlays) {
      var want = wantApplied(overlay, live, today);
      for (var chunkKey : overlay.chunks().keySet()) {
        if (overlay.world().isChunkLoaded(chunkKey.x(), chunkKey.z())) {
          enqueueIfNeeded(overlay, overlay.world().getChunkAt(chunkKey.x(), chunkKey.z()), want);
        }
      }
    }
    ensurePump();
  }

  /**
   * Reconciles all overlay chunks and returns a two-token status line matching {@code
   * storm-seasonal-world.ts}: {@code SEASONAL_WORLD <UNCHANGED|PLACED|RESTORED|DEFERRED|PAUSED>}.
   */
  String reconcileCommand() {
    runtime.live().refresh();
    if (stopped || overlays.isEmpty()) {
      return "SEASONAL_WORLD UNCHANGED";
    }
    if (!runtime.live().resolved()
        || !runtime.live().live()
        || overlays.stream().noneMatch(overlay -> overlay.spec().enabled())) {
      return "SEASONAL_WORLD PAUSED";
    }
    var today = runtime.today();
    var tally = new ReconcileTally();
    for (var overlay : overlays) {
      reconcileOverlay(overlay, wantApplied(overlay, true, today), tally);
    }
    ensurePump();
    return formatStatus(tally);
  }

  private void reconcileOverlay(LoadedOverlay overlay, boolean wantApplied, ReconcileTally tally) {
    for (var chunkKey : overlay.chunks().keySet()) {
      if (overlay.world().isChunkLoaded(chunkKey.x(), chunkKey.z())) {
        var chunk = overlay.world().getChunkAt(chunkKey.x(), chunkKey.z());
        if (enqueueIfNeeded(overlay, chunk, wantApplied)) {
          tally.loadedQueued++;
          if (wantApplied) {
            tally.anyApplied = true;
          } else {
            tally.anyRestored = true;
          }
        }
      } else {
        tally.asyncLoads++;
        loadAndApplyAsync(overlay, chunkKey, wantApplied);
      }
    }
  }

  private void loadAndApplyAsync(LoadedOverlay overlay, ChunkKey chunkKey, boolean wantApplied) {
    var world = overlay.world();
    var _ =
        world
            .getChunkAtAsync(chunkKey.x(), chunkKey.z(), false)
            .thenAcceptAsync(
                chunk -> {
                  if (stopped || chunk == null) {
                    return;
                  }
                  tickets.hold(world, chunkKey.x(), chunkKey.z());
                  try {
                    if (needsChange(overlay, chunk, wantApplied)) {
                      applyChunk(overlay, chunk, wantApplied);
                    }
                  } finally {
                    tickets.release(world, chunkKey.x(), chunkKey.z());
                  }
                },
                runtime.scheduler().mainThread());
  }

  private static String formatStatus(ReconcileTally tally) {
    if (tally.loadedQueued == 0 && tally.asyncLoads == 0) {
      return "SEASONAL_WORLD UNCHANGED";
    }
    if (tally.asyncLoads > 0) {
      return "SEASONAL_WORLD DEFERRED";
    }
    if (tally.anyApplied) {
      return "SEASONAL_WORLD PLACED";
    }
    return tally.anyRestored ? "SEASONAL_WORLD RESTORED" : "SEASONAL_WORLD UNCHANGED";
  }

  @EventHandler
  public void onChunkLoad(ChunkLoadEvent event) {
    if (stopped || overlays.isEmpty()) {
      return;
    }
    var chunk = event.getChunk();
    var worldName = chunk.getWorld().getName();
    var key = new ChunkKey(chunk.getX(), chunk.getZ());
    var today = runtime.today();
    var live = runtime.live().resolved() && runtime.live().live();
    for (var overlay : overlays) {
      if (overlay.world().getName().equals(worldName)
          && overlay.chunks().containsKey(key)
          && enqueueIfNeeded(overlay, chunk, wantApplied(overlay, live, today))) {
        ensurePump();
      }
    }
  }

  void stop() {
    stopped = true;
    if (pump != null) {
      pump.cancel();
      pump = null;
    }
    queue.clear();
    queued.clear();
  }

  private boolean enqueueIfNeeded(LoadedOverlay overlay, Chunk chunk, boolean wantApplied) {
    if (!needsChange(overlay, chunk, wantApplied)) {
      return false;
    }
    var work = new ChunkWork(overlay, new ChunkKey(chunk.getX(), chunk.getZ()), wantApplied);
    if (queued.add(work)) {
      queue.addLast(work);
      return true;
    }
    return false;
  }

  private static boolean needsChange(LoadedOverlay overlay, Chunk chunk, boolean wantApplied) {
    var current =
        chunk.getPersistentDataContainer().get(overlay.marker().key(), PersistentDataType.STRING);
    return wantApplied ? !overlay.marker().appliedValue().equals(current) : current != null;
  }

  private void ensurePump() {
    if (stopped || pump != null || queue.isEmpty()) {
      return;
    }
    pump =
        runtime
            .scheduler()
            .repeatOnMainThread(Duration.ofMillis(50), Duration.ofMillis(50), this::drainBatch);
  }

  private void drainBatch() {
    int processed = 0;
    while (processed < CHUNKS_PER_TICK && !queue.isEmpty()) {
      var work = queue.pollFirst();
      queued.remove(work);
      if (work != null && processOne(work)) {
        processed++;
      }
    }
    if (queue.isEmpty() && pump != null) {
      pump.cancel();
      pump = null;
    }
  }

  private boolean processOne(ChunkWork work) {
    var world = work.overlay().world();
    if (!world.isChunkLoaded(work.chunk().x(), work.chunk().z())) {
      return false;
    }
    var chunk = world.getChunkAt(work.chunk().x(), work.chunk().z());
    if (!needsChange(work.overlay(), chunk, work.apply())) {
      return false;
    }
    applyChunk(work.overlay(), chunk, work.apply());
    return true;
  }

  private void applyChunk(LoadedOverlay overlay, Chunk chunk, boolean apply) {
    var edits = overlay.chunks().get(new ChunkKey(chunk.getX(), chunk.getZ()));
    if (edits == null) {
      return;
    }
    var pdc = chunk.getPersistentDataContainer();
    if (apply) {
      backupAndApplyBiomes(overlay, pdc, edits.biomes());
      applyBlocks(chunk, edits.blocks(), true);
      pdc.set(overlay.marker().key(), PersistentDataType.STRING, overlay.marker().appliedValue());
      return;
    }
    restoreBiomes(overlay, pdc, edits.biomes());
    applyBlocks(chunk, edits.blocks(), false);
    if (overlay.spec().thawNaturalSnow()) {
      thawChunk(overlay, chunk);
    }
    pdc.remove(overlay.marker().biomeBackupKey());
    pdc.remove(overlay.marker().key());
  }

  private static void backupAndApplyBiomes(
      LoadedOverlay overlay,
      org.bukkit.persistence.PersistentDataContainer pdc,
      List<BiomeChange> biomes) {
    if (biomes.isEmpty()) {
      return;
    }
    var world = overlay.world();
    if (!pdc.has(overlay.marker().biomeBackupKey(), PersistentDataType.STRING)) {
      var saved = new ArrayList<String>(biomes.size());
      for (var col : biomes) {
        saved.add(world.getBiome(col.x(), col.y().min(), col.z()).getKey().asString());
      }
      pdc.set(
          overlay.marker().biomeBackupKey(), PersistentDataType.STRING, String.join(",", saved));
    }
    for (var col : biomes) {
      for (int y = col.y().min(); y <= col.y().max(); y += 4) {
        world.setBiome(col.x(), y, col.z(), col.biomes().overlay());
      }
    }
  }

  private static void restoreBiomes(
      LoadedOverlay overlay,
      org.bukkit.persistence.PersistentDataContainer pdc,
      List<BiomeChange> biomes) {
    if (biomes.isEmpty()) {
      return;
    }
    var world = overlay.world();
    var registry = RegistryAccess.registryAccess().getRegistry(RegistryKey.BIOME);
    var raw = pdc.get(overlay.marker().biomeBackupKey(), PersistentDataType.STRING);
    var saved = raw == null || raw.isEmpty() ? new String[0] : raw.split(",");
    for (int i = 0; i < biomes.size(); i++) {
      var col = biomes.get(i);
      var original = col.biomes().original();
      var target = i < saved.length ? resolveOrFallback(registry, saved[i], original) : original;
      for (int y = col.y().min(); y <= col.y().max(); y += 4) {
        world.setBiome(col.x(), y, col.z(), target);
      }
    }
  }

  private static Biome resolveOrFallback(
      Registry<Biome> registry, String keyString, Biome fallback) {
    var key = NamespacedKey.fromString(keyString);
    if (key == null) {
      return fallback;
    }
    var found = registry.get(key);
    return found == null ? fallback : found;
  }

  private static void applyBlocks(Chunk chunk, List<BlockChange> blocks, boolean apply) {
    for (var change : blocks) {
      var target = apply ? change.overlay() : change.original();
      var pos = change.pos();
      chunk.getBlock(pos.x() & 15, pos.y(), pos.z() & 15).setBlockData(target, false);
    }
  }

  private static void thawChunk(LoadedOverlay overlay, Chunk chunk) {
    var bounds = overlay.spec().bounds();
    int baseX = chunk.getX() << 4;
    int baseZ = chunk.getZ() << 4;
    int minX = Math.max(baseX, bounds.minX());
    int maxX = Math.min(baseX + 15, bounds.maxX());
    int minZ = Math.max(baseZ, bounds.minZ());
    int maxZ = Math.min(baseZ + 15, bounds.maxZ());
    for (int x = minX; x <= maxX; x++) {
      for (int z = minZ; z <= maxZ; z++) {
        thawColumn(overlay, chunk, x, z);
      }
    }
  }

  private static void thawColumn(LoadedOverlay overlay, Chunk chunk, int x, int z) {
    var bounds = overlay.spec().bounds();
    int topY = overlay.world().getHighestBlockYAt(x, z);
    int hi = Math.min(topY + 1, bounds.maxY());
    int lo = Math.max(topY - 2, bounds.minY());
    var air = Material.AIR.createBlockData();
    var water = Material.WATER.createBlockData();
    for (int y = hi; y >= lo; y--) {
      if (overlay.spec().isExcluded(x, y, z)) {
        continue;
      }
      var block = chunk.getBlock(x & 15, y, z & 15);
      if (block.getType() == Material.SNOW) {
        block.setBlockData(air, false);
      } else if (block.getType() == Material.ICE && y == topY) {
        block.setBlockData(water, false);
      }
    }
  }

  private static String fingerprint(WorldOverlaySpec spec) {
    try {
      var digest = MessageDigest.getInstance("SHA-256");
      var summary =
          spec.id()
              + ":"
              + spec.firstDay()
              + ":"
              + spec.lastDay()
              + ":"
              + spec.blocks().size()
              + ":"
              + spec.biomes().size();
      return HexFormat.of().formatHex(digest.digest(summary.getBytes(UTF_8))).substring(0, 16);
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException("SHA-256 is required by Java", impossible);
    }
  }
}
