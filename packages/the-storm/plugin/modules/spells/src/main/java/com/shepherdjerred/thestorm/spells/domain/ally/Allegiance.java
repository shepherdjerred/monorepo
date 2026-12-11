package com.shepherdjerred.thestorm.spells.domain.ally;

import java.util.Optional;
import java.util.UUID;

/**
 * Who counts as a caster's ally for spells that help (Air Bubble, Rally): the caster, members of
 * the caster's town, and creatures the caster has tamed. There is no party system; a town is the
 * group a player chose. Strangers, members of other towns and other players' pets are never allies.
 */
public final class Allegiance {

  private Allegiance() {}

  /**
   * Someone near the caster.
   *
   * @param id their entity id
   * @param town their town, for a player in one
   * @param owner who tamed them, for a tamed creature
   */
  public record Candidate(UUID id, Optional<UUID> town, Optional<UUID> owner) {

    /** A player, in {@code town} if any. */
    public static Candidate player(UUID id, Optional<UUID> town) {
      return new Candidate(id, town, Optional.empty());
    }

    /** A creature, tamed by {@code owner} if any. */
    public static Candidate creature(UUID id, Optional<UUID> owner) {
      return new Candidate(id, Optional.empty(), owner);
    }
  }

  /** True when {@code candidate} is an ally of {@code caster}, who is in {@code casterTown}. */
  public static boolean isAlly(UUID caster, Optional<UUID> casterTown, Candidate candidate) {
    if (candidate.id().equals(caster)) {
      return true;
    }
    if (candidate.owner().filter(caster::equals).isPresent()) {
      return true;
    }
    return casterTown.isPresent() && candidate.town().equals(casterTown);
  }
}
