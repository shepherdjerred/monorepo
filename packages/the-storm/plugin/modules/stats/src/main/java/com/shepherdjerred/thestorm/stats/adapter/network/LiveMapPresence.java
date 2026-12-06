package com.shepherdjerred.thestorm.stats.adapter.network;

import com.shepherdjerred.thestorm.core.players.Humans;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Privacy-safe LiveMap presence helpers: extracts canonical public client IPs matching {@code
 * ClientAddresses} rules and derives ephemeral daily HMAC-SHA256 digests so raw IPs never leave the
 * game server or touch persistent storage.
 */
public final class LiveMapPresence {

  private static final String HMAC_ALGORITHM = "HmacSHA256";
  private static final Pattern LITERAL_CHARS = Pattern.compile("[0-9a-fA-F:.]+");
  private static final Pattern IPV4_DECIMAL =
      Pattern.compile("(?:0|[1-9]\\d{0,2})(?:\\.(?:0|[1-9]\\d{0,2})){3}");
  private static final HexFormat LOWER_HEX = HexFormat.of();

  private LiveMapPresence() {}

  public record Entry(String uuid, String name, String ipHash) {}

  public record Payload(List<Entry> players) {}

  /** Validates and canonicalizes a literal public IPv4/IPv6 address without DNS resolution. */
  public static Optional<String> canonicalPublicIp(String literal) {
    var trimmed = literal.strip();
    if (trimmed.isEmpty() || !LITERAL_CHARS.matcher(trimmed).matches()) {
      return Optional.empty();
    }
    if (!trimmed.contains(":") && !IPV4_DECIMAL.matcher(trimmed).matches()) {
      return Optional.empty();
    }
    try {
      return canonicalPublicIp(InetAddress.ofLiteral(trimmed));
    } catch (IllegalArgumentException invalid) {
      return Optional.empty();
    }
  }

  /** Returns the canonical public IP string (dotted-quad IPv4 or RFC 5952 IPv6) if routable. */
  public static Optional<String> canonicalPublicIp(@Nullable InetAddress address) {
    if (address == null) {
      return Optional.empty();
    }
    var bytes = address.getAddress();
    if (bytes.length == 4) {
      return isPublicIpv4(bytes) ? Optional.of(formatIpv4(bytes)) : Optional.empty();
    }
    if (bytes.length == 16) {
      if (isIpv4MappedIpv6(bytes)) {
        var mapped = new byte[] {bytes[12], bytes[13], bytes[14], bytes[15]};
        return isPublicIpv4(mapped) ? Optional.of(formatIpv4(mapped)) : Optional.empty();
      }
      return isPublicIpv6(address, bytes)
          ? Optional.of(formatIpv6Canonical(bytes))
          : Optional.empty();
    }
    return Optional.empty();
  }

  /** Computes lowercase hex {@code HMAC-SHA256(secret + ":" + utcDate, canonicalIp)}. */
  public static String hashIp(String secret, String canonicalIp, LocalDate utcDate) {
    return hashIp(secret, canonicalIp, utcDate.toString());
  }

  /** Computes lowercase hex {@code HMAC-SHA256(secret + ":" + utcDate, canonicalIp)}. */
  public static String hashIp(String secret, String canonicalIp, String utcDate) {
    try {
      var mac = Mac.getInstance(HMAC_ALGORITHM);
      var keyBytes = (secret + ":" + utcDate).getBytes(StandardCharsets.UTF_8);
      mac.init(new SecretKeySpec(keyBytes, HMAC_ALGORITHM));
      var digest = mac.doFinal(canonicalIp.getBytes(StandardCharsets.UTF_8));
      return LOWER_HEX.formatHex(digest);
    } catch (GeneralSecurityException failure) {
      throw new IllegalStateException("HmacSHA256 unavailable in JVM", failure);
    }
  }

