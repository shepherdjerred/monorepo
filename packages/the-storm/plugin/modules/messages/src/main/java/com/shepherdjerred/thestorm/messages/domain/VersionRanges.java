package com.shepherdjerred.thestorm.messages.domain;

import java.util.ArrayList;
import java.util.List;

/**
 * Collapses an ordered list of client versions into the ranges a server accepts, such as {@code
 * "1.10 – 26.3"} for a Java server behind ViaVersion or {@code "26.40 – 26.66"} for Geyser.
 */
public final class VersionRanges {

  private VersionRanges() {}

  /**
   * One known client version, in the order the translator ranks them.
   *
   * @param releases the release names it covers, oldest first, such as {@code [1.20.3, 1.20.4]}
   * @param supported whether a client on it can join
   */
  public record Known(List<String> releases, boolean supported) {

    public Known {
      releases = List.copyOf(releases);
      if (releases.isEmpty()) {
        throw new IllegalArgumentException("a known version must name at least one release");
      }
      for (var release : releases) {
        if (release.isBlank()) {
          throw new IllegalArgumentException("release names must not be blank: " + releases);
        }
      }
    }

    /** A supported version covering exactly one release. */
    public static Known supported(String release) {
      return new Known(List.of(release), true);
    }

    String oldest() {
      return releases.getFirst();
    }

    String newest() {
      return releases.getLast();
    }
  }

  /**
   * The supported runs in {@code ordered}, oldest first; an unsupported version between two
   * supported ones splits them into separate ranges.
   *
   * @throws IllegalArgumentException when no version is supported
   */
  public static List<String> collapse(List<Known> ordered) {
    var ranges = new ArrayList<String>();
    var run = new ArrayList<Known>();
    for (var version : ordered) {
      if (version.supported()) {
        run.add(version);
      } else {
        close(run, ranges);
      }
    }
    close(run, ranges);
    if (ranges.isEmpty()) {
      throw new IllegalArgumentException("no supported version among " + ordered);
    }
    return List.copyOf(ranges);
  }

  /** {@link #collapse} joined for one chat line, such as {@code "1.10 – 1.12.2, 1.14 – 26.3"}. */
  public static String describe(List<Known> ordered) {
    return String.join(", ", collapse(ordered));
  }

  private static void close(List<Known> run, List<String> ranges) {
    if (run.isEmpty()) {
      return;
    }
    var start = run.getFirst().oldest();
    var end = run.getLast().newest();
    ranges.add(start.equals(end) ? start : start + " – " + end);
    run.clear();
  }
}
