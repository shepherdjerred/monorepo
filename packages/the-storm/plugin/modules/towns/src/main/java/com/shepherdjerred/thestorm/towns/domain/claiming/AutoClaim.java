package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.util.Optional;
import java.util.UUID;

/**
 * Claiming a chunk by building in it, from {@code towns.yml}. A player who places enough solid
 * blocks in one unclaimed chunk that shares an edge with their holding's land tries to claim it.
 * This only decides when to try; the claim itself runs every rule in {@link Claiming}, so
 * permission, the limit, the buffer, regions and worlds still apply.
 *
 * @param blocks solid blocks a player must place in one unclaimed chunk before it is claimed
 */
public record AutoClaim(int blocks) {

  public AutoClaim {
    if (blocks < 1) {
      throw new IllegalArgumentException("autoClaim blocks must be at least 1");
    }
  }

  /**
   * Whether a member of {@code holding} who has placed {@code placed} solid blocks in {@code chunk}
   * should try to claim it: auto-claim is on for the holding, the count has reached {@link
   * #blocks}, nobody holds the chunk, and it shares an edge (not just a corner) with the holding's
   * land.
   */
  public boolean shouldClaim(Town holding, ChunkPos chunk, int placed, ClaimMap map) {
    return holding.autoClaim()
        && placed >= blocks
        && map.claimAt(chunk).isEmpty()
        && chunk.edgeNeighbours().stream()
            .flatMap(neighbour -> map.claimAt(neighbour).stream())
            .anyMatch(claim -> claim.townId().equals(holding.id()));
  }

  /**
   * Why {@code player} may not turn auto-claim on or off for {@code holding}, if they may not. A
   * town's owner and assistants may; on a camp, only the owner.
   */
  public static Optional<ClaimProblem> mayToggle(Town holding, UUID player) {
    var role =
        holding
            .roleOf(player)
            .orElseThrow(() -> new IllegalArgumentException("player is not a member"));
    var allowed = holding.isCamp() ? role == TownRole.OWNER : role.managesClaims();
    return allowed ? Optional.empty() : Optional.of(new ClaimProblem.CannotManageClaims(role));
  }
}
