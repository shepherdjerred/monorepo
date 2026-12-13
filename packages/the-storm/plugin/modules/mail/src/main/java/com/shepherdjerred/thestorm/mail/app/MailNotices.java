package com.shepherdjerred.thestorm.mail.app;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;

/** Emits a recipient's id once a new delivery has committed, on the database writer thread. */
public final class MailNotices {
  private final CopyOnWriteArrayList<Consumer<UUID>> listeners = new CopyOnWriteArrayList<>();

  public Cancellable subscribe(Consumer<UUID> listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  public void delivered(UUID recipient) {
    listeners.forEach(listener -> listener.accept(recipient));
  }
}
