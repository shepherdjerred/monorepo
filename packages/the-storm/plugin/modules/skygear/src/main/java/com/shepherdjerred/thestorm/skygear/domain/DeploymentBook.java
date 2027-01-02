package com.shepherdjerred.thestorm.skygear.domain;

import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;

/** Every bridge and vent, standing or owed to its owner, and which of them holds each block. */
public final class DeploymentBook {

  /** Why a vent may not be placed. */
  public enum VentProblem {
    TOO_MANY,
    TOO_CLOSE
  }

  private final Map<UUID, Deployment> standing = new LinkedHashMap<>();
  private final Map<UUID, Deployment> owed = new LinkedHashMap<>();
  private final Map<String, Map<Cell, UUID>> blocks = new HashMap<>();
  private final Map<ChunkAt, Set<UUID>> chunks = new HashMap<>();

  private record ChunkAt(String world, int x, int z) {
    static ChunkAt of(Deployment built, Piece piece) {
      return new ChunkAt(built.site().world(), piece.at().chunkX(), piece.at().chunkZ());
    }
  }

  /** Records {@code built} as standing. Its serial number must not already be standing. */
  public void stand(Deployment built) {
    if (standing.putIfAbsent(built.id(), built) != null) {
      throw new IllegalStateException("already standing: " + built.id());
    }
    owed.remove(built.id());
    var world = blocks.computeIfAbsent(built.site().world(), ignored -> new HashMap<>());
    for (var piece : built.site().pieces()) {
      world.put(piece.at(), built.id());
      chunks.computeIfAbsent(ChunkAt.of(built, piece), ignored -> new HashSet<>()).add(built.id());
    }
  }

  /** Its blocks are gone, or about to be, and its owner is owed the item. */
  public void owe(Deployment built) {
    forget(built.id());
    owed.put(built.id(), built);
  }

  /** Neither standing nor owed any more. */
  public void forget(UUID id) {
    owed.remove(id);
    var built = standing.remove(id);
    if (built != null) {
      var world = blocks.getOrDefault(built.site().world(), new HashMap<>());
      for (var piece : built.site().pieces()) {
        world.remove(piece.at(), id);
        chunks.computeIfPresent(ChunkAt.of(built, piece), (_, ids) -> without(ids, id));
      }
    }
  }

  private static @Nullable Set<UUID> without(Set<UUID> ids, UUID id) {
    ids.remove(id);
    return ids.isEmpty() ? null : ids;
  }

  /** What stands at least partly in a chunk. */
  public List<Deployment> in(String world, int chunkX, int chunkZ) {
    return chunks.getOrDefault(new ChunkAt(world, chunkX, chunkZ), Set.of()).stream()
        .flatMap(id -> standing(id).stream())
        .toList();
  }

  public Optional<Deployment> standing(UUID id) {
    return Optional.ofNullable(standing.get(id));
  }

  public Collection<Deployment> standing() {
    return List.copyOf(standing.values());
  }

  /** What holds the block {@code at}. */
  public Optional<Deployment> at(String world, Cell at) {
    return Optional.ofNullable(blocks.getOrDefault(world, Map.of()).get(at))
        .flatMap(this::standing);
  }

  public List<Deployment> owedTo(UUID owner) {
    return owed.values().stream().filter(built -> built.owner().equals(owner)).toList();
  }

  public Set<UUID> creditors() {
    return owed.values().stream().map(Deployment::owner).collect(Collectors.toUnmodifiableSet());
  }

  public List<Deployment> of(UUID owner) {
    return standing.values().stream().filter(built -> built.owner().equals(owner)).toList();
  }

  /** Whether {@code owner} may put a vent at {@code at}, by number and by distance. */
  public Optional<VentProblem> ventProblem(
      GearConfig.Vents limits, UUID owner, String world, Cell at) {
    var vents =
        standing.values().stream().filter(built -> built.kind() == GearKind.UPDRAFT_VENT).toList();
    if (vents.stream().filter(vent -> vent.owner().equals(owner)).count() >= limits.perPlayer()) {
      return Optional.of(VentProblem.TOO_MANY);
    }
    return vents.stream()
            .filter(vent -> vent.site().world().equals(world))
            .anyMatch(vent -> vent.first().distance(at) < limits.apart())
        ? Optional.of(VentProblem.TOO_CLOSE)
        : Optional.empty();
  }
}
