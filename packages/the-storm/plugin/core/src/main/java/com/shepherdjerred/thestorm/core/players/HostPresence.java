package com.shepherdjerred.thestorm.core.players;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.jspecify.annotations.Nullable;

/**
 * Coordinates the optional waking-hours virtual presence of the server host across modules without
 * coupling {@code messages} or {@code chat} to {@code discord}. Thread-safe.
 */
public final class HostPresence {

  /** Signed Mojang texture property for rendering the host's real skin head in the tab list. */
  public record SkinTexture(String value, String signature) {
    public SkinTexture {
      if (value.isBlank() || signature.isBlank()) {
        throw new IllegalArgumentException("skin texture value and signature must not be blank");
      }
    }
  }

  /**
   * The active virtual host identity.
   *
   * @param uuid the host's Mojang UUID
   * @param name the host's Minecraft username
   * @param skin optional signed Mojang skin texture
   * @param latencyMs simulated tab-list ping in milliseconds
   * @param includeInServerListPing whether to include this host in server-list pings
   */
  public record Identity(
      UUID uuid,
      String name,
      Optional<SkinTexture> skin,
      int latencyMs,
      boolean includeInServerListPing) {
    public Identity {
      if (name.isBlank() || name.length() > 16) {
        throw new IllegalArgumentException("host name must be 1..16 characters");
      }
      if (latencyMs < 0) {
        throw new IllegalArgumentException("latencyMs must be non-negative");
      }
    }
  }

  /**
   * A private message sent in-game to the virtually present host via {@code /msg} or {@code /r}.
   */
  public record PrivateMessage(UUID senderId, String senderName, String text) {}

  private final AtomicReference<@Nullable Identity> active = new AtomicReference<>();
  private final List<Consumer<Optional<Identity>>> listeners = new CopyOnWriteArrayList<>();
  private final AtomicReference<@Nullable Consumer<PrivateMessage>> privateMessageHandler =
      new AtomicReference<>();

  /** The currently active virtual host, or empty when inactive or when the real host is online. */
  public Optional<Identity> active() {
    return Optional.ofNullable(active.get());
  }

  /** Whether virtual presence is currently active for {@code uuid}. */
  public boolean isActiveFor(UUID uuid) {
    var current = active.get();
    return current != null && current.uuid().equals(uuid);
  }

  /** Activates or updates virtual presence and notifies listeners if anything changed. */
  public void activate(Identity identity) {
    var previous = active.getAndSet(identity);
    if (!identity.equals(previous)) {
      notifyListeners(Optional.of(identity));
    }
  }

  /** Deactivates virtual presence and notifies listeners if it was active. */
  public void deactivate() {
    var previous = active.getAndSet(null);
    if (previous != null) {
      notifyListeners(Optional.empty());
    }
  }

  /** Subscribes to presence state changes; returns an unsubscribe handle. */
  public Runnable subscribe(Consumer<Optional<Identity>> listener) {
    listeners.add(listener);
    return () -> listeners.remove(listener);
  }

  /** Registers the handler for in-game {@code /msg} / {@code /r} sent to the virtual host. */
  public void onPrivateMessage(@Nullable Consumer<PrivateMessage> handler) {
    privateMessageHandler.set(handler);
  }

  /** Delivers an in-game private message to the registered host handler, if one is present. */
  public boolean deliverPrivateMessage(PrivateMessage message) {
    var handler = privateMessageHandler.get();
    if (handler == null) {
      return false;
    }
    handler.accept(message);
    return true;
  }

  private void notifyListeners(Optional<Identity> state) {
    for (var listener : listeners) {
      listener.accept(state);
    }
  }
}
