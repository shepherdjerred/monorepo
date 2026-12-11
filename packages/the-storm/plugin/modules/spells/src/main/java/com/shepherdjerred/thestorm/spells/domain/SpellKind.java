package com.shepherdjerred.thestorm.spells.domain;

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
  CHAINLIGHTNING(SpellSettings.Chain.class);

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
