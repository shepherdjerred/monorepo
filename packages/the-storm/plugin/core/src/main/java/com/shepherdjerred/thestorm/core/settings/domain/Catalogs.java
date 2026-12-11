package com.shepherdjerred.thestorm.core.settings.domain;

import java.util.regex.Pattern;

/** Shared invariant checks for catalog values. */
final class Catalogs {

  private static final Pattern ID = Pattern.compile("[a-z][a-z0-9_]*");
  private static final Pattern KEY = Pattern.compile("[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)+");
  private static final Pattern ITEM = Pattern.compile("minecraft:[a-z0-9_]+");
  private static final Pattern PERMISSION = Pattern.compile("[a-z][a-z0-9_.-]*");

  private Catalogs() {}

  static void requireId(String id, String what) {
    if (!ID.matcher(id).matches()) {
      throw new IllegalArgumentException(what + " '" + id + "' must match " + ID.pattern());
    }
  }

  static void requireKey(String key) {
    if (!KEY.matcher(key).matches()) {
      throw new IllegalArgumentException("setting key '" + key + "' must match " + KEY.pattern());
    }
  }

  static void requireItem(String item, String what) {
    if (!ITEM.matcher(item).matches()) {
      throw new IllegalArgumentException(what + " '" + item + "' must match " + ITEM.pattern());
    }
  }

  static void requirePermission(String permission, String what) {
    if (!PERMISSION.matcher(permission).matches()) {
      throw new IllegalArgumentException(
          what + " '" + permission + "' must match " + PERMISSION.pattern());
    }
  }

  static void requireText(String text, String what) {
    if (text.isBlank() || !text.strip().equals(text)) {
      throw new IllegalArgumentException(what + " must be non-blank trimmed text");
    }
  }
}
