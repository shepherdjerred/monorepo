package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Optional;

/** Removing a bridge must not split a town's edge-connected land. */
final class ConnectedRemovalRule implements ClaimRule {

  @Override
  public Optional<ClaimProblem> check(ClaimAttempt attempt) {
    var map = attempt.map();
    var town = attempt.town().id();
    if (map.claimAt(attempt.chunk()).filter(claim -> claim.townId().equals(town)).isEmpty()) {
      return Optional.empty();
    }
    if (map.core(town).filter(attempt.chunk()::equals).isPresent() && map.claimCount(town) > 1) {
      return Optional.of(new ClaimProblem.FixedCenter());
    }
    // Only the edge-neighbors of the removed chunk must still reach one another.
    // A separate outpost, even in the same world, is not part of this component.
    var remaining =
        attempt.chunk().edgeNeighbours().stream()
            .filter(n -> map.claimAt(n).filter(c -> c.townId().equals(town)).isPresent())
            .toList();
    if (remaining.size() < 2) {
      return Optional.empty();
    }
    var queue = new ArrayDeque<ChunkPos>();
    queue.add(remaining.getFirst());
    return reachable(attempt, queue).containsAll(remaining)
        ? Optional.empty()
        : Optional.of(new ClaimProblem.WouldDisconnect());
  }

  private static java.util.Set<ChunkPos> reachable(
      ClaimAttempt attempt, ArrayDeque<ChunkPos> queue) {
    var map = attempt.map();
    var town = attempt.town().id();
    var visited = new HashSet<ChunkPos>();
    while (!queue.isEmpty()) {
      var chunk = queue.removeFirst();
      if (chunk.equals(attempt.chunk()) || !visited.add(chunk)) {
        continue;
      }
      for (var neighbour : chunk.edgeNeighbours()) {
        if (!neighbour.equals(attempt.chunk())
            && !visited.contains(neighbour)
            && map.claimAt(neighbour).filter(claim -> claim.townId().equals(town)).isPresent()) {
          queue.addLast(neighbour);
        }
      }
    }
    return visited;
  }
}
