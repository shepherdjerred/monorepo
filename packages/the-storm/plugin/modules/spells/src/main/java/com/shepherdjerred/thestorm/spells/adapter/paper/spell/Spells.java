package com.shepherdjerred.thestorm.spells.adapter.paper.spell;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SeasonalSpellSettings;
import com.shepherdjerred.thestorm.spells.domain.config.SpellSettings;
import com.shepherdjerred.thestorm.spells.domain.config.Spellbook;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.function.BiFunction;
import java.util.function.Function;
import org.bukkit.potion.PotionEffectType;

/**
 * Builds every spell from its {@code spells.yml} settings. {@link #FACTORIES} is the one place a
 * new {@link SpellKind} gets its behavior: one line naming the spell class and its settings record.
 */
public final class Spells {

  /** Builds one kind's spell from the spellbook. */
  @FunctionalInterface
  private interface Factory {
    Spell build(SpellKind kind, Spellbook book, Toolbox tools);
  }

  private static final Map<SpellKind, Factory> FACTORIES = factories();

  private Spells() {}

  private static Map<SpellKind, Factory> factories() {
    var table = new EnumMap<SpellKind, Factory>(SpellKind.class);
    table.put(SpellKind.MARK, plain(Mark::new));
    table.put(SpellKind.RECALL, with(SpellSettings.Search.class, Recall::new));
    table.put(SpellKind.HASTE, with(SpellSettings.Buff.class, Haste::new));
    table.put(SpellKind.FIRENOVA, with(SpellSettings.Nova.class, FireNova::new));
    table.put(SpellKind.CRIPPLE, with(SpellSettings.Afflict.class, Cripple::new));
    table.put(SpellKind.CONFUSION, with(SpellSettings.Radius.class, Confusion::new));
    table.put(SpellKind.ROAR, with(SpellSettings.Radius.class, Roar::new));
    table.put(SpellKind.SILENCE, with(SpellSettings.Targeted.class, Silence::new));
    table.put(SpellKind.DOWSE, with(SpellSettings.Radius.class, Dowse::new));
    table.put(SpellKind.CLEANSE, plain(Cleanse::new));
    table.put(SpellKind.PHASE, with(SpellSettings.Phase.class, Phase::new));
    table.put(SpellKind.WALL, with(SpellSettings.Wall.class, Wall::new));
    table.put(SpellKind.GEYSER, with(SpellSettings.Geyser.class, Geyser::new));
    table.put(SpellKind.STEALTH, with(SpellSettings.Timed.class, Stealth::new));
    table.put(SpellKind.FARM, with(SpellSettings.Farm.class, Farm::new));
    table.put(SpellKind.FORCEPUSH, with(SpellSettings.Push.class, ForcePush::new));
    table.put(SpellKind.DISARM, with(SpellSettings.Range.class, Disarm::new));
    table.put(SpellKind.SHADOWSTEP, with(SpellSettings.Range.class, Shadowstep::new));
    table.put(SpellKind.DIVINE, with(SpellSettings.Divine.class, Divine::new));
    table.put(SpellKind.LEAP, with(SpellSettings.Leap.class, Leap::new));
    table.put(SpellKind.DAWN, sky());
    table.put(SpellKind.DUSK, sky());
    table.put(SpellKind.FREEZE, with(SpellSettings.Freeze.class, Freeze::new));
    table.put(SpellKind.DRAINLIFE, with(SpellSettings.Drain.class, DrainLife::new));
    table.put(SpellKind.BLINK, with(SpellSettings.Range.class, Blink::new));
    table.put(SpellKind.CARPET, with(SpellSettings.Carpet.class, Carpet::new));
    table.put(SpellKind.ENTOMB, with(SpellSettings.Entomb.class, Entomb::new));
    table.put(SpellKind.PURGE, with(SpellSettings.AreaDamage.class, Purge::new));
    table.put(SpellKind.STORMCALL, with(SpellSettings.StormCall.class, StormCall::new));
    table.put(SpellKind.WARD, with(SpellSettings.Ward.class, Ward::new));
    table.put(SpellKind.THUNDERCLAP, with(SpellSettings.Thunderclap.class, Thunderclap::new));
    table.put(SpellKind.CHAINLIGHTNING, with(SpellSettings.Chain.class, ChainLightning::new));
    // Spells batch 2
    table.put(SpellKind.GLIMMER, with(SpellSettings.Glimmer.class, Glimmer::new));
    table.put(SpellKind.SNARE, with(SpellSettings.Snare.class, Snare::new));
    table.put(SpellKind.PEBBLE, with(SpellSettings.Pebble.class, Pebble::new));
    table.put(SpellKind.BUBBLE, with(SpellSettings.Allied.class, Bubble::new));
    table.put(SpellKind.LULLABY, with(SpellSettings.Sway.class, Lullaby::new));
    table.put(SpellKind.ENDERPOCKET, plain(EnderPocket::new));
    table.put(SpellKind.EMBER, with(SpellSettings.Ember.class, Ember::new));
    table.put(SpellKind.FROSTBOLT, with(SpellSettings.Frostbolt.class, Frostbolt::new));
    table.put(SpellKind.SWAP, with(SpellSettings.Range.class, Swap::new));
    table.put(SpellKind.QUAKE, with(SpellSettings.Quake.class, Quake::new));
    table.put(SpellKind.PILLAR, with(SpellSettings.Pillar.class, Pillar::new));
    table.put(SpellKind.CHARM, with(SpellSettings.Targeted.class, Charm::new));
    table.put(SpellKind.FEAR, with(SpellSettings.Sway.class, Fear::new));
    table.put(SpellKind.RALLY, with(SpellSettings.Allied.class, Rally::new));
    table.put(SpellKind.TRANSFUSE, with(SpellSettings.Transfuse.class, Transfuse::new));
    table.put(SpellKind.HARVEST, with(SpellSettings.Radius.class, Harvest::new));
    table.put(SpellKind.DOME, with(SpellSettings.Dome.class, Dome::new));
    table.put(SpellKind.STAIRWAY, with(SpellSettings.Stairway.class, Stairway::new));
    table.put(SpellKind.ECHO, with(SpellSettings.Echo.class, Echo::new));
    table.put(SpellKind.LEVITATE, with(SpellSettings.Afflict.class, Levitate::new));
    // Spells batch 3
    table.put(SpellKind.THORNSKIN, with(SpellSettings.Thorns.class, Thornskin::new));
    table.put(SpellKind.FROSTWALK, treads());
    table.put(SpellKind.HEX, with(SpellSettings.Hex.class, Hex::new));
    table.put(SpellKind.MIST, with(SpellSettings.Mist.class, Mist::new));
    table.put(SpellKind.SPORES, with(SpellSettings.Cloud.class, Spores::new));
    table.put(SpellKind.PIXIE, with(SpellSettings.Shrink.class, Pixie::new));
    table.put(SpellKind.SKYHOOK, with(SpellSettings.Grapple.class, Skyhook::new));
    table.put(SpellKind.WALLCRAWL, with(SpellSettings.Timed.class, Wallcrawl::new));
    table.put(SpellKind.SURGE, with(SpellSettings.Launch.class, Surge::new));
    table.put(SpellKind.STATICFIELD, with(SpellSettings.StaticField.class, StaticField::new));
    table.put(SpellKind.HAILSTORM, with(SpellSettings.Hail.class, Hailstorm::new));
    table.put(SpellKind.WHIRLPOOL, with(SpellSettings.Vortex.class, Whirlpool::new));
    table.put(SpellKind.CYCLONE, with(SpellSettings.Vortex.class, Cyclone::new));
    table.put(SpellKind.THUNDERSTEP, with(SpellSettings.Thunderstep.class, Thunderstep::new));
    table.put(SpellKind.FLAMEWREATH, with(SpellSettings.Wreath.class, FlameWreath::new));
    table.put(SpellKind.CAUTERIZE, with(SpellSettings.Cauterize.class, Cauterize::new));
    table.put(SpellKind.EMBERWALK, treads());
    table.put(SpellKind.GRAVITYWELL, with(SpellSettings.Vortex.class, GravityWell::new));
    table.put(SpellKind.DISPLACE, with(SpellSettings.Displace.class, Displace::new));
    table.put(SpellKind.BULWARK, with(SpellSettings.Rampart.class, Bulwark::new));
    // Spells batch 4
    table.put(SpellKind.MIRRORIMAGE, with(SpellSettings.Decoys.class, MirrorImage::new));
    table.put(SpellKind.BARKSKIN, with(SpellSettings.Bark.class, Barkskin::new));
    table.put(SpellKind.LIFEBLOOM, with(SpellSettings.Allied.class, Lifebloom::new));
    table.put(SpellKind.SENTINEL, with(SpellSettings.Turret.class, Sentinel::new));
    table.put(SpellKind.SWARM, with(SpellSettings.Swarm.class, Swarm::new));
    table.put(SpellKind.BANISH, with(SpellSettings.Banish.class, Banish::new));
    table.put(SpellKind.OVERCHARGE, with(SpellSettings.Overcharge.class, Overcharge::new));
    table.put(SpellKind.REPEL, with(SpellSettings.Timed.class, Repel::new));
    table.put(SpellKind.SHATTER, with(SpellSettings.Shatter.class, Shatter::new));
    table.put(SpellKind.ASTRAL, with(SpellSettings.Astral.class, Astral::new));
    table.put(SpellKind.RIFT, with(SpellSettings.Rift.class, Rift::new));
    table.put(SpellKind.GLACIER, with(SpellSettings.Glacier.class, Glacier::new));
    table.put(SpellKind.SANCTUARY, with(SpellSettings.Ward.class, Sanctuary::new));
    table.put(SpellKind.STORMSHIELD, with(SpellSettings.StormShield.class, StormShield::new));
    table.put(SpellKind.WHIRLWIND, with(SpellSettings.Whirlwind.class, Whirlwind::new));
    table.put(SpellKind.VORTEX, with(SpellSettings.Tornado.class, Vortex::new));
    table.put(SpellKind.SOULLINK, with(SpellSettings.SoulLink.class, SoulLink::new));
    table.put(SpellKind.PLAGUE, with(SpellSettings.Plague.class, Plague::new));
    table.put(SpellKind.EARTHGUARD, with(SpellSettings.Guardian.class, Earthguard::new));
    table.put(SpellKind.SKYFALL, with(SpellSettings.Skyfall.class, Skyfall::new));
    // Spells batch 5
    table.put(SpellKind.TETHER, with(SpellSettings.Tether.class, Tether::new));
    table.put(SpellKind.STASIS, with(SpellSettings.Targeted.class, Stasis::new));
    table.put(SpellKind.PHOENIX, with(SpellSettings.Phoenix.class, Phoenix::new));
    table.put(SpellKind.TEMPEST, with(SpellSettings.Tempest.class, Tempest::new));
    table.put(SpellKind.EYEOFSTORM, with(SpellSettings.Eye.class, EyeOfStorm::new));
    table.put(SpellKind.SINGULARITY, with(SpellSettings.Singularity.class, Singularity::new));
    table.put(SpellKind.STARFALL, with(SpellSettings.Starfall.class, Starfall::new));
    table.put(SpellKind.COLOSSUS, with(SpellSettings.Colossus.class, Colossus::new));
    table.put(SpellKind.MAELSTROM, with(SpellSettings.Maelstrom.class, Maelstrom::new));
    table.put(SpellKind.TIMESTOP, with(SpellSettings.Sway.class, TimeStop::new));
    table.put(SpellKind.AEGIS, with(SpellSettings.Aegis.class, Aegis::new));
    table.put(SpellKind.INFERNO, with(SpellSettings.Inferno.class, Inferno::new));
    table.put(SpellKind.AVALANCHE, with(SpellSettings.Avalanche.class, Avalanche::new));
    table.put(SpellKind.YGGDRASIL, with(SpellSettings.Yggdrasil.class, Yggdrasil::new));
    table.put(SpellKind.WYRMFIRE, with(SpellSettings.Wyrmfire.class, Wyrmfire::new));
    table.put(SpellKind.EXODUS, with(SpellSettings.Exodus.class, Exodus::new));
    table.put(SpellKind.DEATHMARK, with(SpellSettings.DeathMark.class, DeathMark::new));
    table.put(SpellKind.STORMLORD, stormlord());
    table.put(SpellKind.METEOR, with(SpellSettings.Meteor.class, Meteor::new));
    table.put(SpellKind.SEISMIC, with(SpellSettings.Seismic.class, Seismic::new));
    // Spells batch 1
    table.put(SpellKind.SPARK, with(SpellSettings.Spark.class, Spark::new));
    table.put(SpellKind.FEATHERFALL, potion(PotionEffectType.SLOW_FALLING));
    table.put(
        SpellKind.GILLS, potion(PotionEffectType.WATER_BREATHING, PotionEffectType.DOLPHINS_GRACE));
    table.put(SpellKind.OWLEYES, potion(PotionEffectType.NIGHT_VISION));
    table.put(SpellKind.KINDLE, with(SpellSettings.Range.class, Kindle::new));
    table.put(SpellKind.MEND, potion(PotionEffectType.REGENERATION));
    table.put(SpellKind.GUST, with(SpellSettings.Push.class, Gust::new));
    table.put(SpellKind.MAGNET, with(SpellSettings.Radius.class, Magnet::new));
    table.put(SpellKind.PATHFINDER, trail(Guide.Destination.MARK));
    table.put(SpellKind.LASTRITES, trail(Guide.Destination.DEATH));
    table.put(SpellKind.SOUNDING, plain(Sounding::new));
    table.put(SpellKind.BAROMETER, plain(Barometer::new));
    table.put(SpellKind.TREMOR, with(SpellSettings.Sway.class, Tremorsense::new));
    table.put(SpellKind.CHILL, with(SpellSettings.Afflict.class, Chill::new));
    table.put(SpellKind.STONESKIN, potion(PotionEffectType.RESISTANCE, PotionEffectType.SLOWNESS));
    table.put(SpellKind.SCAFFOLD, with(SpellSettings.TemporaryRun.class, Scaffold::new));
    table.put(SpellKind.BRIDGE, with(SpellSettings.TemporaryRun.class, Bridge::new));
    table.put(SpellKind.WORKBENCH, plain(Workbench::new));
    table.put(SpellKind.WHISTLE, with(SpellSettings.Range.class, Whistle::new));
    table.put(SpellKind.DASH, with(SpellSettings.Range.class, Dash::new));
    // Winter Vigil
    table.put(SpellKind.SNOWGLOBE, with(SeasonalSpellSettings.Snowglobe.class, Snowglobe::new));
    table.put(SpellKind.HEARTHGLOW, with(SeasonalSpellSettings.Hearthglow.class, Hearthglow::new));
    return table;
  }

