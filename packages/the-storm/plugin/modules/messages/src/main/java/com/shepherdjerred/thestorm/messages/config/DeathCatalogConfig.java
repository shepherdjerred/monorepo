package com.shepherdjerred.thestorm.messages.config;

import com.shepherdjerred.thestorm.messages.domain.DeathCatalog;
import com.shepherdjerred.thestorm.messages.domain.DeathTones;
import com.shepherdjerred.thestorm.messages.domain.TemplatePool;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** One repository-owned death catalog, parsed strictly at startup. */
public record DeathCatalogConfig(Map<String, Voices> pools) {

  public static final List<String> FILES =
      List.of(
          "deaths/environment.yml",
          "deaths/mobs.yml",
          "deaths/players.yml",
          "deaths/sequences.yml");

  public DeathCatalogConfig {
    pools = Map.copyOf(pools);
    if (pools.isEmpty()) {
      throw new IllegalArgumentException("death catalog file must contain at least one pool");
    }
  }

  /** Each situation has all three voices so catalog size cannot distort the editorial mix. */
  public record Voices(List<String> plain, List<String> playful, List<String> throwback) {
    public Voices {
      plain = List.copyOf(plain);
      playful = List.copyOf(playful);
      throwback = List.copyOf(throwback);
    }

    DeathTones parse() {
      return new DeathTones(
          TemplatePool.parse(plain), TemplatePool.parse(playful), TemplatePool.parse(throwback));
    }
  }

  public static DeathCatalog combine(List<DeathCatalogConfig> files) {
    var combined = new HashMap<String, DeathTones>();
    for (var file : files) {
      file.pools.forEach((key, voices) -> {
        if (combined.putIfAbsent(key, voices.parse()) != null) {
          throw new IllegalArgumentException("duplicate death pool: " + key);
        }
      });
    }
    return new DeathCatalog(combined);
  }
}
