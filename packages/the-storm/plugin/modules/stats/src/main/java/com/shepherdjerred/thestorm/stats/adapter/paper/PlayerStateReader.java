package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.stats.adapter.network.PlayerAddresses;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import com.shepherdjerred.thestorm.stats.domain.AdvancementClassifier;
import com.shepherdjerred.thestorm.stats.domain.AdvancementNamespace;
import com.shepherdjerred.thestorm.stats.domain.GameModeBucket;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.ProtocolVersions;
import com.shepherdjerred.thestorm.stats.domain.ResourceGroups;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import com.shepherdjerred.thestorm.stats.domain.SkinTextureHash;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.time.InstantSource;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.OptionalInt;
import java.util.TreeMap;
import java.util.stream.Collectors;
import net.luckperms.api.LuckPerms;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.Statistic;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Reads live main-thread player metadata without touching blocking storage or network APIs. */
public final class PlayerStateReader {

  private static final List<Material> BLOCK_MATERIALS =
      Arrays.stream(Material.values()).filter(m -> !m.isLegacy() && isBlockSafe(m)).toList();
  private static final List<Material> PLACEABLE_BLOCKS =
      BLOCK_MATERIALS.stream().filter(PlayerStateReader::isItemSafe).toList();
  private static final List<Material> ITEM_MATERIALS =
      Arrays.stream(Material.values()).filter(m -> !m.isLegacy() && isItemSafe(m)).toList();
  private static final List<Material> ORE_MATERIALS =
      List.of(
          Material.COAL_ORE,
          Material.DEEPSLATE_COAL_ORE,
          Material.IRON_ORE,
          Material.DEEPSLATE_IRON_ORE,
          Material.COPPER_ORE,
          Material.DEEPSLATE_COPPER_ORE,
          Material.GOLD_ORE,
          Material.DEEPSLATE_GOLD_ORE,
          Material.REDSTONE_ORE,
          Material.DEEPSLATE_REDSTONE_ORE,
          Material.EMERALD_ORE,
          Material.DEEPSLATE_EMERALD_ORE,
          Material.LAPIS_ORE,
          Material.DEEPSLATE_LAPIS_ORE,
          Material.DIAMOND_ORE,
          Material.DEEPSLATE_DIAMOND_ORE,
          Material.NETHER_GOLD_ORE,
          Material.NETHER_QUARTZ_ORE,
          Material.ANCIENT_DEBRIS);

