package com.shepherdjerred.thestorm.mail.app;

import java.util.Arrays;

/** Opaque serialized item stack; Paper metadata and nested containers remain intact. */
public final class MailItem {
  private final byte[] bytes;

  public MailItem(byte[] bytes) {
    if (!fits(bytes.length)) {
      throw new IllegalArgumentException("invalid mailed item size");
    }
    this.bytes = bytes.clone();
  }

  public static boolean fits(int bytes) {
    return bytes > 0 && bytes <= 1_048_576;
  }

  public byte[] bytes() {
    return bytes.clone();
  }

  @Override
  public boolean equals(Object other) {
    return other instanceof MailItem item && Arrays.equals(bytes, item.bytes);
  }

  @Override
  public int hashCode() {
    return Arrays.hashCode(bytes);
  }
}
