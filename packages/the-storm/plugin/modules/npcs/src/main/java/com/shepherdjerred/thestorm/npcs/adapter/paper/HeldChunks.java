package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.Entity;

/**
 * The chunks NPCs stand in, kept loaded so NPCs are always present to be reconciled, clicked and
 * walked, even with nobody nearby. Main thread.
 */
public interface HeldChunks {

  /** Holds the authored chunks used for placement and routines. */
  void hold(Set<ChunkKey> chunks);

  /** Holds only chunks currently inhabited by active bodies, including their companions. */
  void holdOccupied(Set<ChunkKey> chunks);

  static Set<ChunkKey> occupiedBy(Stream<? extends Entity> bodies) {
    return bodies
        .filter(entity -> entity.isValid() && !entity.isDead())
        .map(Entity::getLocation)
        .map(at -> ChunkKey.of(at.getWorld().getKey().asString(), Mannequins.position(at)))
        .collect(Collectors.toUnmodifiableSet());
  }

  /** Releases every hold this has taken. */
  default void releaseAll() {
    hold(Set.of());
    holdOccupied(Set.of());
  }

  /** Holds through core's shared, reference-counted {@link ChunkTickets}. */
  static HeldChunks paper(Server server, ChunkTickets tickets) {
    return new Shared(server, tickets);
  }

  /** One hold per chunk on the shared tickets, so other modules' holds are never dropped. */
  final class Shared implements HeldChunks {

    private final Server server;
    private final ChunkTickets tickets;
    private final Map<ChunkKey, World> held = new HashMap<>();
    private Set<ChunkKey> authored = Set.of();
    private Set<ChunkKey> occupied = Set.of();

    Shared(Server server, ChunkTickets tickets) {
      this.server = server;
      this.tickets = tickets;
    }

    @Override
    public void hold(Set<ChunkKey> chunks) {
      if (!authored.equals(chunks)) {
        var next = Set.copyOf(chunks);
        refresh(next, occupied);
        authored = next;
      }
    }

    @Override
    public void holdOccupied(Set<ChunkKey> chunks) {
      if (!occupied.equals(chunks)) {
        var next = Set.copyOf(chunks);
        refresh(authored, next);
        occupied = next;
      }
    }

    private void refresh(Set<ChunkKey> authoredChunks, Set<ChunkKey> occupiedChunks) {
      var required = new HashSet<>(authoredChunks);
      required.addAll(occupiedChunks);
      // Acquire the body's new chunk before allowing its previous one to unload.
      for (var chunk : required) {
        held.computeIfAbsent(chunk, this::acquire);
      }
      for (var entry : Map.copyOf(held).entrySet()) {
        var chunk = entry.getKey();
        if (!required.contains(chunk)) {
          tickets.release(entry.getValue(), chunk.x(), chunk.z());
          held.remove(chunk);
        }
      }
    }

    private World acquire(ChunkKey chunk) {
      var world = server.getWorld(Mannequins.requireKey(chunk.world()));
      if (world == null) {
        throw new IllegalStateException("world " + chunk.world() + " is not loaded");
      }
      tickets.hold(world, chunk.x(), chunk.z());
      return world;
    }
  }
}