  /**
   * Vanilla custom-statistic keys mapped to Bukkit's names for them, which often differ ({@code
   * minecraft:open_chest} is {@link Statistic#CHEST_OPENED}); Bukkit's own {@code getKey()} is
   * derived from its enum name, not the vanilla key.
   */
  private static final Map<String, Statistic> VANILLA_CUSTOM_STATISTICS =
      Map.ofEntries(
          Map.entry("minecraft:sleep_in_bed", Statistic.SLEEP_IN_BED),
          Map.entry("minecraft:interact_with_anvil", Statistic.INTERACT_WITH_ANVIL),
          Map.entry("minecraft:interact_with_beacon", Statistic.BEACON_INTERACTION),
          Map.entry("minecraft:interact_with_blast_furnace", Statistic.INTERACT_WITH_BLAST_FURNACE),
          Map.entry("minecraft:interact_with_brewingstand", Statistic.BREWINGSTAND_INTERACTION),
          Map.entry("minecraft:interact_with_campfire", Statistic.INTERACT_WITH_CAMPFIRE),
          Map.entry(
              "minecraft:interact_with_cartography_table",
              Statistic.INTERACT_WITH_CARTOGRAPHY_TABLE),
          Map.entry("minecraft:interact_with_crafting_table", Statistic.CRAFTING_TABLE_INTERACTION),
          Map.entry("minecraft:interact_with_furnace", Statistic.FURNACE_INTERACTION),
          Map.entry("minecraft:interact_with_grindstone", Statistic.INTERACT_WITH_GRINDSTONE),
          Map.entry("minecraft:interact_with_lectern", Statistic.INTERACT_WITH_LECTERN),
          Map.entry("minecraft:interact_with_loom", Statistic.INTERACT_WITH_LOOM),
          Map.entry(
              "minecraft:interact_with_smithing_table", Statistic.INTERACT_WITH_SMITHING_TABLE),
          Map.entry("minecraft:interact_with_smoker", Statistic.INTERACT_WITH_SMOKER),
          Map.entry("minecraft:interact_with_stonecutter", Statistic.INTERACT_WITH_STONECUTTER),
          Map.entry("minecraft:open_barrel", Statistic.OPEN_BARREL),
          Map.entry("minecraft:open_chest", Statistic.CHEST_OPENED),
          Map.entry("minecraft:open_enderchest", Statistic.ENDERCHEST_OPENED),
          Map.entry("minecraft:open_shulker_box", Statistic.SHULKER_BOX_OPENED),
          Map.entry("minecraft:inspect_dispenser", Statistic.DISPENSER_INSPECTED),
          Map.entry("minecraft:inspect_dropper", Statistic.DROPPER_INSPECTED),
          Map.entry("minecraft:inspect_hopper", Statistic.HOPPER_INSPECTED),
          Map.entry("minecraft:trigger_trapped_chest", Statistic.TRAPPED_CHEST_TRIGGERED),
          Map.entry("minecraft:play_noteblock", Statistic.NOTEBLOCK_PLAYED),
          Map.entry("minecraft:tune_noteblock", Statistic.NOTEBLOCK_TUNED),
          Map.entry("minecraft:ring_bell", Statistic.BELL_RING),
          Map.entry("minecraft:pot_flower", Statistic.FLOWER_POTTED),
          Map.entry("minecraft:use_cauldron", Statistic.CAULDRON_USED),
          Map.entry("minecraft:fill_cauldron", Statistic.CAULDRON_FILLED));

  private static final Map<String, Material> RESOURCE_MATERIALS =
      ResourceGroups.itemKeys().stream()
          .collect(Collectors.toUnmodifiableMap(key -> key, PlayerStateReader::materialOf));
  private static final Map<String, Statistic> RESOURCE_STATISTICS =
      ResourceGroups.customKeys().stream()
          .collect(Collectors.toUnmodifiableMap(key -> key, PlayerStateReader::customStatisticOf));
  private static final List<EntityType> BOSS_ENTITIES =
      List.of(
          EntityType.ENDER_DRAGON, EntityType.WITHER, EntityType.WARDEN, EntityType.ELDER_GUARDIAN);

  private final Server server;
  private final StatsPaperPorts ports;
  private final InstantSource time;
  private final GeoIpDatabase geoIp;
  private final ExternalClientInspector externalClients;

  public PlayerStateReader(
      Server server, StatsPaperPorts ports, InstantSource time, GeoIpDatabase geoIp) {
    this.server = Objects.requireNonNull(server, "server");
    this.ports = Objects.requireNonNull(ports, "ports");
    this.time = Objects.requireNonNull(time, "time");
    this.geoIp = Objects.requireNonNull(geoIp, "geoIp");
    this.externalClients = ExternalClientInspector.runtime();
  }

  private PlayerStateReader(PlayerStateReader base, ExternalClientInspector externalClients) {
    this.server = base.server;
    this.ports = base.ports;
    this.time = base.time;
    this.geoIp = base.geoIp;
    this.externalClients = Objects.requireNonNull(externalClients, "externalClients");
  }

  public PlayerStateReader withExternalClients(ExternalClientInspector inspector) {
    return new PlayerStateReader(this, inspector);
  }

  public InstantSource time() {
    return time;
  }

  public boolean inArena(Player player) {
    return ports
        .arenaPresence()
        .flatMap(presence -> presence.arenaOf(player.getUniqueId()))
        .isPresent();
  }

