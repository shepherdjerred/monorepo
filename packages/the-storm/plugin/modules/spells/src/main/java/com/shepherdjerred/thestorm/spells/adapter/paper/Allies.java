package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.spells.domain.ally.Allegiance;
import com.shepherdjerred.thestorm.towns.app.TownMembership;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;

/**
 * Finds a caster's allies for helpful spells ({@link Allegiance}): the caster, online members of
 * their town and creatures they have tamed, within a radius in the caster's world. Town membership
 * comes from the towns module's {@link TownMembership} port; without it (towns disabled) only the
 * caster and their pets count. NPC bodies and spectators are never allies. Main thread only.
 */
public final class Allies {

  private final Optional<TownMembership> towns;
  private final DuelMagic duels;

  public Allies(Optional<TownMembership> towns) {
    this(towns, new DuelMagic(new Services()));
  }

  Allies(Optional<TownMembership> towns, DuelMagic duels) {
    this.towns = towns;
    this.duels = duels;
  }

  /**
   * {@code caster} and their allies within {@code radius}, the caster first, then nearest first.
   */
  public List<LivingEntity> around(Player caster, double radius) {
    Entity body = caster;
    var centre = body.getLocation();
    var casterTown = town(caster.getUniqueId());
    return centre
        .getWorld()
        .getNearbyLivingEntities(
            centre, radius, entity -> entity.getLocation().distance(centre) <= radius)
        .stream()
        .filter(entity -> entity.equals(caster) || eligible(entity))
        .filter(entity -> allied(caster, casterTown, entity))
        .sorted(
            Comparator.comparing((LivingEntity entity) -> !entity.equals(caster))
                .thenComparingDouble(entity -> entity.getLocation().distanceSquared(centre)))
        .toList();
  }

  private static boolean eligible(LivingEntity entity) {
    if (!entity.isValid() || entity.isDead()) {
      return false;
    }
    return !(entity instanceof Player player)
        || (Humans.isHuman(player) && player.getGameMode() != GameMode.SPECTATOR);
  }

  private Allegiance.Candidate candidate(LivingEntity entity) {
    if (entity instanceof Player player) {
      return Allegiance.Candidate.player(player.getUniqueId(), town(player.getUniqueId()));
    }
    var owner =
        entity instanceof Tameable pet && pet.isTamed()
            ? Optional.ofNullable(pet.getOwnerUniqueId())
            : Optional.<UUID>empty();
    return Allegiance.Candidate.creature(entity.getUniqueId(), owner);
  }

  private Optional<UUID> town(UUID player) {
    return towns.flatMap(membership -> membership.townIdOf(player));
  }

  // Spells batch 4

  /** True when {@code entity} is {@code caster} or one of their allies, wherever it stands. */
  public boolean includes(Player caster, LivingEntity entity) {
    return (entity.equals(caster) || eligible(entity))
        && allied(caster, town(caster.getUniqueId()), entity);
  }

  private boolean allied(Player caster, Optional<UUID> town, LivingEntity entity) {
    var id = caster.getUniqueId();
    if (duels.participating(id) || duels.participating(entity.getUniqueId())) {
      return entity instanceof Player && duels.permits(id, entity.getUniqueId(), true);
    }
    return Allegiance.isAlly(id, town, candidate(entity));
  }
}
