package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.discord.domain.HostSchedule;
import java.net.URI;
import java.time.Duration;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;

/**
 * {@code hostPresence} section of {@code discord.yml}. Configures waking-hours virtual presence,
 * LLM-generated first-session welcomes, and 2-way Discord DM relay for the server host.
 */
public record HostPresenceConfig(
    boolean enabled,
    String playerUuid,
    String playerName,
    String ownerSnowflake,
    String timezone,
    String startTime,
    String endTime,
    boolean includeInServerListPing,
    int latencyMs,
    int welcomeDelayMinSeconds,
    int welcomeDelayMaxSeconds,
    int watchWindowMinutes,
    int watchExtendMinutes,
    int unwelcomedRejoinWindowHours,
    int unwelcomedMaxPlaytimeMinutes,
    List<String> mentionKeywords,
    String brainBaseUrl,
    String brainBearerTokenEnv,
    int brainTimeoutMs) {

  private static final Pattern VARIABLE = Pattern.compile("[A-Z][A-Z0-9_]*");
  private static final Pattern SNOWFLAKE = Pattern.compile("[0-9]{17,20}");

  public HostPresenceConfig {
    UUID.fromString(playerUuid);
    if (playerName.isBlank() || playerName.length() > 16) {
      throw new IllegalArgumentException("hostPresence.playerName must be 1..16 characters");
    }
    if (!SNOWFLAKE.matcher(ownerSnowflake).matches()) {
      throw new IllegalArgumentException(
          "hostPresence.ownerSnowflake must be a Discord snowflake: " + ownerSnowflake);
    }
    var zone = ZoneId.of(timezone);
    var start = LocalTime.parse(startTime);
    var end = LocalTime.parse(endTime);
    new HostSchedule(zone, start, end);
    if (latencyMs < 0 || latencyMs > 1000) {
      throw new IllegalArgumentException("hostPresence.latencyMs must be 0..1000");
    }
    if (welcomeDelayMinSeconds < 0 || welcomeDelayMaxSeconds < welcomeDelayMinSeconds) {
      throw new IllegalArgumentException(
          "hostPresence welcomeDelayMinSeconds..welcomeDelayMaxSeconds must be non-negative and ordered");
    }
    if (welcomeDelayMaxSeconds > 120) {
      throw new IllegalArgumentException("hostPresence.welcomeDelayMaxSeconds must be <= 120");
    }
    if (watchWindowMinutes < 1 || watchWindowMinutes > 1440) {
      throw new IllegalArgumentException("hostPresence.watchWindowMinutes must be 1..1440");
    }
    if (watchExtendMinutes < 1 || watchExtendMinutes > 480) {
      throw new IllegalArgumentException("hostPresence.watchExtendMinutes must be 1..480");
    }
    if (unwelcomedRejoinWindowHours < 1 || unwelcomedRejoinWindowHours > 168) {
      throw new IllegalArgumentException("hostPresence.unwelcomedRejoinWindowHours must be 1..168");
    }
    if (unwelcomedMaxPlaytimeMinutes < 1 || unwelcomedMaxPlaytimeMinutes > 240) {
      throw new IllegalArgumentException(
          "hostPresence.unwelcomedMaxPlaytimeMinutes must be 1..240");
    }
    mentionKeywords =
        mentionKeywords.stream()
            .map(keyword -> keyword.trim().toLowerCase(Locale.ROOT))
            .filter(keyword -> !keyword.isEmpty())
            .toList();
    var uri = URI.create(brainBaseUrl);
    if (uri.getScheme() == null || uri.getHost() == null) {
      throw new IllegalArgumentException("hostPresence.brainBaseUrl must be an absolute URL");
    }
    if (!VARIABLE.matcher(brainBearerTokenEnv).matches()) {
      throw new IllegalArgumentException(
          "hostPresence.brainBearerTokenEnv must name an environment variable: "
              + brainBearerTokenEnv);
    }
    if (brainTimeoutMs < 1000 || brainTimeoutMs > 60_000) {
      throw new IllegalArgumentException("hostPresence.brainTimeoutMs must be 1000..60000");
    }
  }

  public UUID hostUuid() {
    return UUID.fromString(playerUuid);
  }

  public long discordUserIdLong() {
    return Long.parseLong(ownerSnowflake);
  }

  public HostSchedule schedule() {
    return new HostSchedule(
        ZoneId.of(timezone), LocalTime.parse(startTime), LocalTime.parse(endTime));
  }

  public Duration watchWindow() {
    return Duration.ofMinutes(watchWindowMinutes);
  }

  public Duration watchExtend() {
    return Duration.ofMinutes(watchExtendMinutes);
  }

  public Duration unwelcomedRejoinWindow() {
    return Duration.ofHours(unwelcomedRejoinWindowHours);
  }

  public Duration brainTimeout() {
    return Duration.ofMillis(brainTimeoutMs);
  }
}