  public WorldBucket worldOf(Player player) {
    return WorldClassifier.classifyWorld(player.getWorld().getName(), inArena(player));
  }

  public GameModeBucket modeOf(Player player, GameMode gameMode) {
    var arena = inArena(player);
    var world = WorldClassifier.classifyWorld(player.getWorld().getName(), arena);
    return WorldClassifier.classifyMode(world, arena, gameMode == GameMode.CREATIVE);
  }

  public boolean isAfk(Player player) {
    return ports.afkStatus().map(afk -> afk.isAfk(player.getUniqueId())).orElse(false);
  }

  public @Nullable Integer pingOf(Player player) {
    if (!player.isOnline()) {
      return null;
    }
    var platform = Platform.detect(player.getUniqueId(), player.getClientBrandName());
    if (platform == Platform.BEDROCK) {
      var geyserPing = externalClients.bedrockPingMs(player.getUniqueId());
      if (geyserPing.isPresent()) {
        return SessionLedger.clampPing(geyserPing.getAsInt());
      }
    }
    var ping = readBukkitPing(player);
    return ping.isPresent() ? SessionLedger.clampPing(ping.getAsInt()) : null;
  }

  private static OptionalInt readBukkitPing(Player player) {
    try {
      return OptionalInt.of(player.getPing());
    } catch (UnsupportedOperationException unsupported) {
      return OptionalInt.empty();
    }
  }

  public @Nullable Integer mobLevelOf(Entity entity) {
    return ports
        .mobLevels()
        .map(levels -> levels.levelOf(entity))
        .filter(OptionalInt::isPresent)
        .map(OptionalInt::getAsInt)
        .filter(level -> level > 0)
        .orElse(null);
  }

  public int highestEquippedStormTier(Player player) {
    return ports.stormShards().map(shards -> shards.highestEquippedTier(player)).orElse(0);
  }

  public SessionLedger.StateSample sample(Player player) {
    return sampleWithMode(player, player.getGameMode());
  }

  public SessionLedger.StateSample sampleWithMode(Player player, GameMode gameMode) {
    var arena = inArena(player);
    var world = WorldClassifier.classifyWorld(player.getWorld().getName(), arena);
    var mode = WorldClassifier.classifyMode(world, arena, gameMode == GameMode.CREATIVE);
    return new SessionLedger.StateSample(
        time.instant(), world, mode, isAfk(player), pingOf(player));
  }

  public SessionLedger.JoinInput joinInput(Player player, @Nullable String joinAddress) {
    var brand = player.getClientBrandName();
    var platform = Platform.detect(player.getUniqueId(), brand);
    var version = resolveClientVersion(player, platform);
    var arena = inArena(player);
    var world = WorldClassifier.classifyWorld(player.getWorld().getName(), arena);
    var mode =
        WorldClassifier.classifyMode(world, arena, player.getGameMode() == GameMode.CREATIVE);
    var country = PlayerAddresses.countryOf(player, geoIp);
    return new SessionLedger.JoinInput(
        player.getUniqueId(),
        player.getName(),
        time.instant(),
        platform,
        version,
        brand,
        joinAddress,
        world,
        mode,
        isAfk(player),
        country.map(GeoIpDatabase.Country::code).orElse(null),
        country.map(GeoIpDatabase.Country::name).orElse(null));
  }

  private String resolveClientVersion(Player player, Platform platform) {
    if (platform == Platform.BEDROCK) {
      var bedrock = externalClients.bedrockVersion(player.getUniqueId());
      if (bedrock.isPresent()) {
        return bedrock.orElseThrow();
      }
      return ProtocolVersions.clientVersion(platform, player.getProtocolVersion());
    }
    var realProtocol =
        externalClients
            .viaProtocolVersion(player.getUniqueId())
            .orElse(player.getProtocolVersion());
    return ProtocolVersions.clientVersion(platform, realProtocol);
  }

