package com.shepherdjerred.thestorm.mail.adapter.paper;

import java.util.UUID;
import java.util.random.RandomGenerator;

/** Random version 4 letter IDs from the module's own source of randomness. */
final class LetterIds {
  private LetterIds() {}

  static UUID next(RandomGenerator random) {
    return new UUID(
        (random.nextLong() & 0xffffffffffff0fffL) | 0x4000L,
        (random.nextLong() & 0x3fffffffffffffffL) | 0x8000000000000000L);
  }
}
