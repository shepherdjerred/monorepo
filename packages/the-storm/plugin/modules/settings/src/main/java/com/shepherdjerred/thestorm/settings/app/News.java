package com.shepherdjerred.thestorm.settings.app;

import java.time.Instant;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;

/** A recipient's news. Mandatory personal receipts bypass optional login preferences. */
public record News(int sequence, Audience audience, Delivery delivery, Message message) {
  public record Audience(UUID recipient, Optional<UUID> town, boolean managers, boolean delivered) {
    public Audience(UUID recipient, Optional<UUID> town, boolean managers) {
      this(recipient, town, managers, false);
    }
  }

  public record Delivery(
      Section section, boolean important, boolean mandatory, boolean pendingRequest) {}

  public record Message(UUID actor, String detail, Instant when, Optional<UUID> nation) {
    public Message(UUID actor, String detail, Instant when) {
      this(actor, detail, when, Optional.empty());
    }
  }

  public UUID recipient() {
    return audience.recipient();
  }

  public Optional<UUID> town() {
    return audience.town();
  }

  public boolean managers() {
    return audience.managers();
  }

  public Section section() {
    return delivery.section();
  }

  public boolean important() {
    return delivery.important();
  }

  public boolean mandatory() {
    return delivery.mandatory();
  }

  public boolean pendingRequest() {
    return delivery.pendingRequest();
  }

  public UUID actor() {
    return message.actor();
  }

  public String detail() {
    return message.detail();
  }

  public Instant when() {
    return message.when();
  }

  public static final UUID EVERYONE = new UUID(0, 0);

  public enum Section {
    TOWNS,
    FRIENDS,
    SERVER,
    ACCESS
  }

  public enum Mode {
    LOGIN,
    IMPORTANT,
    OFF
  }

  public record Preference(Mode mode, int seen) {
    public static final Preference DEFAULT = new Preference(Mode.LOGIN, 0);

    boolean accept(News item) {
      if (item.audience().delivered() || item.sequence() <= seen) return false;
      return item.mandatory() || mode == Mode.LOGIN || (mode == Mode.IMPORTANT && item.important());
    }
  }

  public record Inbox(List<News> entries, Map<Section, Preference> preferences) {
    public Inbox {
      entries = List.copyOf(entries);
      preferences = Map.copyOf(preferences);
    }

    /** Feed is newest first. Only one public highlight is current. */
    public List<News> visible(boolean login, Predicate<News> eligible) {
      var latest = entries.stream().filter(e -> e.section() == Section.SERVER).findFirst();
      return entries.stream()
          .filter(entry ->
              entry.section() != Section.SERVER || latest.filter(entry::equals).isPresent())
          .filter(eligible)
          .filter(entry -> !login || preference(entry.section()).accept(entry))
          .toList();
    }

    public Preference preference(Section section) {
      return preferences.getOrDefault(section, Preference.DEFAULT);
    }
  }

  public static Map<Section, Integer> cursors(List<News> delivered) {
    var latest = new EnumMap<Section, Integer>(Section.class);
    delivered.forEach(entry -> latest.merge(entry.section(), entry.sequence(), Math::max));
    return latest;
  }
}