  /**
   * The hash of the skin texture on the player's live profile, or null when it has none (default
   * skin, or a profile without textures). Reads the profile Paper already holds; no network.
   */
  public @Nullable String skinTextureHash(Player player) {
    var skin = player.getPlayerProfile().getTextures().getSkin();
    // String.valueOf keeps java.net types out of this main-thread adapter's calls.
    return SkinTextureHash.fromUrl(skin == null ? null : String.valueOf(skin)).orElse(null);
  }

  public String primaryGroup(Player player) {
    try {
      var luckPerms = server.getServicesManager().load(LuckPerms.class);
      if (luckPerms != null) {
        var user = luckPerms.getUserManager().getUser(player.getUniqueId());
        if (user != null) {
          var group = user.getPrimaryGroup().strip();
          if (!group.isEmpty()) {
            return group.length() > 64 ? group.substring(0, 64) : group;
          }
        }
      }
    } catch (LinkageError | RuntimeException ignored) {
      // LuckPerms is optional in isolated MockBukkit suites; fall back to operator status.
      return player.isOp() ? "admin" : "default";
    }
    return player.isOp() ? "admin" : "default";
  }

  public @Nullable String nickname(Player player) {
    return ports
        .nicknames()
        .map(nicks -> nicks.display(player.getUniqueId(), player.getName()))
        .filter(display -> !display.isBlank() && !display.equals(player.getName()))
        .map(display -> display.length() > 64 ? display.substring(0, 64) : display)
        .orElse(null);
  }

