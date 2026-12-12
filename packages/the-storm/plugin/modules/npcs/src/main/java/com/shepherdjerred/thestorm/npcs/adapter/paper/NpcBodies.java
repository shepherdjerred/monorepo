package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcPose;
import com.shepherdjerred.thestorm.npcs.domain.reconcile.Reconciler.Spawned;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;

/**
 * Entity and navigation boundary; production uses Citizens, tests supply server-independent bodies.
 */
public interface NpcBodies {
  /** Starts reconciliation after the body's registry is ready. */
  void start(Runnable reconcile);

  boolean ready();

  List<LivingEntity> all();

  LivingEntity spawn(NpcDefinition definition);

  /** Applies the definition and returns the active body, which may change on rename. */
  LivingEntity dress(LivingEntity entity, NpcDefinition definition);

  Optional<Spawned> read(Entity entity);

  Optional<String> savedHome(LivingEntity entity);

  /** Records the assigned home and gives Storm's dawn ledger sole control over respawning. */
  void track(LivingEntity entity, String home);

  void remove(LivingEntity entity);

  void navigate(LivingEntity entity, Location destination);

  void stop(LivingEntity entity);

  /**
   * Teleports {@code entity} (and its live companion mount, if riding one) to {@code destination}.
   */
  boolean teleport(LivingEntity entity, Location destination);

  /** Returns the vehicle's location when mounted on a companion horse/boat, else the rider's. */
  Location feet(LivingEntity entity);

  /**
   * Whether {@code entity} has reached {@code destination}: horizontal <= 0.9 and |dy| <= 1.0 when
   * mounted, or 3D distance <= 0.2 when on foot.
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
