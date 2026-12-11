package com.shepherdjerred.thestorm.skills.adapter.integrations;

import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.mobs.app.BeginnerStatus;
import com.shepherdjerred.thestorm.mobs.app.MobLevels;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.app.XpBoostRegistry;
import com.shepherdjerred.thestorm.skills.app.XpBoosts;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillsConfig;
import com.shepherdjerred.thestorm.towns.app.LandRead;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * Cross-module XP scaling combining mob level, wilderness, thematic track synergy, beginner
 * protection, Mob Arena throttling, and the {@link XpBoosts} other modules register, with a full
 * breakdown for UI inspection.
 */
public final class XpMultipliers implements SkillRuntime.XpMultiplier {

  static final int BEGINNER_MAX_SKILL_LEVEL = 50;

  /** Optional upstream ports discovered from {@code context.services()}. */
  public record Ports(
      Optional<MobLevels> mobLevels,
      Optional<LandRead> landRead,
      Optional<TrackLevels> trackLevels,
      Optional<BeginnerStatus> beginnerStatus,
      Optional<ArenaPresence> arenaPresence) {}

  /** Total XP multiplier with additive bonuses and multiplicative factors for the skills UI. */
  public record XpBreakdown(
      double total, Map<String, Double> bonuses, Map<String, Double> multipliers) {
    public XpBreakdown {
      bonuses = Collections.unmodifiableMap(new LinkedHashMap<>(bonuses));
      multipliers = Collections.unmodifiableMap(new LinkedHashMap<>(multipliers));
    }
  }

  private final SkillsConfig.XpMultipliersConfig config;
  private final SkillRuntime runtime;
  private final Ports ports;
  private final XpBoostRegistry boosts;

  public XpMultipliers(
      SkillsConfig.XpMultipliersConfig config,
      SkillRuntime runtime,
      Ports ports,
      XpBoostRegistry boosts) {
    this.config = config;
    this.runtime = runtime;
    this.ports = ports;
    this.boosts = boosts;
  }

  @Override
  public double multiplier(Player player, SkillRuntime.XpContext xpContext) {
    return breakdown(player, xpContext).total();
  }

  /** Computes the current multiplier breakdown for {@code player} practicing {@code skill}. */
  public XpBreakdown preview(Player player, Skill skill) {
    return breakdown(player, SkillRuntime.XpContext.at(skill, player.getLocation(), "preview"));
  }

  /** Computes the exact multiplier and named contributing factors for one XP award. */
  public XpBreakdown breakdown(Player player, SkillRuntime.XpContext xpContext) {
    var bonuses = new LinkedHashMap<String, Double>();
    double additive = 1.0;

    double mobBonus = mobLevelBonus(xpContext);
    if (mobBonus > 0.0) {
      additive += mobBonus;
      bonuses.put("mob_level", mobBonus);
    }

    double wildBonus = wildernessBonus(player, xpContext);
    if (wildBonus > 0.0) {
      additive += wildBonus;
      bonuses.put("wilderness", wildBonus);
    }

    double trackBonus = trackSynergyBonus(player, xpContext.skill());
    if (trackBonus > 0.0) {
      additive += trackBonus;
      bonuses.put("track_synergy", trackBonus);
    }

    double noviceBonus = beginnerBonus(player, xpContext.skill());
    if (noviceBonus > 0.0) {
      additive += noviceBonus;
      bonuses.put("beginner", noviceBonus);
    }

    double total = additive;
    var multipliers = new LinkedHashMap<String, Double>();
    if (isInArena(player)) {
      double arenaFactor = config.arenaXpMultiplier();
      total *= arenaFactor;
      multipliers.put("arena", arenaFactor);
    }

    var award = new XpBoosts.Award(player.getUniqueId(), xpContext.skill().id());
    for (var boost : boosts.applying(award).entrySet()) {
      total *= boost.getValue();
      multipliers.put(boost.getKey(), boost.getValue());
    }

    return new XpBreakdown(total, bonuses, multipliers);
  }

  private double mobLevelBonus(SkillRuntime.XpContext xpContext) {
    var target = xpContext.target();
    if (target == null || ports.mobLevels().isEmpty() || config.mobLevelBonus() <= 0.0) {
      return 0.0;
    }
    var level = ports.mobLevels().orElseThrow().levelOf(target);
    if (level.isEmpty() || level.getAsInt() <= 0) {
      return 0.0;
    }
    return level.getAsInt() * config.mobLevelBonus();
  }

  private double wildernessBonus(Player player, SkillRuntime.XpContext xpContext) {
    if (ports.landRead().isEmpty() || config.wildernessBonus() <= 0.0) {
      return 0.0;
    }
    Location location = xpContext.location() != null ? xpContext.location() : player.getLocation();
    if (location == null || location.getWorld() == null) {
      return 0.0;
    }
    boolean wilderness =
        ports
            .landRead()
            .orElseThrow()
            .wilderness(
                location.getWorld().getName(),
                location.getBlockX(),
                location.getBlockY(),
                location.getBlockZ());
    return wilderness ? config.wildernessBonus() : 0.0;
  }

  private double trackSynergyBonus(Player player, Skill skill) {
    if (ports.trackLevels().isEmpty() || config.trackTierBonus() <= 0.0) {
      return 0.0;
    }
    var tracks = synergisticTracks(skill);
    if (tracks.isEmpty()) {
      return 0.0;
    }
    var trackLevels = ports.trackLevels().orElseThrow();
    int highestTier = 0;
    for (var track : tracks) {
      highestTier = Math.max(highestTier, trackLevels.level(player, track));
    }
    return highestTier > 0 ? highestTier * config.trackTierBonus() : 0.0;
  }

  private double beginnerBonus(Player player, Skill skill) {
    if (ports.beginnerStatus().isEmpty() || config.beginnerBonus() <= 0.0) {
      return 0.0;
    }
    var id = player.getUniqueId();
    if (runtime.level(id, skill) >= BEGINNER_MAX_SKILL_LEVEL) {
      return 0.0;
    }
    // Full while beginner's luck is calm, tapering with the ramp to nothing when it ends.
    double strength =
        ports
            .beginnerStatus()
            .orElseThrow()
            .current(id)
            .map(BeginnerStatus.Status::strength)
            .orElse(0.0);
    return config.beginnerBonus() * strength;
  }

  private boolean isInArena(Player player) {
    return ports
        .arenaPresence()
        .map(presence -> presence.arenaOf(player.getUniqueId()).isPresent())
        .orElse(false);
  }

  static List<Track> synergisticTracks(Skill skill) {
    return switch (skill) {
      case MINING, REPAIR, SMELTING -> List.of(Track.MECHANIC);
      case ARCANA, ALCHEMY -> List.of(Track.SPELLCASTER);
      case TRADING, SALVAGE, FISHING -> List.of(Track.SHOPKEEPER);
      case WOODCUTTING, HERBALISM, COOKING -> List.of(Track.GOVERNOR);
      default -> List.of();
    };
  }
}
