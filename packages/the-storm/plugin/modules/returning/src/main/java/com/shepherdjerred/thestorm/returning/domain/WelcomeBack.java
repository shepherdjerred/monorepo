package com.shepherdjerred.thestorm.returning.domain;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.regex.Pattern;

/**
 * What a legacy player's one-time welcome back says, decided from their archived profile, their
 * towns and whether the OG title is on for them.
 *
 * @param greeting who they were and when
 * @param ogTitle whether to point them at their OG title
 * @param town their town, a preserved town to reclaim, or their restored homes
 * @param forumName their old forum name, when the forum recovery evidence ties one to them
 */
public record WelcomeBack(
    Greeting greeting, boolean ogTitle, Town town, Optional<String> forumName) {

  private static final Pattern YEAR = Pattern.compile("(?:^|-)((?:19|20)\\d{2})(?=-|$)");

  /**
   * Who the player was.
   *
   * @param archivedName the name the archives recorded, or their current name for a staff grant
   * @param currentName the name they joined with now
   * @param firstYear the year of the oldest archive holding them; empty for a staff grant
   */
  public record Greeting(String archivedName, String currentName, OptionalInt firstYear) {

    /** Whether they now play under another name than the archives show. */
    public boolean renamed() {
      return !archivedName.equalsIgnoreCase(currentName);
    }
  }

  /** The town line: at most one of these. */
  public sealed interface Town {

    /**
     * They are mayor of a town now, such as one staff handed back.
     *
     * @param name the town's public name
     */
    record Owned(String name) implements Town {}

    /**
     * Towns in staff custody that list them among their proven builders.
     *
     * @param names the towns' public names, never empty
     */
    record Reclaimable(List<String> names) implements Town {
      public Reclaimable {
        names = List.copyOf(names);
        if (names.isEmpty()) {
          throw new IllegalArgumentException("a reclaimable town line needs a town");
        }
      }
    }

    /** No town to point at: their homes from the old worlds were restored. */
    record Homes() implements Town {}

    /**
     * The owned town first, then reclaimable ones, otherwise homes.
     *
     * @param owned public names of the towns they own now
     * @param reclaimable public names of custody towns that list them as a builder
     */
    static Town of(List<String> owned, List<String> reclaimable) {
      if (!owned.isEmpty()) {
        return new Owned(owned.getFirst());
      }
      if (!reclaimable.isEmpty()) {
        return new Reclaimable(reclaimable);
      }
      return new Homes();
    }
  }

  public WelcomeBack {
    forumName = forumName.filter(name -> !name.isBlank());
  }

  /**
   * Plans the welcome for a player now named {@code currentName}.
   *
   * @param profile their archived profile; empty for a staff grant
   * @param ogTitle whether the OG title is on for them
   * @param town their town line, from {@link Town#of}
   */
  public static WelcomeBack plan(
      String currentName, Optional<LegacyProfile> profile, boolean ogTitle, Town town) {
    var greeting =
        profile
            .map(found ->
                new Greeting(
                    found.name(), currentName, OptionalInt.of(firstYear(found.firstArchive()))))
            .orElseGet(() -> new Greeting(currentName, currentName, OptionalInt.empty()));
    return new WelcomeBack(greeting, ogTitle, town, profile.flatMap(LegacyProfile::forumName));
  }

  /** The year an archive id such as {@code main-map1-2015-07-09} was taken. */
  public static int firstYear(String archive) {
    var match = YEAR.matcher(archive);
    if (!match.find()) {
      throw new IllegalArgumentException("archive id has no year: " + archive);
    }
    return Integer.parseInt(match.group(1));
  }

  /**
   * Joins {@code sections} into a letter of at most {@code maxLength} code points, dropping whole
   * sections from the end until it fits. The first section, the greeting, is always kept.
   */
  public static String letter(List<String> sections, int maxLength) {
    if (sections.isEmpty()) {
      throw new IllegalArgumentException("a letter needs a greeting");
    }
    var kept = new ArrayList<>(sections);
    var text = String.join("\n\n", kept);
    while (text.codePointCount(0, text.length()) > maxLength && kept.size() > 1) {
      kept.removeLast();
      text = String.join("\n\n", kept);
    }
    if (text.codePointCount(0, text.length()) > maxLength) {
      throw new IllegalArgumentException("the greeting alone exceeds " + maxLength);
    }
    return text;
  }
}
