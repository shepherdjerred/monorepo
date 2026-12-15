package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.MountWatch;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.Collection;
import java.util.function.Consumer;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;

/** Tracks dismounted companions and safely remounts riders at dawn. */
final class NpcMounts {

  record Rider(NpcDefinition definition, LivingEntity entity) {}

  private final NpcBodies bodies;
  private final MountWatch watch = new MountWatch();

  NpcMounts(NpcBodies bodies) {
    this.bodies = bodies;
  }

  void forget(String npcId) {
    watch.forget(npcId);
  }

  void dismounted(Rider rider, Entity mount, Runnable pause) {
    if (rider.entity().isValid() && bodies.pauseRemount(rider.entity())) {
      pause.run();
      watch.dismounted(
          rider.definition().id(), AmbientDirector.worldDay(mount.getWorld().getFullTime()));
    }
  }

  void remountAtDawn(Collection<Rider> riders, Consumer<String> pause) {
    for (var rider : riders) {
      var id = rider.definition().id();
      if (rider.definition().mount() instanceof Mount.None || !rider.entity().isValid()) {
        watch.forget(id);
        continue;
      }
      var day = AmbientDirector.worldDay(rider.entity().getWorld().getFullTime());
      if (watch.shouldRemount(id, bodies.mounted(rider.entity()), day)) {
        var at = bodies.feet(rider.entity());
        if (bodies.placementProblem(at, rider.definition().mount()).isEmpty()) {
          pause.accept(id);
          bodies.remount(rider.entity(), rider.definition());
        } else {
          watch.dismounted(id, day - 1);
        }
      }
    }
  }
}
