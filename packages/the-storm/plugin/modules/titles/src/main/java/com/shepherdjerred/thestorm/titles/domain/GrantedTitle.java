package com.shepherdjerred.thestorm.titles.domain;

import java.util.regex.Pattern;

/**
 * A title players are given rather than earn by a threshold: a quest reward or a seasonal event
 * title, declared in {@code titles.yml}. Once given, it is kept.
 *
 * @param id the stable id quest and seasonal content name, such as {@code city-guard}
 * @param name the plain display name
 * @param miniMessage the trusted MiniMessage prefix shown in chat and menus
 * @param hint how a player earns it, shown while it is locked
 */
public record GrantedTitle(String id, String name, String miniMessage, String hint) {

  private static final Pattern ID = Pattern.compile("[a-z0-9]+(?:[_-][a-z0-9]+)*");

  public GrantedTitle {
    if (!ID.matcher(id).matches()) {
      throw new IllegalArgumentException(
          "a title id is lowercase words joined by - or _, like city-guard: \"" + id + "\"");
    }
    if (name.isBlank()) {
      throw new IllegalArgumentException("name must not be blank");
    }
    if (miniMessage.isBlank()) {
      throw new IllegalArgumentException("miniMessage must not be blank");
    }
    if (hint.isBlank()) {
      throw new IllegalArgumentException("hint must not be blank");
    }
  }

  /** This title as a catalog entry. */
  public TitleDefinition definition() {
    return new TitleDefinition(
        id, name, miniMessage, new TitleMeta(TitleSource.GRANTED, hint, "", 0));
  }
}
