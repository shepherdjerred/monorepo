package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.suggestion.Suggestion;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import java.lang.reflect.Proxy;
import java.util.List;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataContainer;
import org.junit.jupiter.api.Test;

final class StaffSuggestionsTest {

  @Test
  void suggestsEnumOptionsAndVisiblePlayersByArgumentPosition() throws Exception {
    var server = server(List.of(player("Alice"), player("Bob")), List.of());
    var sender = sender(server);

    var firstArg =
        StaffSuggestions.suggest(
                sender,
                "gamemode",
                List.of("<survival|creative|adventure|spectator>", "[player]"),
                new SuggestionsBuilder("/gm c", 4))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(firstArg).containsExactly("creative");

    var secondArg =
        StaffSuggestions.suggest(
                sender,
                "gamemode",
                List.of("<survival|creative|adventure|spectator>", "[player]"),
                new SuggestionsBuilder("/gm creative a", 4))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(secondArg).containsExactly("Alice");
  }

  @Test
  void suggestsLoadedWorldNamesForWorldCommand() throws Exception {
    var server = server(List.of(), List.of(world("frontier"), world("skylands")));
    var sender = sender(server);

    var worlds =
        StaffSuggestions.suggest(
                sender, "world", List.of("<name>"), new SuggestionsBuilder("/world s", 7))
            .get()
            .getList()
            .stream()
            .map(Suggestion::getText)
            .toList();
    assertThat(worlds).containsExactly("skylands");
  }

  private static Server server(List<Player> players, List<World> worlds) {
    return (Server)
        Proxy.newProxyInstance(
            Server.class.getClassLoader(),
            new Class<?>[] {Server.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getOnlinePlayers" -> players;
                  case "getWorlds" -> worlds;
                  default -> null;
                });
  }

  private static CommandSender sender(Server server) {
    return (CommandSender)
        Proxy.newProxyInstance(
            CommandSender.class.getClassLoader(),
            new Class<?>[] {CommandSender.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getServer" -> server;
                  case "hasPermission" -> true;
                  default -> null;
                });
  }

  private static Player player(String name) {
    var id = UUID.nameUUIDFromBytes(name.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    var pdc =
        (PersistentDataContainer)
            Proxy.newProxyInstance(
                PersistentDataContainer.class.getClassLoader(),
                new Class<?>[] {PersistentDataContainer.class},
                (proxy, method, args) -> "has".equals(method.getName()) ? false : null);
    return (Player)
        Proxy.newProxyInstance(
            Player.class.getClassLoader(),
            new Class<?>[] {Player.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getName" -> name;
                  case "getUniqueId" -> id;
                  case "getPersistentDataContainer" -> pdc;
                  default -> null;
                });
  }

  private static World world(String name) {
    return (World)
        Proxy.newProxyInstance(
            World.class.getClassLoader(),
            new Class<?>[] {World.class},
            (proxy, method, args) -> "getName".equals(method.getName()) ? name : null);
  }
}
