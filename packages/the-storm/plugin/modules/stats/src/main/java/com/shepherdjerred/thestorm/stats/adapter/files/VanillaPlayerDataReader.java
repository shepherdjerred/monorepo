package com.shepherdjerred.thestorm.stats.adapter.files;

import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import com.shepherdjerred.thestorm.stats.domain.AdvancementClassifier;
import com.shepherdjerred.thestorm.stats.domain.AdvancementNamespace;
import com.shepherdjerred.thestorm.stats.domain.MinedBlocks;
import com.shepherdjerred.thestorm.stats.domain.ResourceGroups;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Material;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Reads vanilla Minecraft 26.3 saved player JSON files ({@code stats/<uuid>.json} and {@code
 * advancements/<uuid>.json}) on {@link ComputePool} with bounded file sizes.
 */
public final class VanillaPlayerDataReader implements VanillaPlayerData {

  public static final long MAX_FILE_BYTES = 4L * 1024L * 1024L;

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final String MINECRAFT_PREFIX = "minecraft:";

  private static final Set<String> ORE_KEYS =
      Set.of(
          "minecraft:coal_ore",
          "minecraft:deepslate_coal_ore",
          "minecraft:iron_ore",
          "minecraft:deepslate_iron_ore",
          "minecraft:copper_ore",
          "minecraft:deepslate_copper_ore",
          "minecraft:gold_ore",
          "minecraft:deepslate_gold_ore",
          "minecraft:redstone_ore",
          "minecraft:deepslate_redstone_ore",
          "minecraft:emerald_ore",
          "minecraft:deepslate_emerald_ore",
          "minecraft:lapis_ore",
          "minecraft:deepslate_lapis_ore",
          "minecraft:diamond_ore",
          "minecraft:deepslate_diamond_ore",
          "minecraft:nether_gold_ore",
          "minecraft:nether_quartz_ore",
          "minecraft:ancient_debris");

  private static final Set<String> BOSS_KEYS =
      Set.of(
          "minecraft:ender_dragon",
          "minecraft:wither",
          "minecraft:warden",
          "minecraft:elder_guardian");

  /** Mining already read, so an unchanged file is not parsed again. */
  private final Map<UUID, ReadMining> readMining = new ConcurrentHashMap<>();

  private record FileVersion(FileTime modified, long size) {}

  private record ReadMining(FileVersion version, SavedMining mining) {}

  private final Path worldDir;
  private final ComputePool compute;
  private final Logger logger;

  public VanillaPlayerDataReader(Path worldDir, ComputePool compute, Logger logger) {
    this.worldDir = worldDir;
    this.compute = compute;
    this.logger = logger;
  }

  @Override
  public CompletableFuture<Set<UUID>> discoverPlayerUuids() {
    return compute.submit(this::scanStatsUuids);
  }

  @Override
  public CompletableFuture<SavedPlayerData> readPlayer(UUID playerUuid) {
    return compute.submit(() -> readPlayerSync(playerUuid));
  }

  @Override
  public CompletableFuture<List<SavedMining>> readMining() {
    return compute.submit(this::readMiningSync);
  }

  private List<SavedMining> readMiningSync() {
    var statsDir = resolveSubdir("stats");
    if (statsDir == null) {
      return List.of();
    }
    var players = scanStatsUuids();
    readMining.keySet().retainAll(players);
    var mining = new ArrayList<SavedMining>();
    for (var player : players) {
      var saved = readMining(statsDir.resolve(player + ".json"), player);
      if (saved != null) {
        mining.add(saved);
      }
    }
    return mining;
  }

  private @Nullable SavedMining readMining(Path file, UUID player) {
    var version = version(file);
    if (version == null) {
      return null;
    }
    var last = readMining.get(player);
    if (last != null && last.version().equals(version)) {
      return last.mining();
    }
    // A file the server is still writing fails to parse; the next read gets it.
    var root = readBoundedJson(file, "vanilla stats");
    if (root == null) {
      return null;
    }
    var mined = new TreeMap<String, Long>();
    for (var entry : root.path("stats").path("minecraft:mined").properties()) {
      long count = entry.getValue().asLong();
      if (count > 0L) {
        mined.put(entry.getKey().replaceFirst("^" + MINECRAFT_PREFIX, ""), count);
      }
    }
    var mining =
        new SavedMining(
            player,
            version.modified().toInstant().truncatedTo(ChronoUnit.MILLIS),
            MinedBlocks.grouped(mined));
    readMining.put(player, new ReadMining(version, mining));
    return mining;
  }

