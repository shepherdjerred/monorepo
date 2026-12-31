package com.shepherdjerred.thestorm.mechanics.app;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.UUID;

/**
 * The names Stargates have in gameplay totals. Gate ids are UUIDs, which counters refuse, and gate
 * names are typed by players, so a gate is named by a short hash of its id. To match a stored pair
 * back to gates, compute the key of each known gate id. These are stored forever: never change
 * them.
 */
public final class StargateCounterKeys {

  private static final int HASH_BYTES = 6;

  private StargateCounterKeys() {}

  /** {@code g} and the first 12 hex digits of the SHA-256 of the gate id's text form. */
  public static String gate(UUID id) {
    try {
      var digest =
          MessageDigest.getInstance("SHA-256")
              .digest(id.toString().getBytes(StandardCharsets.UTF_8));
      return "g" + HexFormat.of().formatHex(digest, 0, HASH_BYTES);
    } catch (NoSuchAlgorithmException impossible) {
      throw new IllegalStateException("every Java runtime provides SHA-256", impossible);
    }
  }

  /** A trip from one gate to another. */
  public static String trip(UUID from, UUID to) {
    return gate(from) + ">" + gate(to);
  }

  /** A trip through a World Gate, which leads to a world rather than to another gate. */
  public static String worldTrip(UUID from, String world) {
    return gate(from) + ">world:" + world;
  }
}
