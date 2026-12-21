package com.shepherdjerred.thestorm.arena.domain.upgrade;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Random;
import java.util.Set;
import java.util.random.RandomGenerator;

/**
 * One fighter's run-scoped progression inside a Colosseum match: boss Heart Containers, reroll
 * tokens, owned rule-bending perks and pending care package drafts.
 */
public final class CarePackageState {

  public static final double BASE_MAX_HEALTH = 20.0;
  public static final double HEART_CONTAINER_HP = 2.0;
  public static final double COLOSSUS_BONUS_HP = 8.0;
  public static final double CRUCIBLE_SACRIFICE_HP = 6.0;
  public static final double VEX_MAX_HEALTH_CAP = 14.0;
  public static final double MIN_MAX_HEALTH = 8.0;

  private final EnumSet<CarePackagePerk> owned = EnumSet.noneOf(CarePackagePerk.class);
  private final ArrayDeque<CarePackageDraft> pending = new ArrayDeque<>();
  private int heartContainers;
  private int rerolls = 1;

  /** What a fighter receives when they claim one option from their current draft. */
  public record Claimed(CarePackageDraft draft, CarePackagePerk perk) {}

  public int heartContainers() {
    return heartContainers;
  }

  public int rerolls() {
    return rerolls;
  }

  public Set<CarePackagePerk> owned() {
    return Set.copyOf(owned);
  }

  public boolean has(CarePackagePerk perk) {
    return owned.contains(perk);
  }

  public int pendingCount() {
    return pending.size();
  }

  public Optional<CarePackageDraft> current() {
    return Optional.ofNullable(pending.peekFirst());
  }

  /** Defeating a boss permanently grants +1 Heart Container and +1 Reroll token for this run. */
  public void grantBossHeart() {
    heartContainers++;
    rerolls++;
  }

  /** Rolls and queues a care package for {@code wave}. */
  public CarePackageDraft enqueue(int wave, boolean boss, RandomGenerator random) {
    var tier = CarePackageTier.forWave(wave, boss);
    var draft = new CarePackageDraft(wave, tier, roll(tier, Set.of(), random));
    pending.addLast(draft);
    return draft;
  }

  /**
   * Spends one reroll token to replace the current draft's options in-place, preferring options
   * different from the current roll when available.
   */
  public Optional<CarePackageDraft> reroll(RandomGenerator random) {
    var head = pending.peekFirst();
    if (head == null || rerolls <= 0) {
      return Optional.empty();
    }
    rerolls--;
    pending.removeFirst();
    var rolled =
        new CarePackageDraft(
            head.wave(), head.tier(), roll(head.tier(), Set.copyOf(head.options()), random));
    pending.addFirst(rolled);
    return Optional.of(rolled);
  }

  /** Claims choice {@code index} from the oldest pending draft, if present and in bounds. */
  public Optional<Claimed> claim(int index) {
    var head = pending.peekFirst();
    if (head == null || index < 0 || index >= head.options().size()) {
      return Optional.empty();
    }
    pending.removeFirst();
    var chosen = head.options().get(index);
    if (!chosen.repeatable()) {
      owned.add(chosen);
    }
    return Optional.of(new Claimed(head, chosen));
  }

  /** Target max health in HP points (2 HP = 1 heart) given heart containers and active perks. */
  public double targetMaxHealth() {
    var hp = BASE_MAX_HEALTH + heartContainers * HEART_CONTAINER_HP;
    if (owned.contains(CarePackagePerk.COLOSSUS_FRAME)) {
      hp += COLOSSUS_BONUS_HP;
    }
    if (owned.contains(CarePackagePerk.NETHERITE_CRUCIBLE)) {
      hp -= CRUCIBLE_SACRIFICE_HP;
    }
    if (owned.contains(CarePackagePerk.VEX_FORM)) {
      hp = Math.min(hp, VEX_MAX_HEALTH_CAP);
    }
    return Math.max(MIN_MAX_HEALTH, hp);
  }

  /** Exact additive modifier to apply on top of vanilla 20 HP. */
  public double maxHealthDelta() {
    return targetMaxHealth() - BASE_MAX_HEALTH;
  }

  private List<CarePackagePerk> roll(
      CarePackageTier tier, Set<CarePackagePerk> avoid, RandomGenerator random) {
    var picked = new ArrayList<CarePackagePerk>(CarePackageDraft.CHOICES);
    fill(picked, eligible(CarePackagePerk.inTier(tier), avoid), random);
    if (picked.size() < CarePackageDraft.CHOICES) {
      fill(picked, eligible(CarePackagePerk.inTier(tier), Set.of()), random);
    }
    for (var fallbackTier : fallbackOrder(tier)) {
      if (picked.size() >= CarePackageDraft.CHOICES) {
        break;
      }
      fill(picked, eligible(CarePackagePerk.inTier(fallbackTier), avoid), random);
      if (picked.size() < CarePackageDraft.CHOICES) {
        fill(picked, eligible(CarePackagePerk.inTier(fallbackTier), Set.of()), random);
      }
    }
    if (picked.isEmpty()) {
      picked.add(CarePackagePerk.GLADIATORS_SATCHEL);
    }
    return List.copyOf(picked);
  }

  private List<CarePackagePerk> eligible(List<CarePackagePerk> pool, Set<CarePackagePerk> avoid) {
    return pool.stream()
        .filter(perk -> perk.repeatable() || !owned.contains(perk))
        .filter(perk -> perk.conflictsWith().filter(owned::contains).isEmpty())
        .filter(perk -> !avoid.contains(perk))
        .toList();
  }

  private static void fill(
      List<CarePackagePerk> picked, List<CarePackagePerk> candidates, RandomGenerator random) {
    var shuffled = new ArrayList<>(candidates);
    Collections.shuffle(shuffled, Random.from(random));
    for (var perk : shuffled) {
      if (picked.size() >= CarePackageDraft.CHOICES) {
        return;
      }
      if (!picked.contains(perk) && perk.conflictsWith().filter(picked::contains).isEmpty()) {
        picked.add(perk);
      }
    }
  }

  private static List<CarePackageTier> fallbackOrder(CarePackageTier tier) {
    return switch (tier) {
      case IRON -> List.of(CarePackageTier.DIAMOND, CarePackageTier.NETHERITE);
      case DIAMOND -> List.of(CarePackageTier.IRON, CarePackageTier.NETHERITE);
      case NETHERITE -> List.of(CarePackageTier.DIAMOND, CarePackageTier.IRON);
    };
  }
}
