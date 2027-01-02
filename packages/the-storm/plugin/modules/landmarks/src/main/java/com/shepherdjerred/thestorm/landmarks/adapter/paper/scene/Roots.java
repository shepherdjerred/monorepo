package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;

/** Players who are held in place for a moment. */
public final class Roots {
  private static final NamespacedKey KEY = new NamespacedKey("thestorm", "landmark_rooted");

  /** Nobody is caught again this soon after they got free. */
  private static final Duration RESPITE = Duration.ofSeconds(3);

  private record Hold(Player player, Instant until) {}

  private final Scene scene;
  private final Map<UUID, Hold> held = new HashMap<>();
  private final Map<UUID, Instant> safe = new HashMap<>();

  public Roots(Scene scene) {
    this.scene = scene;
  }

  public void hold(Player player, Duration time) {
    var now = scene.now();
    var id = player.getUniqueId();
    if (held.containsKey(id) || now.isBefore(safe.getOrDefault(id, Instant.MIN))) return;
    held.put(id, new Hold(player, now.plus(time)));
    still(player, Attribute.MOVEMENT_SPEED);
    still(player, Attribute.JUMP_STRENGTH);
    scene.sound(Scene.at(player), Sound.BLOCK_ROOTS_PLACE, 0.7F);
  }

  /** The server never saves these, so nobody stays slow after a crash. */
  private static void still(Player player, Attribute attribute) {
    var instance = player.getAttribute(attribute);
    if (instance == null || instance.getModifier(KEY) != null) return;
    instance.addTransientModifier(
        new AttributeModifier(KEY, -1, AttributeModifier.Operation.MULTIPLY_SCALAR_1));
  }

  private static void free(Player player) {
    for (var attribute : new Attribute[] {Attribute.MOVEMENT_SPEED, Attribute.JUMP_STRENGTH}) {
      var instance = player.getAttribute(attribute);
      if (instance != null) instance.removeModifier(KEY);
    }
  }

  public void tick() {
    var now = scene.now();
    held.values()
        .removeIf(hold -> {
          var player = hold.player();
          if (player.isOnline() && !player.isDead() && now.isBefore(hold.until())) {
            if (scene.beat(4)) wrap(player);
            return false;
          }
          free(player);
          safe.put(player.getUniqueId(), now.plus(RESPITE));
          return true;
        });
  }

  private void wrap(Player player) {
    var block = org.bukkit.Material.MANGROVE_ROOTS.createBlockData();
    scene
        .world()
        .spawnParticle(
            Particle.BLOCK,
            scene.location(Scene.at(player)).add(0, 0.3, 0),
            10,
            0.3,
            0.3,
            0.3,
            0,
            block);
  }

  public void stop() {
    held.values().forEach(hold -> free(hold.player()));
    held.clear();
  }
}
