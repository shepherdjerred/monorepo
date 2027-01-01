package com.shepherdjerred.thestorm.towns.domain.claiming;

import static java.util.stream.Collectors.toCollection;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/** Validates removal of an entire square as one change to a holding. */
public final class ClaimRemoval {

  private ClaimRemoval() {}

  /** The exact claims to remove. The caller bounds the square before planning. */
  public static Result<List<Claim>, List<ClaimProblem>> preview(
      ClaimAttempt attempt, int radius, boolean override) {
    var selection = attempt.chunk().square(radius);
    var claims = new ArrayList<Claim>();
    for (var chunk : selection) {
      var held = attempt.map().claimAt(chunk);
      if (held.isEmpty()) {
        return Result.err(List.of(new ClaimProblem.NotClaimed()));
      }
      var claim = held.orElseThrow();
      if (!claim.townId().equals(attempt.town().id())) {
        return Result.err(List.of(new ClaimProblem.OwnedByOtherTown(claim.townId())));
      }
      claims.add(claim);
    }
    var problem = check(attempt, Set.copyOf(selection), override);
    return problem.isPresent()
        ? Result.err(List.of(problem.orElseThrow()))
        : Result.ok(List.copyOf(claims));
  }

  static Optional<ClaimProblem> check(
      ClaimAttempt attempt, Set<ChunkPos> removed, boolean override) {
    var map = attempt.map();
    var town = attempt.town().id();
    if (map.core(town).filter(removed::contains).isPresent()
        && map.claimCount(town) > removed.size()) {
      return Optional.of(new ClaimProblem.FixedCenter());
    }
    if (!override && disconnects(attempt, removed)) {
      return Optional.of(new ClaimProblem.WouldDisconnect());
    }
    return Optional.empty();
  }

  private static boolean disconnects(ClaimAttempt attempt, Set<ChunkPos> removed) {
    // A fully held square was connected, so every owned neighbor touched the same component.
    // Existing outposts outside that component do not affect the check.
    var border =
        removed.stream()
            .flatMap(chunk -> chunk.edgeNeighbours().stream())
            .filter(chunk -> !removed.contains(chunk) && heldByTown(attempt, chunk))
            .collect(toCollection(HashSet::new));
    if (border.size() < 2) {
      return false;
    }
    var start = border.iterator().next();
    var queue = new ArrayDeque<ChunkPos>();
    var visited = new HashSet<ChunkPos>();
    queue.add(start);
    visited.add(start);
    while (!queue.isEmpty()) {
      var chunk = queue.removeFirst();
      border.remove(chunk);
      if (border.isEmpty()) {
        return false;
      }
      for (var neighbor : chunk.edgeNeighbours()) {
        if (!removed.contains(neighbor) && heldByTown(attempt, neighbor) && visited.add(neighbor)) {
          queue.addLast(neighbor);
        }
      }
    }
    return true;
  }

  private static boolean heldByTown(ClaimAttempt attempt, ChunkPos chunk) {
    return attempt
        .map()
        .claimAt(chunk)
        .filter(claim -> claim.townId().equals(attempt.town().id()))
        .isPresent();
  }
}
