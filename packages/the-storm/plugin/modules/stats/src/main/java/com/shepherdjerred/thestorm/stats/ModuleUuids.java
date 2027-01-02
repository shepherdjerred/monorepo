package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.util.UUID;

/** Version 4 UUIDs drawn from the module's random source, so tests can repeat them. */
final class ModuleUuids {
  private ModuleUuids() {}

  static UUID random(ModuleContext context) {
    var rng = context.random();
    long msb = (rng.nextLong() & ~0xf000L) | 0x4000L;
    long lsb = (rng.nextLong() & 0x3fffffffffffffffL) | 0x8000000000000000L;
    if ((msb >>> 32) == 0L) {
      msb |= 0x0000000100000000L;
    }
    return new UUID(msb, lsb);
  }
}
