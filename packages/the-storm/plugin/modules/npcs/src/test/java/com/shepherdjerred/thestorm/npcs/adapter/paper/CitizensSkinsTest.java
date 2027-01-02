package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.npcs.domain.npc.Skin;
import net.citizensnpcs.api.event.SpawnReason;
import net.citizensnpcs.api.npc.NPC;
import net.citizensnpcs.trait.SkinTrait;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/** Citizens replaces a body to show a signed skin, which loses what the plugin put on it. */
final class CitizensSkinsTest {
  private final NPC npc = mock();
  private final SkinTrait trait = mock();

  @BeforeEach
  void setUp() {
    when(npc.getOrAddTrait(SkinTrait.class)).thenReturn(trait);
  }

  @Test
  void setsASignedSkinTheNpcDoesNotHave() {
    when(trait.getTexture()).thenReturn("older");
    when(trait.getSignature()).thenReturn("older signature");

    CitizensSkins.apply(npc, new Skin.Signed("keeper", "texture", "signature"));

    verify(trait).setSkinPersistent("keeper", "signature", "texture");
  }

  @Test
  void keepsTheBodyOfAnNpcThatAlreadyWearsTheSkin() {
    when(trait.getTexture()).thenReturn("texture");
    when(trait.getSignature()).thenReturn("signature");

    CitizensSkins.apply(npc, new Skin.Signed("keeper", "texture", "signature"));

    verify(trait, never()).setSkinPersistent(any(), any(), any());
  }

  @Test
  void takesOverEveryBodyCitizensMakesByItself() {
    assertTrue(CitizensSkins.recreates(SpawnReason.CHUNK_LOAD));
    assertTrue(CitizensSkins.recreates(SpawnReason.RESPAWN));
    assertFalse(CitizensSkins.recreates(SpawnReason.PLUGIN));
  }
}
