package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

import net.citizensnpcs.api.npc.NPC;
import net.citizensnpcs.trait.HorseModifiers;
import org.bukkit.entity.Horse;
import org.bukkit.inventory.HorseInventory;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;

final class CitizensHorseTest {
  @Test
  void clearsACompanionsSavedAndEquippedSaddleWithoutChangingItsArmor() {
    NPC npc = mock();
    HorseModifiers modifiers = mock();
    Horse horse = mock();
    HorseInventory inventory = mock();
    ItemStack saddle = mock();
    when(npc.getOrAddTrait(HorseModifiers.class)).thenReturn(modifiers);
    when(npc.getEntity()).thenReturn(horse);
    when(horse.getInventory()).thenReturn(inventory);
    when(inventory.getSaddle()).thenReturn(saddle);

    CitizensBodies.clearHorseSaddle(npc);

    verify(modifiers).setSaddle(null);
    verify(inventory).getSaddle();
    verify(inventory).setSaddle(null);
    verifyNoMoreInteractions(modifiers, inventory);
  }

  @Test
  void clearsTheSavedSaddleBeforeTheCompanionSpawns() {
    NPC npc = mock();
    HorseModifiers modifiers = mock();
    when(npc.getOrAddTrait(HorseModifiers.class)).thenReturn(modifiers);

    CitizensBodies.clearHorseSaddle(npc);

    verify(modifiers).setSaddle(null);
  }

  @Test
  void recognizesTheLiveCompanionThroughDifferentBukkitWrappers() {
    NPC companion = mock();
    Horse citizensHorse = mock();
    Horse vehicle = mock();
    when(companion.isSpawned()).thenReturn(true);
    when(companion.getEntity()).thenReturn(citizensHorse);
    when(citizensHorse.getEntityId()).thenReturn(41);
    when(vehicle.getEntityId()).thenReturn(41);

    assertTrue(CitizensBodies.isCurrentVehicle(companion, vehicle));
  }

  @Test
  void rejectsAnOlderVehicleAfterTheCompanionRespawns() {
    NPC companion = mock();
    Horse current = mock();
    Horse previous = mock();
    when(companion.isSpawned()).thenReturn(true);
    when(companion.getEntity()).thenReturn(current);
    when(current.getEntityId()).thenReturn(42);
    when(previous.getEntityId()).thenReturn(41);

    assertFalse(CitizensBodies.isCurrentVehicle(companion, previous));
  }
}
