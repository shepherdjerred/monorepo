package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import com.shepherdjerred.thestorm.npcs.domain.movement.Observation.Travel;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;

/**
 * Entity and navigation boundary; production uses Citizens, tests supply server-independent bodies.
 */
public interface NpcBodies {
  /** Starts reconciliation when ready and reports current bodies restored by chunk loads. */
  void start(Runnable reconcile, Consumer<LivingEntity> rebind);

  boolean ready();

  List<LivingEntity> all();

  /** Current chunks of active story NPCs and their spawned companion mounts. */
  Set<ChunkKey> occupiedChunks(Set<String> active);

  LivingEntity spawn(NpcDefinition definition, Location home);

  /** Applies the definition and returns the active body, which may change on rename. */
  LivingEntity dress(LivingEntity entity, NpcDefinition definition);

  /** Checks the destination for the rider and its companion mount, when present. */
  default Optional<String> placementProblem(Location at, Mount mount) {
    return NpcPlacement.problem(at, mount).map(NpcPlacement.Problem::toString);
  }

  Optional<Spawned> read(Entity entity);

  Optional<String> savedHome(LivingEntity entity);

  /** Records the assigned home and restores a recreated body's per-entity metadata. */
  void track(LivingEntity entity, NpcDefinition definition);

  void remove(LivingEntity entity);

  /** Removes an unsafe body from the world while retaining its registry identity for retry. */
  void suspend(LivingEntity entity);

  void navigate(LivingEntity entity, Location destination, boolean authored, Mount mount);

  /** Observes an active Citizens route, including the time it is still being planned. */
  Travel travel(LivingEntity entity, boolean planning);

  void stop(LivingEntity entity);

  /**
   * Teleports {@code entity} (and its live companion mount, if riding one) to {@code destination}.
   */
  boolean teleport(LivingEntity entity, Location destination);

  /** Returns the vehicle's location when mounted on a companion horse/boat, else the rider's. */
  Location feet(LivingEntity entity);

  /**
   * Whether {@code entity} has reached {@code destination}: horizontal <= 0.9 and |dy| <= 1.0 when
   * mounted, or an exact or confirmed near completion when on foot.
   */
  boolean hasArrived(LivingEntity entity, Location destination);

  /** Returns the rider NPC id if {@code entity} is a companion mount. */
  Optional<String> riderOf(Entity entity);

  /** Despawns and destroys any companion mount owned by {@code npcId}. */
  void cleanupMount(String npcId);

  /** Whether {@code entity} rides its live companion mount. */
  boolean mounted(LivingEntity entity);

  /** Disables automatic mounting after a real dismount. Returns false during a mounted teleport. */
  boolean pauseRemount(LivingEntity entity);

  /** Gives {@code entity} its {@code definition}'s companion mount again, where it stands. */
  void remount(LivingEntity entity, NpcDefinition definition);

  void face(LivingEntity entity, Location destination);

  void pose(LivingEntity entity, NpcPose pose);

  /** Called only after all replacements reconcile successfully. */
  void removeLegacy(List<Entity> entities);
}
