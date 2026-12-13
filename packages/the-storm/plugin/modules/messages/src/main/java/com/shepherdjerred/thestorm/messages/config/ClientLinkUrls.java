package com.shepherdjerred.thestorm.messages.config;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/** Destinations bundled into the game's pause-menu links. */
public final class ClientLinkUrls {
  public static final URI REPORT_BUG = URI.create("https://ts-mc.net/forums/bugs/");
  public static final URI SUPPORT = URI.create("https://docs.ts-mc.net/commands/help-and-tickets/");
  public static final URI GUIDELINES = URI.create("https://ts-mc.net/forums/rules/");
  public static final URI ANNOUNCEMENTS = URI.create("https://ts-mc.net/forums/news/");
  public static final URI FEEDBACK = URI.create("https://ts-mc.net/forums/feedback/");
  public static final URI STATUS = URI.create("https://stats.ts-mc.net/server");

  private ClientLinkUrls() {}

  public static URI stats(String name) {
    return URI.create("https://stats.ts-mc.net/player/" + encode(name));
  }

  public static URI liveMap(String name) {
    return URI.create("https://livemap.ts-mc.net/?follow=" + encode(name));
  }

  private static String encode(String name) {
    return URLEncoder.encode(name, StandardCharsets.UTF_8).replace("+", "%20");
  }
}
