package com.shepherdjerred.thestorm.qol.domain;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/** Builds clickable BlueMap LiveMap URLs without blocking calls in Paper command adapters. */
public final class LiveMapUrl {

  public static final String BASE_URL = "https://bluemap.ts-mc.net/";

  private LiveMapUrl() {}

  /** LiveMap URL that opens following {@code playerName}. */
  public static String followUrl(String playerName) {
    var encoded = URLEncoder.encode(playerName, StandardCharsets.UTF_8).replace("+", "%20");
    return BASE_URL + "?follow=" + encoded;
  }
}