  /** {@code null} for a file removed since the directory was listed, as a player reset does. */
  private @Nullable FileVersion version(Path file) {
    try {
      var attributes = Files.readAttributes(file, BasicFileAttributes.class);
      return new FileVersion(attributes.lastModifiedTime(), attributes.size());
    } catch (NoSuchFileException gone) {
      logger.debug("Vanilla stats file {} was removed before it was read", file, gone);
    } catch (IOException e) {
      throw new UncheckedIOException("Could not read vanilla stats file " + file, e);
    }
    return null;
  }

  private Set<UUID> scanStatsUuids() {
    var statsDir = resolveSubdir("stats");
    if (statsDir == null) {
      return Set.of();
    }
    var found = new LinkedHashSet<UUID>();
    try (var stream = Files.newDirectoryStream(statsDir, "*.json")) {
      for (var file : stream) {
        parseUuidFromFilename(file).ifPresent(found::add);
      }
    } catch (IOException e) {
      logger.warn("Could not list vanilla stats directory {}: {}", statsDir, e.getMessage());
    }
    return Set.copyOf(found);
  }

  private SavedPlayerData readPlayerSync(UUID playerUuid) {
    var statsNode = readStatsNode(playerUuid);
    var advancements = readAdvancements(playerUuid);
    if (statsNode == null) {
      return new SavedPlayerData(null, null, advancements);
    }
    return new SavedPlayerData(readVanillaStats(statsNode), readResources(statsNode), advancements);
  }

  private @Nullable JsonNode readStatsNode(UUID playerUuid) {
    var statsDir = resolveSubdir("stats");
    if (statsDir == null) {
      return null;
    }
    var file = statsDir.resolve(playerUuid + ".json");
    var root = readBoundedJson(file, "vanilla stats");
    if (root == null) {
      return null;
    }
    var statsNode = root.get("stats");
    if (statsNode == null || !statsNode.isObject()) {
      return null;
    }
    return statsNode;
  }

  private static StatsWire.PlayerResources readResources(JsonNode statsNode) {
    var pickedUp = statsNode.get("minecraft:picked_up");
    var crafted = statsNode.get("minecraft:crafted");
    var custom = statsNode.get("minecraft:custom");
    return ResourceGroups.tally(
        new ResourceGroups.StatLookup() {
          @Override
          public long pickedUp(String itemKey) {
            return statLong(pickedUp, itemKey, 0L);
          }

          @Override
          public long crafted(String itemKey) {
            return statLong(crafted, itemKey, 0L);
          }

          @Override
          public long custom(String customKey) {
            return statLong(custom, customKey, 0L);
          }
        });
  }

  private static StatsWire.PlayerVanillaStatsSnapshot readVanillaStats(JsonNode statsNode) {
    var mined = statsNode.get("minecraft:mined");
    var used = statsNode.get("minecraft:used");
    var crafted = statsNode.get("minecraft:crafted");
    var killed = statsNode.get("minecraft:killed");
    var custom = statsNode.get("minecraft:custom");

    long blocksMined = sumAll(mined);
    long oresMined = sumMatching(mined, ORE_KEYS);
    long blocksPlaced = sumBlocksUsed(used);
    long itemsCrafted = sumAll(crafted);
    Map<String, Long> bossesSlain = countPerKey(killed, BOSS_KEYS);
    long playTicks =
        statLong(custom, "minecraft:play_time", statLong(custom, "minecraft:play_one_minute", 0L));

    return new StatsWire.PlayerVanillaStatsSnapshot(
        blocksMined,
        oresMined,
        blocksPlaced,
        itemsCrafted,
        statLong(custom, "minecraft:walk_one_cm", 0L),
        statLong(custom, "minecraft:sprint_one_cm", 0L),
        statLong(custom, "minecraft:boat_one_cm", 0L),
        statLong(custom, "minecraft:aviate_one_cm", 0L),
        statLong(custom, "minecraft:horse_one_cm", 0L),
        statLong(custom, "minecraft:damage_dealt", 0L),
        statLong(custom, "minecraft:damage_taken", 0L),
        statLong(custom, "minecraft:damage_blocked_by_shield", 0L),
        statLong(custom, "minecraft:time_since_death", 0L),
        statLong(custom, "minecraft:mob_kills", 0L),
        bossesSlain,
        statLong(custom, "minecraft:raid_win", 0L),
        statLong(custom, "minecraft:fish_caught", 0L),
        statLong(custom, "minecraft:animals_bred", 0L),
        statLong(custom, "minecraft:traded_with_villager", 0L),
        statLong(custom, "minecraft:open_chest", 0L),
        playTicks);
  }

