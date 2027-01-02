package com.shepherdjerred.thestorm.core.snapshot;

import java.util.UUID;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Additional player fields stored alongside the original snapshot. Empty means legacy. */
record SurvivalState(UUID session, UUID world, Body body, Timers timers) {
  record Body(int slot, double absorption, int air, float speed) {}

  record Timers(int fire, int freeze, float fall, Combat combat) {}

  record Combat(int immunity, int shield) {}

  static String capture(Player player) {
    return String.join(
        "|",
        "1",
        UUID.randomUUID().toString(),
        player.getWorld().getUID().toString(),
        Integer.toString(player.getInventory().getHeldItemSlot()),
        Double.toString(player.getAbsorptionAmount()),
        Integer.toString(player.getRemainingAir()),
        Integer.toString(player.getFireTicks()),
        Integer.toString(player.getFreezeTicks()),
        Float.toString(player.getFallDistance()),
        Integer.toString(player.getNoDamageTicks()),
        Integer.toString(player.getCooldown(Material.SHIELD)),
        Float.toString(player.getWalkSpeed()));
  }

  static SurvivalState decode(String value) {
    var v = value.split("[|]", -1);
    if (v.length != 12 || !"1".equals(v[0]))
      throw new IllegalArgumentException("Unknown player snapshot format");
    return new SurvivalState(
        UUID.fromString(v[1]),
        UUID.fromString(v[2]),
        new Body(
            Integer.parseInt(v[3]),
            Double.parseDouble(v[4]),
            Integer.parseInt(v[5]),
            Float.parseFloat(v[11])),
        new Timers(
            Integer.parseInt(v[6]),
            Integer.parseInt(v[7]),
            Float.parseFloat(v[8]),
            new Combat(Integer.parseInt(v[9]), Integer.parseInt(v[10]))));
  }

  void restore(Player player) {
    player.getInventory().setHeldItemSlot(body.slot());
    player.setAbsorptionAmount(body.absorption());
    player.setRemainingAir(body.air());
    player.setFireTicks(timers.fire());
    player.setFreezeTicks(timers.freeze());
    player.setFallDistance(timers.fall());
    player.setNoDamageTicks(timers.combat().immunity());
    player.setCooldown(Material.SHIELD, timers.combat().shield());
    player.setWalkSpeed(body.speed());
  }
}
