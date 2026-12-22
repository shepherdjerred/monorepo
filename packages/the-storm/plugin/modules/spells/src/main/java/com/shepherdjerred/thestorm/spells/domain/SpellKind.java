package com.shepherdjerred.thestorm.spells.domain;

import com.shepherdjerred.thestorm.spells.domain.config.SeasonalSpellSettings;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import java.util.Arrays;
import java.util.Locale;
import java.util.Optional;

/**
 * Every spell The Storm knows. The id (the lowercase name) is the {@code spells.yml} key, the
 * {@code thestorm:spell} item key's value, the command argument and the learned-permission suffix.
 * Ids are single words, as they were under MagicSpells in 2015.
 *
 * <p>Each kind names the {@link SpellSettings} record its {@code settings:} block parses into.
 */
public enum SpellKind {
  MARK(SpellSettings.None.class),
  RECALL(SpellSettings.Search.class),
  HASTE(SpellSettings.Buff.class),
  FIRENOVA(SpellSettings.Nova.class),
  CRIPPLE(SpellSettings.Afflict.class),
  CONFUSION(SpellSettings.Radius.class),
  ROAR(SpellSettings.Radius.class),
  SILENCE(SpellSettings.Targeted.class),
  DOWSE(SpellSettings.Radius.class),
  CLEANSE(SpellSettings.None.class),
  PHASE(SpellSettings.Phase.class),
  WALL(SpellSettings.Wall.class),
  GEYSER(SpellSettings.Geyser.class),
  STEALTH(SpellSettings.Timed.class),
  FARM(SpellSettings.Farm.class),
  FORCEPUSH(SpellSettings.Push.class),
  DISARM(SpellSettings.Range.class),
  SHADOWSTEP(SpellSettings.Range.class),
  DIVINE(SpellSettings.Divine.class),
  LEAP(SpellSettings.Leap.class),
  DAWN(SpellSettings.TimeShift.class),
  DUSK(SpellSettings.TimeShift.class),
  FREEZE(SpellSettings.Freeze.class),
  DRAINLIFE(SpellSettings.Drain.class),
  BLINK(SpellSettings.Range.class),
  CARPET(SpellSettings.Carpet.class),
  ENTOMB(SpellSettings.Entomb.class),
  PURGE(SpellSettings.AreaDamage.class),
  STORMCALL(SpellSettings.StormCall.class),
  WARD(SpellSettings.Ward.class),
  THUNDERCLAP(SpellSettings.Thunderclap.class),
  CHAINLIGHTNING(SpellSettings.Chain.class),
  // Spells batch 2
  GLIMMER(SpellSettings.Glimmer.class),
  SNARE(SpellSettings.Snare.class),
  PEBBLE(SpellSettings.Pebble.class),
  BUBBLE(SpellSettings.Allied.class),
  LULLABY(SpellSettings.Sway.class),
  ENDERPOCKET(SpellSettings.None.class),
  EMBER(SpellSettings.Ember.class),
  FROSTBOLT(SpellSettings.Frostbolt.class),
  SWAP(SpellSettings.Range.class),
  QUAKE(SpellSettings.Quake.class),
  PILLAR(SpellSettings.Pillar.class),
  CHARM(SpellSettings.Targeted.class),
  FEAR(SpellSettings.Sway.class),
  RALLY(SpellSettings.Allied.class),
  TRANSFUSE(SpellSettings.Transfuse.class),
  HARVEST(SpellSettings.Radius.class),
  DOME(SpellSettings.Dome.class),
  STAIRWAY(SpellSettings.Stairway.class),
  ECHO(SpellSettings.Echo.class),
  LEVITATE(SpellSettings.Afflict.class),
  // Spells batch 3
  THORNSKIN(SpellSettings.Thorns.class),
  FROSTWALK(SpellSettings.Stride.class),
  HEX(SpellSettings.Hex.class),
  MIST(SpellSettings.Mist.class),
  SPORES(SpellSettings.Cloud.class),
  PIXIE(SpellSettings.Shrink.class),
  SKYHOOK(SpellSettings.Grapple.class),
  WALLCRAWL(SpellSettings.Timed.class),
  SURGE(SpellSettings.Launch.class),
  STATICFIELD(SpellSettings.StaticField.class),
  HAILSTORM(SpellSettings.Hail.class),
  WHIRLPOOL(SpellSettings.Vortex.class),
  CYCLONE(SpellSettings.Vortex.class),
  THUNDERSTEP(SpellSettings.Thunderstep.class),
  FLAMEWREATH(SpellSettings.Wreath.class),
  CAUTERIZE(SpellSettings.Cauterize.class),
  EMBERWALK(SpellSettings.Stride.class),
  GRAVITYWELL(SpellSettings.Vortex.class),
  DISPLACE(SpellSettings.Displace.class),
  BULWARK(SpellSettings.Rampart.class),
  // Spells batch 4
  MIRRORIMAGE(SpellSettings.Decoys.class),
  BARKSKIN(SpellSettings.Bark.class),
  LIFEBLOOM(SpellSettings.Allied.class),
  SENTINEL(SpellSettings.Turret.class),
  SWARM(SpellSettings.Swarm.class),
  BANISH(SpellSettings.Banish.class),
  OVERCHARGE(SpellSettings.Overcharge.class),
  REPEL(SpellSettings.Timed.class),
  SHATTER(SpellSettings.Shatter.class),
  ASTRAL(SpellSettings.Astral.class),
  RIFT(SpellSettings.Rift.class),
  GLACIER(SpellSettings.Glacier.class),
  SANCTUARY(SpellSettings.Ward.class),
  STORMSHIELD(SpellSettings.StormShield.class),
  WHIRLWIND(SpellSettings.Whirlwind.class),
  VORTEX(SpellSettings.Tornado.class),
  SOULLINK(SpellSettings.SoulLink.class),
  PLAGUE(SpellSettings.Plague.class),
  EARTHGUARD(SpellSettings.Guardian.class),
  SKYFALL(SpellSettings.Skyfall.class),
  // Spells batch 5
  TETHER(SpellSettings.Tether.class),
  STASIS(SpellSettings.Targeted.class),
  PHOENIX(SpellSettings.Phoenix.class),
  TEMPEST(SpellSettings.Tempest.class),
  EYEOFSTORM(SpellSettings.Eye.class),
  SINGULARITY(SpellSettings.Singularity.class),
  STARFALL(SpellSettings.Starfall.class),
  COLOSSUS(SpellSettings.Colossus.class),
  MAELSTROM(SpellSettings.Maelstrom.class),
  TIMESTOP(SpellSettings.Sway.class),
  AEGIS(SpellSettings.Aegis.class),
  INFERNO(SpellSettings.Inferno.class),
  AVALANCHE(SpellSettings.Avalanche.class),
  YGGDRASIL(SpellSettings.Yggdrasil.class),
  WYRMFIRE(SpellSettings.Wyrmfire.class),
  EXODUS(SpellSettings.Exodus.class),
  DEATHMARK(SpellSettings.DeathMark.class),
  STORMLORD(SpellSettings.Stormlord.class),
  METEOR(SpellSettings.Meteor.class),
  SEISMIC(SpellSettings.Seismic.class),
  // Spells batch 1
  SPARK(SpellSettings.Spark.class),
  FEATHERFALL(SpellSettings.Buff.class),
  GILLS(SpellSettings.Buff.class),
  OWLEYES(SpellSettings.Buff.class),
  KINDLE(SpellSettings.Range.class),
  MEND(SpellSettings.Buff.class),
  GUST(SpellSettings.Push.class),
  MAGNET(SpellSettings.Radius.class),
  PATHFINDER(SpellSettings.Timed.class),
  LASTRITES(SpellSettings.Timed.class),
  SOUNDING(SpellSettings.None.class),
  BAROMETER(SpellSettings.None.class),
  TREMOR(SpellSettings.Sway.class),
  CHILL(SpellSettings.Afflict.class),
  STONESKIN(SpellSettings.Buff.class),
  SCAFFOLD(SpellSettings.TemporaryRun.class),
  BRIDGE(SpellSettings.TemporaryRun.class),
  WORKBENCH(SpellSettings.None.class),
  WHISTLE(SpellSettings.Range.class),
  DASH(SpellSettings.Range.class),
  // Winter Vigil
  SNOWGLOBE(SeasonalSpellSettings.Snowglobe.class),
  HEARTHGLOW(SeasonalSpellSettings.Hearthglow.class);

  private final Class<? extends SpellSettings> settingsType;

  SpellKind(Class<? extends SpellSettings> settingsType) {
    this.settingsType = settingsType;
  }

  /** The stable lowercase id. */
  public String id() {
    return name().toLowerCase(Locale.ROOT);
  }

  /** The record this spell's {@code settings:} block parses into. */
  public Class<? extends SpellSettings> settingsType() {
    return settingsType;
  }

  /** The spell with {@code id}, if any. */
  public static Optional<SpellKind> byId(String id) {
    return Arrays.stream(values()).filter(kind -> kind.id().equals(id)).findFirst();
  }
}
