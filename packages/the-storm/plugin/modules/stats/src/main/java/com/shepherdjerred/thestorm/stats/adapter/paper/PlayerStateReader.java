package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.stats.adapter.network.PlayerAddresses;
import com.shepherdjerred.thestorm.stats.domain.GameModeBucket;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.ProtocolVersions;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.time.InstantSource;
import java.util.Objects;
import net.luckperms.api.LuckPerms;
import org.bukkit.GameMode;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** Reads live main-thread player metadata without touching blocking storage or network APIs. */
public final class PlayerStateReader {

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
}
