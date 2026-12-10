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
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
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
    var platform = Platform.detect(player.getUniqueId(), player.getClientBrandName());
    if (platform == Platform.BEDROCK) {
      var geyserPing = externalClients.bedrockPingMs(player.getUniqueId());
      if (geyserPing.isPresent()) {
        return SessionLedger.clampPing(geyserPing.getAsInt());
      }
    }
    return SessionLedger.clampPing(player.getPing());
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
      try {
        int value = player.getStatistic(statistic, material);
        if (value > 0) {
          total += value;
        }
      } catch (RuntimeException ignored) {
        // Non-matching or unimplemented material statistic; skip.
      }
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
      try {
        int value = player.getStatistic(statistic, type);
        if (value > 0) {
          total += value;
        }
      } catch (RuntimeException ignored) {
        // Skip unsupported entity statistic.
      }
    }
    return total;
  }
}
