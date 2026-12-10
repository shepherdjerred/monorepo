package com.shepherdjerred.thestorm.titles.adapter.luckperms;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.util.UUID;
import java.util.function.Consumer;
import net.luckperms.api.event.EventBus;
import net.luckperms.api.event.EventSubscription;
import net.luckperms.api.event.user.UserDataRecalculateEvent;

/**
 * Rechecks a player's titles when LuckPerms recalculates their permissions, so granting or removing
 * a title's node takes effect at once. LuckPerms raises the event on its own threads; the recheck
 * runs on the main thread.
 */
public final class LuckPermsTitleRefresh implements AutoCloseable {

  private final EventSubscription<UserDataRecalculateEvent> subscription;

  public LuckPermsTitleRefresh(
      EventBus events, Object plugin, Scheduler scheduler, Consumer<UUID> recheck) {
    this.subscription =
        events.subscribe(
            plugin,
            UserDataRecalculateEvent.class,
            event -> {
              var player = event.getUser().getUniqueId();
              scheduler.runOnMainThread(() -> recheck.accept(player));
            });
  }

  @Override
  public void close() {
    subscription.close();
  }
}