  /**
   * Reads live advancement counts and per-tab breakdown for an online player on the main thread.
   */
  public VanillaPlayerData.AdvancementCounts advancementCounts(Player player) {
    try {
      var iterator = server.advancementIterator();
      int stormCount = 0;
      int vanillaCount = 0;
      var byTab = new LinkedHashMap<String, Integer>();
      while (iterator.hasNext()) {
        var advancement = iterator.next();
        if (advancement.getDisplay() == null) {
          continue;
        }
        var progress = player.getAdvancementProgress(advancement);
        if (!progress.isDone()) {
          continue;
        }
        var key = advancement.getKey();
        var classified = AdvancementClassifier.classify(key.getNamespace(), key.getKey());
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
      return new VanillaPlayerData.AdvancementCounts(stormCount, vanillaCount, byTab);
    } catch (RuntimeException ignored) {
      return VanillaPlayerData.AdvancementCounts.EMPTY;
    }
  }

  /** Reads live vanilla statistics for an online player on the main thread. */
  public StatsWire.@Nullable PlayerVanillaStatsSnapshot vanillaStats(Player player) {
    try {
      long blocksMined = sumMaterials(player, Statistic.MINE_BLOCK, BLOCK_MATERIALS);
      long oresMined = sumMaterials(player, Statistic.MINE_BLOCK, ORE_MATERIALS);
      long blocksPlaced = sumMaterials(player, Statistic.USE_ITEM, PLACEABLE_BLOCKS);
      long itemsCrafted = sumMaterials(player, Statistic.CRAFT_ITEM, ITEM_MATERIALS);
      Map<String, Long> bossesSlain = countEntities(player, Statistic.KILL_ENTITY, BOSS_ENTITIES);

      return new StatsWire.PlayerVanillaStatsSnapshot(
          blocksMined,
          oresMined,
          blocksPlaced,
          itemsCrafted,
          stat(player, Statistic.WALK_ONE_CM),
          stat(player, Statistic.SPRINT_ONE_CM),
          stat(player, Statistic.BOAT_ONE_CM),
          stat(player, Statistic.AVIATE_ONE_CM),
          stat(player, Statistic.HORSE_ONE_CM),
          stat(player, Statistic.DAMAGE_DEALT),
          stat(player, Statistic.DAMAGE_TAKEN),
          stat(player, Statistic.DAMAGE_BLOCKED_BY_SHIELD),
          stat(player, Statistic.TIME_SINCE_DEATH),
          stat(player, Statistic.MOB_KILLS),
          bossesSlain,
          stat(player, Statistic.RAID_WIN),
          stat(player, Statistic.FISH_CAUGHT),
          stat(player, Statistic.ANIMALS_BRED),
          stat(player, Statistic.TRADED_WITH_VILLAGER),
          stat(player, Statistic.CHEST_OPENED),
          stat(player, Statistic.PLAY_ONE_MINUTE));
    } catch (RuntimeException ignored) {
      return null;
    }
  }

  /**
   * Reads live early-game resource counts for an online player on the main thread, with the same
   * keys the saved-file reader uses.
   */
  public StatsWire.PlayerResources resources(Player player) {
    return ResourceGroups.tally(
        new ResourceGroups.StatLookup() {
          @Override
          public long pickedUp(String itemKey) {
            return materialStat(player, Statistic.PICKUP, resolved(RESOURCE_MATERIALS, itemKey));
          }

          @Override
          public long crafted(String itemKey) {
            return materialStat(
                player, Statistic.CRAFT_ITEM, resolved(RESOURCE_MATERIALS, itemKey));
          }

          @Override
          public long custom(String customKey) {
            return stat(player, resolved(RESOURCE_STATISTICS, customKey));
          }
        });
  }

  private static <T> T resolved(Map<String, T> byKey, String key) {
    var value = byKey.get(key);
    if (value == null) {
      throw new IllegalStateException("resource key " + key + " is not in ResourceGroups");
    }
    return value;
  }

  /** Resolves a namespaced item key such as {@code minecraft:oak_log}; unknown keys are bugs. */
  static Material materialOf(String itemKey) {
    var material = Material.matchMaterial(itemKey);
    if (material == null || material.isLegacy()) {
      throw new IllegalStateException("unknown item key " + itemKey);
    }
    return material;
  }

  /** Resolves a vanilla custom statistic key such as {@code minecraft:open_chest}. */
  static Statistic customStatisticOf(String customKey) {
    var statistic = VANILLA_CUSTOM_STATISTICS.get(customKey);
    if (statistic == null) {
      throw new IllegalStateException("no Bukkit statistic mapped for " + customKey);
    }
    return statistic;
  }

  private static long materialStat(Player player, Statistic statistic, Material material) {
    try {
      return Math.max(0L, player.getStatistic(statistic, material));
    } catch (RuntimeException ignored) {
      return 0L;
    }
  }

  private static boolean isBlockSafe(Material material) {
    try {
      return material.isBlock();
    } catch (RuntimeException ignored) {
      return false;
    }
  }

  private static boolean isItemSafe(Material material) {
    try {
      return material.isItem();
    } catch (RuntimeException ignored) {
      return false;
    }
  }

  private static long stat(Player player, Statistic statistic) {
    try {
      return Math.max(0L, player.getStatistic(statistic));
    } catch (RuntimeException ignored) {
      return 0L;
    }
  }

  private static long sumMaterials(Player player, Statistic statistic, List<Material> materials) {
    long total = 0L;
    for (var material : materials) {
      total += materialStat(player, statistic, material);
    }
    return total;
  }

  /** Per-entity positive counts keyed by the entity key without its namespace. */
  private static Map<String, Long> countEntities(
      Player player, Statistic statistic, List<EntityType> types) {
    var counts = new TreeMap<String, Long>();
    for (var type : types) {
      counts.put(type.getKey().getKey(), sumEntities(player, statistic, List.of(type)));
    }
    return counts;
  }

  private static long sumEntities(Player player, Statistic statistic, List<EntityType> types) {
    long total = 0L;
    for (var type : types) {
      total += entityStat(player, statistic, type);
    }
    return total;
  }

  private static long entityStat(Player player, Statistic statistic, EntityType type) {
    try {
      return Math.max(0L, player.getStatistic(statistic, type));
    } catch (RuntimeException unsupported) {
      // Unsupported entity statistic counts as zero.
      return 0L;
    }
  }
}