  private AdvancementCounts readAdvancements(UUID playerUuid) {
    var advDir = resolveSubdir("advancements");
    if (advDir == null) {
      return AdvancementCounts.EMPTY;
    }
    var file = advDir.resolve(playerUuid + ".json");
    var root = readBoundedJson(file, "vanilla advancements");
    if (root == null || !root.isObject()) {
      return AdvancementCounts.EMPTY;
    }
    int stormCount = 0;
    int vanillaCount = 0;
    var byTab = new LinkedHashMap<String, Integer>();
    for (var entry : root.properties()) {
      var node = entry.getValue();
      if (!node.isObject() || !node.path("done").asBoolean(false)) {
        continue;
      }
      var classified = AdvancementClassifier.classifyKey(entry.getKey());
      if (classified.isEmpty()) {
        continue;
      }
      var match = classified.orElseThrow();
      if (match.namespace() == AdvancementNamespace.THESTORM) {
        stormCount++;
      } else {
        vanillaCount++;
      }
      byTab.merge(match.tab().wire(), 1, Integer::sum);
    }
    return new AdvancementCounts(stormCount, vanillaCount, byTab);
  }

  private @Nullable JsonNode readBoundedJson(Path file, String label) {
    if (!Files.isRegularFile(file)) {
      return null;
    }
    try {
      long size = Files.size(file);
      if (size > MAX_FILE_BYTES) {
        logger.warn("Skipping oversized {} file {} ({} bytes)", label, file.getFileName(), size);
        return null;
      }
      return JSON.readTree(Files.readString(file));
    } catch (IOException | JacksonException e) {
      logger.warn("Skipping unreadable {} file {}: {}", label, file.getFileName(), e.getMessage());
      return null;
    }
  }

  private @Nullable Path resolveSubdir(String leaf) {
    var direct = worldDir.resolve(leaf);
    if (Files.isDirectory(direct)) {
      return direct;
    }
    var nested = worldDir.resolve(Path.of("players", leaf));
    return Files.isDirectory(nested) ? nested : null;
  }

  private static java.util.Optional<UUID> parseUuidFromFilename(Path file) {
    var name = file.getFileName().toString();
    if (!name.endsWith(".json")) {
      return java.util.Optional.empty();
    }
    try {
      return java.util.Optional.of(UUID.fromString(name.substring(0, name.length() - 5)));
    } catch (IllegalArgumentException ignored) {
      return java.util.Optional.empty();
    }
  }

  private static long sumAll(@Nullable JsonNode objectNode) {
    if (objectNode == null || !objectNode.isObject()) {
      return 0L;
    }
    long sum = 0L;
    for (var entry : objectNode.properties()) {
      long value = entry.getValue().asLong(0L);
      if (value > 0L) {
        sum += value;
      }
    }
    return sum;
  }

  /** Per-key positive counts keyed without the {@code minecraft:} namespace; absent keys are 0. */
  private static Map<String, Long> countPerKey(@Nullable JsonNode objectNode, Set<String> keys) {
    var counts = new TreeMap<String, Long>();
    for (var key : keys) {
      var node = objectNode == null || !objectNode.isObject() ? null : objectNode.get(key);
      long value = node == null ? 0L : Math.max(0L, node.asLong(0L));
      counts.put(key.substring(key.indexOf(':') + 1), value);
    }
    return counts;
  }

  private static long sumMatching(@Nullable JsonNode objectNode, Set<String> keys) {
    if (objectNode == null || !objectNode.isObject()) {
      return 0L;
    }
    long sum = 0L;
    for (var key : keys) {
      var node = objectNode.get(key);
      if (node != null) {
        long value = node.asLong(0L);
        if (value > 0L) {
          sum += value;
        }
      }
    }
    return sum;
  }

  private static long sumBlocksUsed(@Nullable JsonNode usedNode) {
    if (usedNode == null || !usedNode.isObject()) {
      return 0L;
    }
    long sum = 0L;
    for (var entry : usedNode.properties()) {
      long value = entry.getValue().asLong(0L);
      if (value > 0L && isBlockKey(entry.getKey())) {
        sum += value;
      }
    }
    return sum;
  }

  private static boolean isBlockKey(String namespacedKey) {
    var raw =
        namespacedKey.startsWith(MINECRAFT_PREFIX)
            ? namespacedKey.substring(MINECRAFT_PREFIX.length())
            : namespacedKey;
    var material = Material.getMaterial(raw.toUpperCase(Locale.ROOT));
    return material != null && !material.isLegacy() && material.isBlock();
  }

  private static long statLong(@Nullable JsonNode objectNode, String key, long fallback) {
    if (objectNode == null || !objectNode.isObject()) {
      return fallback;
    }
    var node = objectNode.get(key);
    if (node == null) {
      return fallback;
    }
    return Math.max(0L, node.asLong(fallback));
  }
}
