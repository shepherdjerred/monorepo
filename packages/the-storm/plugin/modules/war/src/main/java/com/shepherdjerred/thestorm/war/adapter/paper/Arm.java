package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.WarCopy;
import java.util.Arrays;
import java.util.Optional;
import org.bukkit.Material;

/** The unusual things a player brings to a war. */
enum Arm {
  BOMB_BOW(Material.BOW, 1),
  SATCHEL(Material.TNT, 6),
  TURRET(Material.DISPENSER, 2),
  GOLEM(Material.CARVED_PUMPKIN, 1),
  WOLVES(Material.BONE, 1);

  private final Material material;
  private final int amount;

  Arm(Material material, int amount) {
    this.material = material;
    this.amount = amount;
  }

  Material material() {
    return material;
  }

  int amount() {
    return amount;
  }

  /** Its name; the Bomb Bow's depends on its potency. */
  String title() {
    return switch (this) {
      case BOMB_BOW -> throw new IllegalStateException("a Bomb Bow is named for its potency");
      case SATCHEL -> WarCopy.armSatchel();
      case TURRET -> WarCopy.armTurret();
      case GOLEM -> WarCopy.armGolem();
      case WOLVES -> WarCopy.armWolves();
    };
  }

  static Optional<Arm> named(String name) {
    return Arrays.stream(values()).filter(arm -> arm.name().equals(name)).findFirst();
  }
}
