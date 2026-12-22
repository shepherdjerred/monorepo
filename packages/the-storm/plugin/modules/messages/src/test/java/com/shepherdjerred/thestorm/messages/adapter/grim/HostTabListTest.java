package com.shepherdjerred.thestorm.messages.adapter.grim;

import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class HostTabListTest {
  @Test
  void hostDeactivationDuringPluginShutdownDoesNotSchedulePaperWork() {
    var server = MockBukkit.mock();
    try {
      var plugin = MockBukkit.createMockPlugin();
      var presence = new HostPresence();
      var scheduler = new QueuedMainThread();
      var close = HostTabList.register(plugin, scheduler, presence);

      presence.activate(
          new HostPresence.Identity(randomUUID(), "Host", Optional.empty(), 0, false));
      assertThat(scheduler.tasks).hasSize(1);
      server.getPluginManager().disablePlugin(plugin);
      presence.deactivate();

      assertThat(presence.active()).isEmpty();
      assertThat(scheduler.tasks).hasSize(1);
      close.run();
    } finally {
      MockBukkit.unmock();
    }
  }

  private static final class QueuedMainThread implements Scheduler {
    private final List<Runnable> tasks = new ArrayList<>();

    @Override
    public void runOnMainThread(Runnable task) {
      tasks.add(task);
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      throw new UnsupportedOperationException("No player joined during teardown");
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new UnsupportedOperationException("Tab projection does not schedule repeating tasks");
    }

    @Override
    public Executor mainThread() {
      return this::runOnMainThread;
    }
  }
}
