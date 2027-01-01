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
import java.util.Comparator;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.IntFunction;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.block.Biome;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Chunk-budgeted, crash-safe seasonal world overlay controller (e.g. Spawn winter snow + biome
 * shift Dec 21 – Jan 24 with automatic thaw Jan 25, and festive props Dec 21 – Jan 4).
 */
final class SeasonalWorldOverlay implements Listener {

  private static final int CHUNKS_PER_TICK = 4;
  private static final String WINTER = "spawn-winter-snow";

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

  record BlockPos(int x, int y, int z) {}

  record BlockChange(BlockPos pos, BlockData original, BlockData overlay) {
    // The snow plan lists crops before their farmland. Change the soil first on both passes.
    static final Comparator<BlockChange> BOTTOM_UP = Comparator.comparingInt(b -> b.pos.y());

    private boolean eligible(Block block, boolean apply) {
      var expected = apply ? original : overlay;
      if (!block.getBlockData().equals(expected)) return false;
      var target = apply ? overlay : original;
      return overlay.getMaterial() != Material.SNOW
          || target.getMaterial().isAir()
          || target.isSupported(block);
    }
  }

  private record YRange(int min, int max) {}

  private record BiomeChange(int x, int z, YRange y, Biome overlay) {}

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
    if (WINTER.equals(spec.id())) {
      byChunk.values().forEach(edits -> edits.blocks().sort(BlockChange.BOTTOM_UP));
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
                  biomePalette.get(col.overlay())));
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
      applyBlocks(chunk, edits.blocks(), true, overlay.spec().id());
      pdc.set(overlay.marker().key(), PersistentDataType.STRING, overlay.marker().appliedValue());
      return;
    }
    restoreBiomes(overlay, pdc, edits.biomes());
    applyBlocks(chunk, edits.blocks(), false, overlay.spec().id());
    if (overlay.spec().thawNaturalSnow()) {
      thawChunk(overlay, chunk);
    }
    pdc.remove(overlay.marker().biomeBackupKey());
    pdc.remove(overlay.marker().key());
  }

  // Backups are positional per chunk. Old markers own only the prefix if a season ends
  // before an expanded plan visits this chunk. Never restore the untouched suffix.
  static List<String> biomeBackup(@Nullable String raw, int count, boolean current) {
    var saved = raw == null ? List.<String>of() : List.of(raw.split(",", -1));
    if (saved.size() > count
        || (current && saved.size() != count)
        || saved.stream().anyMatch(String::isBlank)) {
      throw new IllegalStateException("Invalid seasonal biome backup for " + count + " columns");
    }
    return saved;
  }

  static String extendBackup(@Nullable String raw, int count, IntFunction<String> sample) {
    var saved = new ArrayList<>(biomeBackup(raw, count, false));
    for (int i = saved.size(); i < count; i++) saved.add(sample.apply(i));
    return String.join(",", saved);
  }

  private static void backupAndApplyBiomes(
      LoadedOverlay overlay, PersistentDataContainer pdc, List<BiomeChange> biomes) {
    var world = overlay.world();
    var key = overlay.marker().biomeBackupKey();
    var raw = pdc.get(key, PersistentDataType.STRING);
    var saved =
        extendBackup(
            raw,
            biomes.size(),
            i -> {
              var col = biomes.get(i);
              return world.getBiome(col.x(), col.y().min(), col.z()).getKey().asString();
            });
    if (!saved.isEmpty() && !saved.equals(raw)) pdc.set(key, PersistentDataType.STRING, saved);
    for (var col : biomes) {
      for (int y = col.y().min(); y <= col.y().max(); y += 4) {
        world.setBiome(col.x(), y, col.z(), col.overlay());
      }
    }
  }

  private static void restoreBiomes(
      LoadedOverlay overlay, PersistentDataContainer pdc, List<BiomeChange> biomes) {
    var world = overlay.world();
    var registry = RegistryAccess.registryAccess().getRegistry(RegistryKey.BIOME);
    var raw = pdc.get(overlay.marker().biomeBackupKey(), PersistentDataType.STRING);
    var marker = overlay.marker();
    var current = marker.appliedValue().equals(pdc.get(marker.key(), PersistentDataType.STRING));
    var saved =
        biomeBackup(raw, biomes.size(), current).stream()
            .map(name -> resolveBiome(registry, name))
            .toList();
    for (int i = 0; i < saved.size(); i++) {
      var col = biomes.get(i);
      var target = saved.get(i);
      for (int y = col.y().min(); y <= col.y().max(); y += 4) {
        world.setBiome(col.x(), y, col.z(), target);
      }
    }
  }

  static void applyBlocks(Chunk chunk, List<BlockChange> blocks, boolean apply, String id) {
    for (var change : blocks) {
      var target = apply ? change.overlay() : change.original();
      var pos = change.pos();
      var block = chunk.getBlock(pos.x() & 15, pos.y(), pos.z() & 15);
      if (!WINTER.equals(id) || change.eligible(block, apply)) block.setBlockData(target, false);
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
