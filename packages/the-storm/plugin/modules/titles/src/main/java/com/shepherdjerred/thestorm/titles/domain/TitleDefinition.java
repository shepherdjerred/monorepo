package com.shepherdjerred.thestorm.titles.domain;

/**
 * A selectable player chat title.
 *
 * @param id stable lowercase identifier persisted in storage
 * @param displayName plain display name without formatting tags
 * @param miniMessage trusted MiniMessage prefix rendered in chat and menus
 * @param meta unlock source and requirement metadata
 */
public record TitleDefinition(String id, String displayName, String miniMessage, TitleMeta meta) {

  public TitleDefinition {
    if (id.isBlank()) {
      throw new IllegalArgumentException("title id must not be blank");
    }
    if (displayName.isBlank()) {
      throw new IllegalArgumentException("title displayName must not be blank");
    }
  }
}
