package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * A damage-over-time curse that spreads (Plague): each time it ticks, every host still carrying it
 * passes it to the nearest creature within reach that has not had it yet, until it has had {@code
 * maxHosts} hosts. A host that died or was cured still counts toward the limit and never catches it
 * twice. Pure; the adapter says where each host is and which creatures may catch it.
 */
public final class Outbreak {

  /**
   * A creature that could catch the curse.
   *
   * @param id the creature
   * @param position where it is
   */
  public record Candidate(UUID id, Vec3 position) {}

  private final Set<UUID> hosts = new LinkedHashSet<>();
  private final int maxHosts;
  private final double reach;

  /**
   * An outbreak starting on {@code first}.
   *
   * @param maxHosts how many creatures it may ever have, {@code first} included
   * @param reach how far it jumps from a host, in blocks
   */
  public Outbreak(UUID first, int maxHosts, double reach) {
    if (maxHosts < 1 || !(reach > 0)) {
      throw new IllegalArgumentException("an outbreak needs hosts and reach");
    }
    this.maxHosts = maxHosts;
    this.reach = reach;
    hosts.add(first);
  }

  /**
   * One tick of spreading.
   *
   * @param carriers where each host still carrying the curse is, by id; hosts not listed do not
   *     spread
   * @param candidates creatures that may catch it now (the adapter has already screened them)
   * @return the newly infected, in the order they caught it
   */
  public List<UUID> spread(Map<UUID, Vec3> carriers, List<Candidate> candidates) {
    var caught = new ArrayList<UUID>();
    for (var host : List.copyOf(hosts)) {
      if (full()) {
        break;
      }
      var at = carriers.get(host);
      if (at == null) {
        continue;
      }
      nearest(at, candidates)
          .ifPresent(next -> {
            hosts.add(next.id());
            caught.add(next.id());
          });
    }
    return caught;
  }

  /** The nearest candidate within reach of {@code at} that has not had it; ties go to the first. */
  private Optional<Candidate> nearest(Vec3 at, List<Candidate> candidates) {
    Optional<Candidate> nearest = Optional.empty();
    var best = reach;
    for (var candidate : candidates) {
      var distance = candidate.position().distance(at);
      if (!hosts.contains(candidate.id())
          && distance <= best
          && (nearest.isEmpty() || distance < best)) {
        nearest = Optional.of(candidate);
        best = distance;
      }
    }
    return nearest;
  }

  /** Everyone who has had it, first host first. */
  public List<UUID> hosts() {
    return List.copyOf(hosts);
  }

  /** True once it has had all the hosts it may. */
  public boolean full() {
    return hosts.size() >= maxHosts;
  }

  /** How far it jumps, in blocks. */
  public double reach() {
    return reach;
  }
}
