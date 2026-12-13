package com.shepherdjerred.thestorm.messages.app;

import java.util.Optional;
import java.util.function.Consumer;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.jspecify.annotations.Nullable;

/** The active season's server-list and player copy. The source must be safe from any thread. */
public final class SeasonalPresence {

  public record Lines(Component motd, Component tab, Component joinBanner) {}

  private final Consumer<Optional<Lines>> tabRefresh;
  private volatile @Nullable Supplier<Optional<Lines>> source;
  private Optional<Lines> displayed = Optional.empty();

  public SeasonalPresence(Consumer<Optional<Lines>> tabRefresh) {
    this.tabRefresh = tabRefresh;
  }

  /** Used by the server-list ping as well as the main thread. */
  public Optional<Lines> current() {
    var installed = source;
    return installed == null ? Optional.empty() : installed.get();
  }

  /** Publishes the calendar on the main thread. */
  public void install(Supplier<Optional<Lines>> provider) {
    if (source != null) throw new IllegalStateException("Seasonal presence is already installed");
    source = provider;
    refresh();
  }

  /** Refreshes existing players' tabs when the active copy changes. Main thread only. */
  public void refresh() {
    var next = current();
    if (next.equals(displayed)) return;
    displayed = next;
    tabRefresh.accept(next);
  }

  /** Returns the presentation to its normal state. Main thread only. */
  public void clear() {
    source = null;
    refresh();
  }
}
