package com.shepherdjerred.thestorm.seasonal.domain;

/** How a hunt's collectibles look in the world. */
public sealed interface HuntDisplay {

  /** A floating vanilla item. */
  record Item(String material) implements HuntDisplay {
    public Item {
      Reward.requireMaterial(material);
    }
  }

  /** A player head wearing a skin texture, named by its textures.minecraft.net hash. */
  record Head(String texture) implements HuntDisplay {
    public Head {
      if (!texture.matches("[0-9a-f]{32,64}")) {
        throw new IllegalArgumentException("head texture must be a textures.minecraft.net hash");
      }
    }
  }
}
