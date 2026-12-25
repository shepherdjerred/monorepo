package com.shepherdjerred.thestorm.snd.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.snd.KitFight;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.util.List;
import java.util.SplittableRandom;
import java.util.concurrent.atomic.AtomicInteger;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** An arrow pushes the way it flew, stays in whoever it struck and stays in the ground. */
final class ArrowHitTest {

  @TempDir Path directory;

  @Test
  void anArrowPushesAlongItsFlightWhereverItStopsInsideTheVictim() {
    try (var fight = KitFight.on(directory, "shortbow")) {
      var at = fight.enemy.getLocation();
      for (var flight :
          List.of(
              new Vector(2, 0, 0),
              new Vector(-2, 0, 0),
              new Vector(0, 0, 2),
              new Vector(0, 0, -2))) {
        // Past the middle of the victim, where the old rule pushed them back at the shooter.
        var past = at.clone().add(flight.clone().multiply(0.1));
        var arrow = fight.harness.rwf.spawn(past, Arrow.class);
        arrow.setVelocity(flight);
        fight.enemy.setVelocity(new Vector());

        var push = HitKnockback.push(arrow, fight.alice, fight.enemy, new SplittableRandom(1));

        assertThat(push.x()).isCloseTo(Math.signum(flight.getX()) * 0.4, within(1e-6));
        assertThat(push.z()).isCloseTo(Math.signum(flight.getZ()) * 0.4, within(1e-6));
      }
    }
  }

  @Test
  void anArrowStaysInWhoeverItStruck() {
    try (var fight = KitFight.on(directory, "shortbow")) {
      var arrow = fight.harness.rwf.spawn(fight.enemy.getLocation(), Arrow.class);
      var stuck = new AtomicInteger(1);
      var victim = body(stuck);

      LandedArrows.inBody(arrow, victim);
      LandedArrows.inBody(fight.alice, victim);

      assertThat(stuck).as("melee leaves none").hasValue(2);
      assertThat(arrow.isValid()).isFalse();
    }
  }

  /** A player who only counts the arrows in them, which MockBukkit does not. */
  private static Player body(AtomicInteger arrows) {
    return Player.class.cast(
        Proxy.newProxyInstance(
            Player.class.getClassLoader(),
            new Class<?>[] {Player.class},
            (proxy, method, arguments) ->
                switch (method.getName()) {
                  case "getArrowsInBody" -> arrows.get();
                  case "setArrowsInBody" -> {
                    arrows.set((int) arguments[0]);
                    yield null;
                  }
                  default -> throw new UnsupportedOperationException(method.getName());
                }));
  }
}
