package com.shepherdjerred.thestorm.core.status;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/** Main-thread catalog of games offered by enabled modules, including empty games. */
public final class GameDiscovery {
  public record Game(String id, String name, String command, String status) {}

  private final Map<String, Supplier<List<Game>>> providers = new LinkedHashMap<>();

  public void register(String owner, Supplier<List<Game>> provider) {
    if (providers.putIfAbsent(owner, provider) != null) {
      throw new IllegalStateException("Duplicate game provider: " + owner);
    }
  }

  public void unregister(String owner) {
    providers.remove(owner);
  }

  public List<Game> games() {
    var games = new ArrayList<Game>();
    providers.values().forEach(provider -> games.addAll(provider.get()));
    return List.copyOf(games);
  }
}
