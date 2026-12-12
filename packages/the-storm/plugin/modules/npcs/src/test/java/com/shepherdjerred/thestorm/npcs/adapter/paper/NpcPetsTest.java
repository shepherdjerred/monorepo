package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.npcs.app.NpcCatalog;
import com.shepherdjerred.thestorm.npcs.domain.content.Content;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Cat;
import org.bukkit.entity.Player;
import org.bukkit.entity.Wolf;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;

final class NpcPetsTest {
  @Test
  void onlyAnimalsWithTheNpcPetMarkerAreProtectedFromPlayerInteraction() {
    var pets = pets();
    var player = mock(Player.class);
    var pet = mock(Cat.class);
    var wild = mock(Cat.class);
    var protectedData = petData();
    when(pet.getPersistentDataContainer()).thenReturn(protectedData);
    when(wild.getPersistentDataContainer()).thenReturn(mock(PersistentDataContainer.class));
    var petInteraction = new PlayerInteractEntityEvent(player, pet, EquipmentSlot.HAND);
    var wildInteraction = new PlayerInteractEntityEvent(player, wild, EquipmentSlot.HAND);

    pets.onInteraction(petInteraction);
    pets.onInteraction(wildInteraction);

    assertThat(petInteraction.isCancelled()).isTrue();
    assertThat(wildInteraction.isCancelled()).isFalse();
  }

  @Test
  void aPetAttackDoesNoDamage() {
    var pet = mock(Wolf.class);
    var target = mock(Player.class);
    var attack = mock(EntityDamageByEntityEvent.class);
    var protectedData = petData();
    when(pet.getPersistentDataContainer()).thenReturn(protectedData);
    when(target.getPersistentDataContainer()).thenReturn(mock(PersistentDataContainer.class));
    when(attack.getDamager()).thenReturn(pet);
    when(attack.getEntity()).thenReturn(target);

    pets().onDamage(attack);

    verify(attack).setCancelled(true);
  }

  @Test
  void aDogOnlyFollowsDuringTheDayShift() {
    assertThat(NpcPets.followingAt(0L)).isTrue();
    assertThat(NpcPets.followingAt(13_499L)).isTrue();
    assertThat(NpcPets.followingAt(13_500L)).isFalse();
    assertThat(NpcPets.followingAt(23_999L)).isFalse();
  }

  private static NpcPets pets() {
    var plugin = mock(Plugin.class);
    when(plugin.namespace()).thenReturn("thestorm");
    return new NpcPets(plugin, new NpcCatalog(Content.empty()), mock(NpcWorld.class));
  }

  private static PersistentDataContainer petData() {
    var data = mock(PersistentDataContainer.class);
    when(data.has(new NamespacedKey("thestorm", "npc_pet_owner"), PersistentDataType.STRING))
        .thenReturn(true);
    return data;
  }
}
