package com.shepherdjerred.thestorm.core.players;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.persistence.PersistentDataType;

/** Cancels human/NPC combat before modules can record an offense, combat tag, or lethal hit. */
public record NpcDamageGuard(SealedWorlds sealed, Predicate<UUID> protects) implements Listener {
  private static final NamespacedKey STORY_NPC = new NamespacedKey("thestorm", "npc");

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onDamage(EntityDamageEvent event) {
    var victim = event.getEntity();
    if (sealed.isSealed(victim.getWorld())) return;
    CombatSource.attacker(event)
        .ifPresent(attacker -> {
          if ((isNpc(victim) && protectsHuman(attacker, protects))
              || (isNpc(attacker) && protectsHuman(victim, protects))) event.setCancelled(true);
        });
  }

  private static boolean isNpc(Entity entity) {
    return entity.hasMetadata("NPC")
        || (entity instanceof Mannequin
            && entity.getPersistentDataContainer().has(STORY_NPC, PersistentDataType.STRING));
  }

  public static boolean protectsHuman(Entity entity, Predicate<UUID> protects) {
    if (entity instanceof Tameable pet) {
      var owner = pet.getOwnerUniqueId();
      return owner != null && protects.test(owner);
    }
    return entity instanceof Player human
        && Humans.isHuman(human)
        && protects.test(human.getUniqueId());
  }
}
