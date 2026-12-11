package com.shepherdjerred.thestorm.core.settings.domain;

import java.util.Arrays;
import java.util.Optional;

/** The kinds of value a setting holds. */
public enum SettingType {
  BOOL("bool"),
  ENUM("enum"),
  INT("int");

  private final String id;

  SettingType(String id) {
    this.id = id;
  }

  /** The id used in the catalog. */
  public String id() {
    return id;
  }

  /** The type with catalog id {@code id}, if there is one. */
  public static Optional<SettingType> fromId(String id) {
    return Arrays.stream(values()).filter(type -> type.id.equals(id)).findFirst();
  }
}