  private static Factory potion(PotionEffectType... effects) {
    return (kind, book, tools) ->
        new SelfPotions(
            kind, book.settings(kind, SpellSettings.Buff.class), List.of(effects), tools);
  }

  private static Factory trail(Guide.Destination destination) {
    return (kind, book, tools) ->
        new Guide(kind, book.settings(kind, SpellSettings.Timed.class), destination, tools);
  }

  /** A spell with nothing to tune. */
  private static Factory plain(Function<Toolbox, Spell> make) {
    return (kind, book, tools) -> make.apply(tools);
  }

  /** A spell built from its kind's {@code type} settings. */
  private static <S extends SpellSettings> Factory with(
      Class<S> type, BiFunction<S, Toolbox, Spell> make) {
    return (kind, book, tools) -> make.apply(book.settings(kind, type), tools);
  }

  /** Dawn and Dusk: one class, told which of the two it is. */
  private static Factory sky() {
    return (kind, book, tools) ->
        new ShiftSky(kind, book.settings(kind, SpellSettings.TimeShift.class), tools);
  }

  // Spells batch 3
  /** Frostwalk and Emberwalk: one class, told which of the two it is. */
  private static Factory treads() {
    return (kind, book, tools) ->
        new Treads(kind, book.settings(kind, SpellSettings.Stride.class), tools);
  }

  // Spells batch 5
  /** Stormlord: told Storm Call's cooldown group, which it readies. */
  private static Factory stormlord() {
    return (kind, book, tools) ->
        new Stormlord(
            book.settings(kind, SpellSettings.Stormlord.class),
            book.entry(SpellKind.STORMCALL).cooldownGroup(),
            tools);
  }

  /**
   * One spell per {@link SpellKind}.
   *
   * @throws IllegalStateException when a kind has no factory, a factory builds another kind's
   *     spell, or asks for settings of a type its kind does not declare
   */
  public static Map<SpellKind, Spell> create(Spellbook book, Toolbox tools) {
    var missing =
        Arrays.stream(SpellKind.values()).filter(kind -> !FACTORIES.containsKey(kind)).toList();
    if (!missing.isEmpty()) {
      throw new IllegalStateException("no spell implements " + missing);
    }
    var spells = new EnumMap<SpellKind, Spell>(SpellKind.class);
    FACTORIES.forEach((kind, factory) -> {
      var spell = factory.build(kind, book, tools.forSpell(kind));
      if (spell.kind() != kind) {
        throw new IllegalStateException(kind + " built the spell for " + spell.kind());
      }
      spells.put(kind, spell);
    });
    return Map.copyOf(spells);
  }
}
