package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

/**
 * Validates a whole square as one connected shape, including any existing claims in its interior.
 */
public final class ClaimPlanner {
  private final ClaimPolicy policy;
  private final ClaimLimits limits;

  public ClaimPlanner(Claiming claiming) {
    this.policy = claiming.policy();
    this.limits = claiming.limits();
  }

  public Result<ClaimPlan, List<ClaimProblem>> preview(
      ClaimAttempt attempt, int radius, Optional<ClaimPlan.Slot> outpost) {
    return preview(attempt, radius, outpost, false);
  }

  /** Staff may waive spacing and attachment for an ordinary claim, never take existing land. */
  public Result<ClaimPlan, List<ClaimProblem>> staff(
      ClaimAttempt attempt, int radius, boolean override) {
    return preview(attempt, radius, Optional.empty(), override);
  }

  private Result<ClaimPlan, List<ClaimProblem>> preview(
      ClaimAttempt attempt, int radius, Optional<ClaimPlan.Slot> outpost, boolean override) {
    int maximum = policy.expansion().maxRadius();
    if (radius < 0 || radius > maximum)
      return Result.err(List.of(new ClaimProblem.InvalidRadius(maximum)));
    var problem = new ClaimPermissionRule().check(attempt);
    if (problem.isPresent()) return Result.err(List.of(problem.orElseThrow()));
    return candidates(attempt, radius).flatMap(area -> plan(attempt, area, outpost, override));
  }

  private Result<ClaimSpacing.Area, List<ClaimProblem>> candidates(
      ClaimAttempt attempt, int radius) {
    var town = attempt.town();
    var map = attempt.map();
    var center = attempt.chunk();
    var added = new ArrayList<ChunkPos>();
    for (var candidate : center.square(radius)) {
      var here = map.claimAt(candidate);
      if (here.isPresent()) {
        if (!town.id().equals(here.orElseThrow().townId())) {
          return Result.err(List.of(new ClaimProblem.AlreadyClaimed(here.orElseThrow().townId())));
        }
        continue;
      }
      var region = map.regionOverlapping(candidate);
      if (region.isPresent())
        return Result.err(List.of(new ClaimProblem.InsideRegion(region.orElseThrow().name())));
      added.add(candidate);
    }
    if (added.isEmpty()) return Result.err(List.of(new ClaimProblem.AlreadyClaimed(town.id())));
    return Result.ok(new ClaimSpacing.Area(center, radius, added));
  }

  private record Site(boolean attached, boolean founding, boolean outpost) {}

  private Result<ClaimPlan, List<ClaimProblem>> plan(
      ClaimAttempt attempt,
      ClaimSpacing.Area area,
      Optional<ClaimPlan.Slot> outpost,
      boolean override) {
    var town = attempt.town();
    var map = attempt.map();
    var added = area.added();
    var owned = map.claimCount(town.id());
    var core = map.core(town.id());
    boolean attached =
        added.stream()
            .flatMap(chunk -> chunk.edgeNeighbours().stream())
            .flatMap(chunk -> map.claimAt(chunk).stream())
            .anyMatch(held -> town.id().equals(held.townId()));
    boolean founding = owned == 0 && core.isEmpty();
    var worldProblem =
        checkWorld(attempt, added, new Site(attached, founding, outpost.isPresent()));
    if (worldProblem.isPresent()) return Result.err(List.of(worldProblem.orElseThrow()));
    if (outpost.isPresent()) {
      if (town.isCamp()
          || !attempt.role().manages()
          || core.isEmpty()
          || owned == 0
          || attached
          || core.filter(added::contains).isPresent()) {
        return Result.err(List.of(new ClaimProblem.OutpostOnly()));
      }
    } else if (!override && !founding && !attached && core.filter(added::contains).isEmpty()) {
      return Result.err(List.of(new ClaimProblem.NotAdjacent()));
    }
    return price(attempt, area, outpost, override);
  }

  private Result<ClaimPlan, List<ClaimProblem>> price(
      ClaimAttempt attempt,
      ClaimSpacing.Area area,
      Optional<ClaimPlan.Slot> outpost,
      boolean override) {
    var town = attempt.town();
    var map = attempt.map();
    var added = area.added();
    int owned = map.claimCount(town.id());
    int allowance = limits.maxClaims(town);
    if (owned + added.size() > allowance) {
      if (town.isCamp()) {
        int townLimit =
            policy.limits().forLevel(Math.max(1, town.governorLevel()))
                + town.grants().bonusChunks();
        return Result.err(
            List.of(
                new ClaimProblem.CampLimitReached(
                    allowance, town.governorLevel() >= 1, townLimit)));
      }
      return Result.err(List.of(new ClaimProblem.LimitReached(allowance, 0)));
    }
    var nearest = ClaimSpacing.nearest(policy, map, town.id(), area);
    if (!override && nearest.isPresent() && nearest.orElseThrow().blocked()) {
      var other = nearest.orElseThrow();
      return Result.err(
          List.of(new ClaimProblem.TooCloseToTown(other.town(), other.minimum() - 1)));
    }
    var created =
        added.stream().map(chunk -> new Claim(chunk, town.id(), policy.newClaimFlags())).toList();
    return Result.ok(
        new ClaimPlan(
            new ClaimPlan.Selection(attempt.player(), town.id(), area.center(), area.radius()),
            created,
            new ClaimPlan.Limits(owned, allowance, nearest),
            outpost));
  }

  private Optional<ClaimProblem> checkWorld(ClaimAttempt attempt, List<ChunkPos> added, Site site) {
    String world = attempt.chunk().world();
    if (policy.worlds().contains(world)) return Optional.empty();
    if (!policy.expansion().nether().equals(world) || attempt.town().isCamp()) {
      return Optional.of(new ClaimProblem.WorldNotClaimable(world));
    }
    if (site.founding() || (!site.attached() && !site.outpost()))
      return Optional.of(new ClaimProblem.OutpostOnly());
    int width = policy.expansion().corridorWidth();
    return added.stream()
            .anyMatch(chunk ->
                (chunk.x() >= -width && chunk.x() < width)
                    || (chunk.z() >= -width && chunk.z() < width))
        ? Optional.of(new ClaimProblem.PublicRoute())
        : Optional.empty();
  }
}
