package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.towns.app.TownRead.MapPoint;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Public Stats and LiveMap addresses used by commands and announcements. */
public final class PublicLinks {
  public static final String MAP = "https://livemap.ts-mc.net/";
  public static final String STATS = "https://stats.ts-mc.net/";

  private PublicLinks() {}

  public static String profile(UUID player) {
    return STATS + "player/" + player;
  }

  public static String playerOnMap(String player) {
    return MAP + "?player=" + encode(player);
  }

  public static String mapAt(MapPoint point) {
    return MAP
        + "#"
        + encode(point.world())
        + ":"
        + point.x()
        + ":64:"
        + point.z()
        + ":250:0:0:0:0:perspective";
  }

  private static String encode(String value) {
    return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
  }
}
