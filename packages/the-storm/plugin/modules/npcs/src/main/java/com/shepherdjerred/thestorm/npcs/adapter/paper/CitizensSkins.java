package com.shepherdjerred.thestorm.npcs.adapter.paper;

import com.shepherdjerred.thestorm.npcs.domain.npc.Skin;
import net.citizensnpcs.api.event.SpawnReason;
import net.citizensnpcs.api.npc.NPC;
import net.citizensnpcs.npc.skin.SkinnableEntity.PlayerSkinModelType;
import net.citizensnpcs.trait.SkinTrait;
import org.bukkit.NamespacedKey;

/** Skins on Citizens NPCs, and the new bodies Citizens makes to show them. */
final class CitizensSkins {

  private CitizensSkins() {}

  static void apply(NPC npc, Skin skin) {
    var trait = npc.getOrAddTrait(SkinTrait.class);
    trait.setFetchDefaultSkin(false);
    trait.setShouldUpdateSkins(false);
    switch (skin) {
      case Skin.Signed(var id, var value, var signature) -> {
        // Citizens replaces a spawned body each time it is given a signed skin, even the same one.
        if (!value.equals(trait.getTexture()) || !signature.equals(trait.getSignature())) {
          trait.setSkinPersistent(id, signature, value);
        }
      }
      case Skin.Vanilla(var model, var name) ->
          trait.setSkinPatch(
              PlayerSkinModelType.valueOf(model.name()),
              NamespacedKey.minecraft("entity/player/" + model.id() + "/" + name),
              null,
              null);
      case Skin.Default() -> trait.clearTexture();
    }
  }

  /** Whether Citizens made a new body by itself: with its chunk, or to show a new skin. */
  static boolean recreates(SpawnReason reason) {
    return reason == SpawnReason.CHUNK_LOAD || reason == SpawnReason.RESPAWN;
  }
}
