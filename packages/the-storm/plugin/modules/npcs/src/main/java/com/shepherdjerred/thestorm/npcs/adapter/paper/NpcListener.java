package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.core.players.CombatSource;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import com.shepherdjerred.thestorm.npcs.app.MarkerService;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.npcs.app.NpcRef;
import com.shepherdjerred.thestorm.npcs.app.NpcTalk;
import com.shepherdjerred.thestorm.npcs.domain.NpcsCopy;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import net.citizensnpcs.api.event.NPCRightClickEvent;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityDismountEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.ItemMergeEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.PluginManager;

/** NPC interactions, gifts, accepted attacks, next-dawn deaths, chunk loads and quits. */
final class NpcListener implements Listener {

  private final NpcWorld world;
  private final NpcTalk talk;
  private final MarkerService markers;
  private final PluginManager events;

  NpcListener(NpcWorld world, NpcTalk talk, MarkerService markers, PluginManager events) {
    this.world = world;
    this.talk = talk;
    this.markers = markers;
    this.events = events;
  }

  /** Right-clicking an NPC (or its companion mount) fires {@link NpcInteractEvent} and dialogue. */
  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onInteract(PlayerInteractEntityEvent event) {
    var clicked = event.getRightClicked();
    if (clicked.hasMetadata("NPC")) return;
    var npc = targetNpc(clicked);
    if (npc.isEmpty()) {
      return;
    }
    event.setCancelled(true);
    // The off hand fires a second event for the same click.
    if (event.getHand() != EquipmentSlot.HAND) {
      return;
    }
    interact(event.getPlayer(), npc.get());
  }

  /** Prevents vanilla mounting or horse-inventory opening on Citizens companion mounts. */
  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onCitizensMountInteract(PlayerInteractEntityEvent event) {
    var clicked = event.getRightClicked();
    if (clicked.hasMetadata("NPC") && world.isMount(clicked)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onCitizensInteract(NPCRightClickEvent event) {
    var npc = targetNpc(event.getNPC().getEntity());
    if (npc.isEmpty()) return;
    event.setCancelled(true);
    interact(event.getClicker(), npc.get());
  }

  private java.util.Optional<NpcDefinition> targetNpc(Entity entity) {
    return world.npcOf(entity).or(() -> world.riderOf(entity));
  }

  private void interact(Player player, NpcDefinition npc) {
    if (!world.available(npc.id())) {
      player.sendMessage(
          HouseStyle.info(npc.name(), Component.text(NpcsCopy.talkUnavailableNow())));
      return;
    }
    var interact = new NpcInteractEvent(player, NpcRef.of(npc));
    events.callEvent(interact);
    if (!interact.isCancelled()) {
      talk.talk(player, npc);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onGiftPickup(PlayerAttemptPickupItemEvent event) {
    var item = event.getItem();
    if (NpcGiftDrops.isGift(item) && !event.getPlayer().getUniqueId().equals(item.getOwner())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onGiftMobPickup(EntityPickupItemEvent event) {
    if (!(event.getEntity() instanceof Player) && NpcGiftDrops.isGift(event.getItem())) {
      event.setCancelled(true);
    }
  }

  /** Keep the protected pickup exception on the gift when identical items touch. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onGiftMerge(ItemMergeEvent event) {
    if (NpcGiftDrops.isGift(event.getEntity()) != NpcGiftDrops.isGift(event.getTarget())) {
      event.setCancelled(true);
    }
  }

  /** Briefly protect saved entities while their combat state loads. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onLoadingDamage(EntityDamageEvent event) {
    if (!world.ready()
        && (world.npcOf(event.getEntity()).isPresent() || world.isMount(event.getEntity()))) {
      // A saved NPC must not die before its durable absence can be recorded.
      event.setCancelled(true);
    }
  }

  /** Records offenses only after combat protection has accepted the hit. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (!world.ready() || event.getFinalDamage() <= 0) {
      return;
    }
    var direct = world.npcOf(event.getEntity());
    if (direct.isPresent()) {
      CombatSource.attacker(event)
          .ifPresent(attacker -> {
            var victim = (LivingEntity) event.getEntity();
            world
                .combat()
                .hit(direct.get(), victim, attacker, event.getFinalDamage() >= victim.getHealth());
          });
      return;
    }
    world
        .riderOf(event.getEntity())
        .ifPresent(riderNpc ->
            world
                .entity(riderNpc.id())
                .filter(LivingEntity::isValid)
                .ifPresent(riderEntity ->
                    CombatSource.attacker(event)
                        .ifPresent(attacker ->
                            world.combat().hit(riderNpc, riderEntity, attacker, false))));
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onDeathDrops(EntityDeathEvent event) {
    if (world.npcOf(event.getEntity()).isPresent() || world.isMount(event.getEntity())) {
      event.getDrops().clear();
      event.setDroppedExp(0);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDismount(EntityDismountEvent event) {
    world.mountDismounted(event.getEntity(), event.getDismounted());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDeath(EntityDeathEvent event) {
    world.mountDied(event.getEntity());
    world
        .npcOf(event.getEntity())
        .ifPresent(npc -> {
          world
              .combat()
              .died(
                  npc,
                  event.getEntity(),
                  CombatSource.attacker(event.getDamageSource())
                      .or(() -> java.util.Optional.ofNullable(event.getEntity().getKiller())));
          world.died(npc.id());
        });
  }

  @EventHandler
  void onEntitiesLoad(EntitiesLoadEvent event) {
    world.entitiesLoaded(event.getEntities());
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    world.withAmbience(
        (ambience, now) -> ambience.quietPlayer(event.getPlayer().getUniqueId(), now));
  }

  @EventHandler
  void onQuit(PlayerQuitEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    talk.forget(event.getPlayer());
    markers.forget(event.getPlayer());
    world.withAmbience((ambience, now) -> ambience.forgetPlayer(event.getPlayer().getUniqueId()));
  }
}