  /** Builds a presence payload for currently online human players with public peer addresses. */
  public static Payload snapshot(
      Collection<? extends Player> players,
      @Nullable UUID excludeUuid,
      String secret,
      Instant now) {
    var utcDate = LocalDate.ofInstant(now, ZoneOffset.UTC);
    var entries = new ArrayList<Entry>();
    for (var player : players) {
      if (!Humans.isHuman(player)) {
        continue;
      }
      var uuid = player.getUniqueId();
      if (excludeUuid != null && excludeUuid.equals(uuid)) {
        continue;
      }
      var socketAddress = player.getAddress();
      if (socketAddress == null) {
        continue;
      }
      canonicalPublicIp(socketAddress.getAddress())
          .ifPresent(ip ->
              entries.add(
                  new Entry(
                      uuid.toString().toLowerCase(Locale.ROOT),
                      player.getName(),
                      hashIp(secret, ip, utcDate))));
    }
    return new Payload(List.copyOf(entries));
  }

  private static boolean isPublicIpv4(byte[] bytes) {
    int a = Byte.toUnsignedInt(bytes[0]);
    int b = Byte.toUnsignedInt(bytes[1]);
    if (a == 0 || a == 10 || a == 127) {
      return false;
    }
    if (a == 100 && b >= 64 && b <= 127) {
      return false;
    }
    if (a == 169 && b == 254) {
      return false;
    }
    if (a == 172 && b >= 16 && b <= 31) {
      return false;
    }
    if (a == 192 && b == 168) {
      return false;
    }
    return a < 224 || a > 239;
  }

  private static boolean isPublicIpv6(InetAddress address, byte[] bytes) {
    return !address.isAnyLocalAddress()
        && !address.isLoopbackAddress()
        && !address.isLinkLocalAddress()
        && !address.isSiteLocalAddress()
        && !address.isMulticastAddress()
        && (Byte.toUnsignedInt(bytes[0]) & 0xfe) != 0xfc;
  }

  private static boolean isIpv4MappedIpv6(byte[] bytes) {
    for (int i = 0; i < 10; i++) {
      if (bytes[i] != 0) {
        return false;
      }
    }
    return Byte.toUnsignedInt(bytes[10]) == 0xff && Byte.toUnsignedInt(bytes[11]) == 0xff;
  }

  private static String formatIpv4(byte[] bytes) {
    return Byte.toUnsignedInt(bytes[0])
        + "."
        + Byte.toUnsignedInt(bytes[1])
        + "."
        + Byte.toUnsignedInt(bytes[2])
        + "."
        + Byte.toUnsignedInt(bytes[3]);
  }

  private static String formatIpv6Canonical(byte[] bytes) {
    int[] hextets = new int[8];
    for (int i = 0; i < 8; i++) {
      hextets[i] = (Byte.toUnsignedInt(bytes[i * 2]) << 8) | Byte.toUnsignedInt(bytes[i * 2 + 1]);
    }
    int bestStart = -1;
    int bestLen = 0;
    int runStart = -1;
    int runLen = 0;
    for (int i = 0; i < 8; i++) {
      if (hextets[i] == 0) {
        if (runStart == -1) {
          runStart = i;
        }
        runLen++;
        if (runLen > bestLen) {
          bestStart = runStart;
          bestLen = runLen;
        }
      } else {
        runStart = -1;
        runLen = 0;
      }
    }
    return renderIpv6(hextets, bestLen >= 2 ? bestStart : -1, bestLen >= 2 ? bestLen : 0);
  }

  private static String renderIpv6(int[] hextets, int zeroStart, int zeroLen) {
    var sb = new StringBuilder(39);
    for (int i = 0; i < 8; ) {
      if (i == zeroStart) {
        sb.append("::");
        i += zeroLen;
        continue;
      }
      if (sb.length() > 0 && sb.charAt(sb.length() - 1) != ':') {
        sb.append(':');
      }
      sb.append(Integer.toHexString(hextets[i]));
      i++;
    }
    return sb.toString();
  }
}
