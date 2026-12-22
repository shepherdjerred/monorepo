package com.shepherdjerred.thestorm.core.season;

import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * Which seasonal events are running: the one port that shop catalogs, quest conditions and NPC
 * presence ask before showing season-only content. Core owns it because several modules share it
 * and none of them may depend on the seasonal module. Every module context provides one.
 *
 * <p>The contract:
 *
 * <ul>
 *   <li>A content module names the events its content waits for with {@link #reference}, when it
 *       loads or reloads that content.
 *   <li>The seasonal module registers its {@link Calendar} with {@link #register} while it enables.
 *       Registration checks every event referenced so far, and later references are checked as they
 *       arrive. Content that names an event the calendar does not define fails loudly; there is no
 *       fallback for an unknown event.
 *   <li>Without a calendar (the seasonal module is disabled), no season is active: season-only
 *       content stays hidden, out-of-season shops refuse, and references are not checked.
 *   <li>Asking about an event a registered calendar does not define is a broken contract and
 *       throws.
 * </ul>
 *
 * <p>Thread-safe; {@link #isActive} is cheap enough to call on every check.
 */
public final class ActiveSeasons {

  /** The syntax used by event ids in {@code seasonal.yml}, such as {@code winter_vigil}. */
  private static final Pattern EVENT_ID = Pattern.compile("[a-z][a-z0-9_]{0,31}");

  /** The seasonal module's calendar. Implementations must be thread-safe. */
  public interface Calendar {

    /** Every event id the calendar defines. */
    Set<String> eventIds();

    /** Whether {@code eventId}, one of {@link #eventIds()}, is running right now. */
    boolean isActive(String eventId);

    /**
     * Whether {@code eventId}'s seasonal shop and shopkeeper remain open right now (the event
     * window plus any post-event grace days so players can spend remaining event currency).
     */
    default boolean isShopOpen(String eventId) {
      return isActive(eventId);
    }
  }

  private final Map<String, Set<String>> references = new ConcurrentHashMap<>();
  private volatile @Nullable Calendar calendar;

  /**
   * Installs the calendar every check asks from now on.
   *
   * @throws IllegalStateException if a calendar is already registered, or if content referenced an
   *     event the calendar does not define (every such reference is listed)
   */
  public synchronized void register(Calendar registered) {
    if (calendar != null) {
      throw new IllegalStateException("a seasonal calendar is already registered");
    }
    var known = Set.copyOf(registered.eventIds());
    var unknown = new TreeMap<String, Set<String>>();
    references.forEach((owner, ids) -> {
      var missing = missing(ids, known);
      if (!missing.isEmpty()) {
        unknown.put(owner, missing);
      }
    });
    if (!unknown.isEmpty()) {
      throw new IllegalStateException(
          "Content names seasonal events that do not exist: " + unknown);
    }
    calendar = registered;
  }

  /** Removes {@code registered} when its module disables; every season is inactive again. */
  public synchronized void unregister(Calendar registered) {
    if (Objects.equals(calendar, registered)) {
      calendar = null;
    }
  }

  /**
   * Records that {@code owner}'s content (such as {@code shops}) waits for {@code eventIds},
   * replacing what {@code owner} referenced before.
   *
   * @throws IllegalArgumentException if an id is malformed, or a registered calendar does not
   *     define one of them
   */
  public synchronized void reference(String owner, Set<String> eventIds) {
    for (var id : eventIds) {
      requireId(id);
    }
    var current = calendar;
    if (current != null) {
      var missing = missing(eventIds, Set.copyOf(current.eventIds()));
      if (!missing.isEmpty()) {
        throw new IllegalArgumentException(
            owner + " names seasonal events that do not exist: " + missing);
      }
    }
    references.put(owner, Set.copyOf(eventIds));
  }

  /**
   * The events named by {@code eventIds} that a registered calendar does not define; empty when
   * every one is known or no calendar is registered. For reload checks that report rather than
   * throw.
   */
  public Set<String> unknown(Set<String> eventIds) {
    var current = calendar;
    return current == null ? Set.of() : missing(eventIds, Set.copyOf(current.eventIds()));
  }

  /**
   * Whether {@code eventId} is running. Always false while no calendar is registered.
   *
   * @throws IllegalArgumentException if a registered calendar does not define {@code eventId}
   */
  public boolean isActive(String eventId) {
    var current = calendar;
    if (current == null) {
      return false;
    }
    if (!current.eventIds().contains(eventId)) {
      throw new IllegalArgumentException("unknown seasonal event: " + eventId);
    }
    return current.isActive(eventId);
  }

  /**
   * Whether {@code eventId}'s seasonal shop and shopkeeper remain open (event window plus any
   * post-event grace days). Always false while no calendar is registered.
   *
   * @throws IllegalArgumentException if a registered calendar does not define {@code eventId}
   */
  public boolean isShopOpen(String eventId) {
    var current = calendar;
    if (current == null) {
      return false;
    }
    if (!current.eventIds().contains(eventId)) {
      throw new IllegalArgumentException("unknown seasonal event: " + eventId);
    }
    return current.isShopOpen(eventId);
  }

  /** Whether the seasonal module has registered its calendar. */
  public boolean calendarRegistered() {
    return calendar != null;
  }

  /** {@code id} if it is a well-formed event id. */
  public static String requireId(String id) {
    if (!EVENT_ID.matcher(id).matches()) {
      throw new IllegalArgumentException(
          "a seasonal event id begins with a lowercase letter and uses up to 32 letters, digits or underscores: \""
              + id
              + "\"");
    }
    return id;
  }

  private static Set<String> missing(Set<String> ids, Set<String> known) {
    var missing = new TreeSet<String>();
    for (var id : ids) {
      if (!known.contains(id)) {
        missing.add(id);
      }
    }
    return missing;
  }
}
