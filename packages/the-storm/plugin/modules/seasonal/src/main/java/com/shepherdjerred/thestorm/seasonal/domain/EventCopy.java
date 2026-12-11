package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.Locale;

/**
 * Everything an event says about itself. In-game lines ({@code motd}, {@code tab}, {@code
 * joinBanner}, {@code broadcast}) are MiniMessage. Discord uses Markdown and the forum uses BBCode.
 */
public record EventCopy(
    String tagline,
    String motd,
    String tab,
    String joinBanner,
    Announcements broadcast,
    Announcements discord,
    Forum forum) {

  public EventCopy {
    requireText(tagline, "tagline");
    requireText(motd, "motd");
    requireText(tab, "tab");
    requireText(joinBanner, "joinBanner");
  }

  /** The three moments an event is announced. */
  public enum Moment {
    REMINDER,
    START,
    LAST_DAY;

    /** The command and YAML spelling: {@code reminder}, {@code start} or {@code lastDay}. */
    public String key() {
      return switch (this) {
        case REMINDER -> "reminder";
        case START -> "start";
        case LAST_DAY -> "lastDay";
      };
    }

    public static Moment fromKey(String key) {
      for (var moment : values()) {
        if (moment.key().equals(key)) {
          return moment;
        }
      }
      throw new IllegalArgumentException(
          "unknown announcement moment: " + key.toLowerCase(Locale.ROOT));
    }
  }

  /** A line for each moment. */
  public record Announcements(String reminder, String start, String lastDay) {
    public Announcements {
      requireText(reminder, "reminder");
      requireText(start, "start");
      requireText(lastDay, "lastDay");
    }

    public String text(Moment moment) {
      return switch (moment) {
        case REMINDER -> reminder;
        case START -> start;
        case LAST_DAY -> lastDay;
      };
    }
  }

  /** The BBCode forum post published when the event starts. */
  public record Forum(String title, String body) {
    public Forum {
      requireText(title, "forum.title");
      requireText(body, "forum.body");
    }
  }

  private static void requireText(String text, String field) {
    if (text.isBlank()) {
      throw new IllegalArgumentException(field + " must not be blank");
    }
  }
}
