package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.npcs.app.MarkerService;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.npcs.app.NpcTalk;
import com.shepherdjerred.thestorm.npcs.domain.Fixtures;
import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import com.shepherdjerred.thestorm.npcs.domain.npc.NpcDefinition;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.bukkit.damage.DamageSource;
import org.bukkit.entity.Horse;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityDismountEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/** Verifies companion horse/boat interaction forwarding, combat escalation, and zero drops. */
final class NpcMountListenerTest {

  private final NpcWorld world = mock(NpcWorld.class);
  private final NpcCombat combat = mock(NpcCombat.class);
  private final NpcTalk talk = mock(NpcTalk.class);
  private final MarkerService markers = mock(MarkerService.class);
  private final PluginManager events = mock(PluginManager.class);
  private final Horse horse = mock(Horse.class);
  private final LivingEntity riderEntity = mock(LivingEntity.class);
  private final Player player = mock(Player.class);
  private final NpcDefinition riderDef = mountedGuard();
  private NpcListener listener;

  private static NpcDefinition mountedGuard() {
    var base = Fixtures.npc("east-outrider");
    return new NpcDefinition(
        base.id(),
        base.name(),
        base.description(),
        base.skin(),
        base.home(),
        base.pose(),
        new Mount.Horse(
            Mount.Horse.Color.CHESTNUT, Mount.Horse.Style.WHITE, Mount.Horse.Armor.IRON),
        java.util.Set.of("guard"),
        base.schedule(),
        base.dialogue(),
        base.trainer(),
        base.season(),
        base.appearance());
  }

  @BeforeEach
  void setUp() {
    when(world.ready()).thenReturn(true);
    when(world.combat()).thenReturn(combat);
    when(world.npcOf(horse)).thenReturn(Optional.empty());
    when(world.riderOf(horse)).thenReturn(Optional.of(riderDef));
    when(world.isMount(horse)).thenReturn(true);
    when(world.available(riderDef.id())).thenReturn(true);
    when(world.entity(riderDef.id())).thenReturn(Optional.of(riderEntity));
    when(riderEntity.isValid()).thenReturn(true);
    listener = new NpcListener(world, talk, markers, events);
  }

  @Test
  void rightClickingCompanionHorseCancelsAndForwardsToRiderDialogue() {
    var click = new PlayerInteractEntityEvent(player, horse, EquipmentSlot.HAND);
    listener.onInteract(click);
    assertThat(click.isCancelled()).isTrue();
    var fired = ArgumentCaptor.forClass(NpcInteractEvent.class);
    verify(events).callEvent(fired.capture());
    assertThat(fired.getValue().npc().id()).isEqualTo(riderDef.id());
    verify(talk).talk(player, riderDef);
  }

  @Test
  void damagingCompanionHorseForwardsNonLethalHitToRiderCombat() {
    var mob = mock(Zombie.class);
    var damage = mock(EntityDamageByEntityEvent.class);
    when(damage.getEntity()).thenReturn(horse);
    when(damage.getFinalDamage()).thenReturn(4.0);
    when(damage.getDamager()).thenReturn(mob);
    when(damage.getDamageSource()).thenReturn(mock(DamageSource.class));

    listener.onDamage(damage);

    verify(combat).hit(riderDef, riderEntity, mob, false);
  }

  @Test
  void killingCompanionHorseClearsDropsAndLeavesRiderAlive() {
    var drops = new ArrayList<>(List.of(mock(ItemStack.class), mock(ItemStack.class)));
    var death = mock(EntityDeathEvent.class);
    when(death.getEntity()).thenReturn(horse);
    when(death.getDrops()).thenReturn(drops);

    listener.onDeathDrops(death);
    listener.onDeath(death);

    assertThat(drops).isEmpty();
    verify(death).setDroppedExp(0);
    verify(world).mountDied(horse);
    verify(world, never()).died(riderDef.id());
    verify(combat, never()).died(riderDef, horse, Optional.empty());
  }

  @Test
  void dismountReportsTheRiderAndCompanionBeforeTheNextTick() {
    listener.onDismount(new EntityDismountEvent(riderEntity, horse));

    verify(world).mountDismounted(riderEntity, horse);
  }
}
