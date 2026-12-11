package com.shepherdjerred.thestorm.core.settings.domain;

/** One setting's value. Its kind always matches its definition's {@link SettingType}. */
public sealed interface SettingValue {

  /** The value as the catalog and commands write it: {@code true}, {@code town} or {@code 5}. */
  String text();

  /** The type this value belongs to. */
  SettingType type();

  /** An on/off value. */
  record Bool(boolean on) implements SettingValue {
    @Override
    public String text() {
      return Boolean.toString(on);
    }

    @Override
    public SettingType type() {
      return SettingType.BOOL;
    }
  }

  /** One of an enum setting's choices, by id. */
  record Choice(String id) implements SettingValue {
    @Override
    public String text() {
      return id;
    }

    @Override
    public SettingType type() {
      return SettingType.ENUM;
    }
  }

  /** A whole number inside an int setting's range. */
  record Whole(int value) implements SettingValue {
    @Override
    public String text() {
      return Integer.toString(value);
    }

    @Override
    public SettingType type() {
      return SettingType.INT;
    }
  }

  static SettingValue of(boolean on) {
    return new Bool(on);
  }

  static SettingValue choice(String id) {
    return new Choice(id);
  }

  static SettingValue number(int value) {
    return new Whole(value);
  }
}
