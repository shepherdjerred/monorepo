package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.stats.app.TickDurationHistogram;
import java.util.List;
import org.bukkit.World;
import org.bukkit.event.world.ChunkLoadEvent;
import org.junit.jupiter.api.Test;

final class PerformanceListenerTest {

  @Test
  void countsNewAndExistingChunkLoadsWithBoundedLabelsAndNoPriorEvents() {
    var metrics = new GameMetrics();
    var listener = new PerformanceListener(new TickDurationHistogram(), metrics);
    var loads = metrics.counters().getFirst();

    assertThat(loads.values())
        .containsEntry(List.of("frontier", "new"), 0L)
        .containsEntry(List.of("frontier", "existing"), 0L);

    listener.onChunkLoad(chunk("frontier", true));
    listener.onChunkLoad(chunk("frontier", false));
    listener.onChunkLoad(chunk("unrecognized_world", true));

    assertThat(loads.values())
        .containsEntry(List.of("frontier", "new"), 1L)
        .containsEntry(List.of("frontier", "existing"), 1L)
        .containsEntry(List.of("other", "new"), 1L)
        .doesNotContainKey(List.of("unrecognized_world", "new"));
  }

  private static ChunkLoadEvent chunk(String name, boolean isNew) {
    var world = mock(World.class);
    when(world.getName()).thenReturn(name);
    var event = mock(ChunkLoadEvent.class);
    when(event.getWorld()).thenReturn(world);
    when(event.isNewChunk()).thenReturn(isNew);
    return event;
  }
}
