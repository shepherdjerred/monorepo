package com.shepherdjerred.thestorm.skills.domain;

/** Display metadata shared by skill perks and active abilities. */
public record PerkMeta(String id, String name, String description) {

  public PerkMeta {
    if (id.isBlank()) {
      throw new IllegalArgumentException("id must not be blank");
    }
    if (name.isBlank()) {
      throw new IllegalArgumentException("name must not be blank");
    }
    if (description.isBlank()) {
      throw new IllegalArgumentException("description must not be blank");
    }
  }
}
