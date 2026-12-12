package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.util.RayTraceResult;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;

final class CitizensFootArrivalTest {
  private final World world = mock(World.class);
  private final Location feet = new Location(world, 0, 64, 0.5);
  private final Location destination = new Location(world, 1.25, 64, 0.5);

  @Test
  void onlyMatchingNativeCompletionAcceptsANearbyStop() {
    assertThat(CitizensBodies.footArrival(feet, destination, null)).isFalse();
    assertThat(CitizensBodies.footArrival(feet, destination, feet)).isFalse();
    assertThat(CitizensBodies.footArrival(feet, destination, destination)).isTrue();
    assertThat(CitizensBodies.footArrival(feet, feet, null)).isTrue();
  }

  @Test
  void completedPathCannotReachPastTheDistanceOrThroughAnObstacle() {
    var far = feet.clone().add(1.51, 0, 0);
    var high = feet.clone().add(1.0, 0.51, 0);
    assertThat(CitizensBodies.footArrival(feet, far, far)).isFalse();
    assertThat(CitizensBodies.footArrival(feet, high, high)).isFalse();
    when(world.rayTraceBlocks(
            any(Location.class),
            any(Vector.class),
            anyDouble(),
            eq(FluidCollisionMode.NEVER),
            eq(true)))
        .thenReturn(new RayTraceResult(new Vector(0.5, 64.5, 0.5)));
    assertThat(CitizensBodies.footArrival(feet, destination, destination)).isFalse();
  }
}
