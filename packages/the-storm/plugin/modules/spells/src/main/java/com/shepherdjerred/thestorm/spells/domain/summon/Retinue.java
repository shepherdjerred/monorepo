package com.shepherdjerred.thestorm.spells.domain.summon;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Every caster's summons. A summon belongs to one caster and one spell and lasts until a fixed
 * time. A caster keeps at most a spell's own cap of its summons and {@link #MAX_PER_CASTER} in all;
 * admitting one more dismisses the oldest. Main thread only; time is passed in.
 */
public final class Retinue {

  /** The most summons one caster may have at once, across every spell. */
  public static final int MAX_PER_CASTER = 8;

  /**
   * The path of the {@code thestorm:} key marking a summoned entity with its caster's id, so one
   * that outlives the plugin (a crash) is recognised and removed when its chunk loads.
   */
  public static final String MARKER = "spell_summon";

  /**
   * One summon.
   *
   * @param entity the summoned entity's id
   * @param caster who summoned it
   * @param spell the spell's id
   * @param until when it vanishes
   */
  public record Summon(UUID entity, UUID caster, String spell, Instant until) {}

  private final Map<UUID, Summon> byEntity = new LinkedHashMap<>();

  /**
   * Admits {@code summon}, then dismisses the caster's oldest summons until they keep at most
   * {@code perSpell} from its spell and {@link #MAX_PER_CASTER} in all. The new summon is never
   * dismissed.
   *
   * @return the dismissed summons, oldest first; the caller removes their entities
   * @throws IllegalArgumentException when {@code perSpell} is not 1..{@link #MAX_PER_CASTER}
   */
  public List<Summon> admit(Summon summon, int perSpell) {
    if (perSpell < 1 || perSpell > MAX_PER_CASTER) {
      throw new IllegalArgumentException(
          "a spell keeps 1.." + MAX_PER_CASTER + " summons: " + perSpell);
    }
    byEntity.put(summon.entity(), summon);
    var dismissed = new ArrayList<Summon>();
    dismissOldest(ownedBy(summon.caster(), summon.spell()), perSpell, summon, dismissed);
    dismissOldest(ownedBy(summon.caster()), MAX_PER_CASTER, summon, dismissed);
    return dismissed;
  }

  private void dismissOldest(List<Summon> owned, int keep, Summon fresh, List<Summon> dismissed) {
    var excess = owned.size() - keep;
    for (var old : owned) {
      if (excess <= 0) {
        return;
      }
      if (!old.equals(fresh)) {
        byEntity.remove(old.entity());
        dismissed.add(old);
        excess--;
      }
    }
  }

  /** The summon {@code entity} is, if any. */
  public Optional<Summon> of(UUID entity) {
    return Optional.ofNullable(byEntity.get(entity));
  }

  /** {@code caster}'s summons, oldest first. */
  public List<Summon> ownedBy(UUID caster) {
    return byEntity.values().stream().filter(summon -> summon.caster().equals(caster)).toList();
  }

  /** {@code caster}'s summons from {@code spell}, oldest first. */
  public List<Summon> ownedBy(UUID caster, String spell) {
    return ownedBy(caster).stream().filter(summon -> summon.spell().equals(spell)).toList();
  }

  /** Forgets {@code entity} (it died or vanished), returning its summon the first time only. */
  public Optional<Summon> release(UUID entity) {
    return Optional.ofNullable(byEntity.remove(entity));
  }

  /** Forgets and returns every summon {@code caster} owns: they left, died or changed worlds. */
  public List<Summon> releaseCaster(UUID caster) {
    var released = ownedBy(caster);
    released.forEach(summon -> byEntity.remove(summon.entity()));
    return released;
  }

  /** Forgets and returns every summon whose time is up at {@code now}. */
  public List<Summon> expire(Instant now) {
    var expired =
        byEntity.values().stream().filter(summon -> !summon.until().isAfter(now)).toList();
    expired.forEach(summon -> byEntity.remove(summon.entity()));
    return expired;
  }

  /** Forgets and returns every summon, at shutdown. */
  public List<Summon> releaseAll() {
    var all = all();
    byEntity.clear();
    return all;
  }

  /** Every summon, oldest first. */
  public List<Summon> all() {
    return List.copyOf(byEntity.values());
  }

  /** True when no summon is tracked. */
  public boolean isEmpty() {
    return byEntity.isEmpty();
  }
}
