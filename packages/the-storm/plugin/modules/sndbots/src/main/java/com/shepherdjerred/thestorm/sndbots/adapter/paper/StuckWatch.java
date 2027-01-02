package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.ReflexInput;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.FrozenWatch;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;

/**
 * How long each bot body has stood still, to tell a frozen bot from one holding on purpose ({@link
 * FrozenWatch}), and the move that frees one. Main thread only.
 */
final class StuckWatch {

  private final Bodies bodies;
  private final Map<UUID, FrozenWatch.State> stillness = new HashMap<>();

  StuckWatch(Bodies bodies) {
    this.bodies = bodies;
  }

  /**
   * Watches {@code bot} for one tick; how long it has stood frozen, when that is to be reported.
   */
  Optional<Long> observe(BotBody bot, ReflexInput input) {
    var step =
        FrozenWatch.observe(
            stillness.getOrDefault(bot.uuid(), FrozenWatch.State.START),
            input.self(),
            input.decision(),
            input.snapshot());
    stillness.put(bot.uuid(), step.state());
    return step.frozen();
  }

  /** Moves {@code bot}'s body to {@code feet}, facing as it did. Returns whether it has a body. */
  boolean move(BotBody bot, Vec3 feet) {
    var entity = bodies.entity(bot.uuid());
    if (entity.isEmpty()) return false;
    var body = entity.orElseThrow();
    var at = Places.at(body);
    var _ =
        bodies.move(
            bot.uuid(),
            new Location(
                body.getWorld(), feet.x(), feet.y(), feet.z(), at.getYaw(), at.getPitch()));
    stillness.remove(bot.uuid());
    return true;
  }

  /** Forgets every body not in {@code present}. */
  void retain(Set<UUID> present) {
    stillness.keySet().retainAll(present);
  }
}
