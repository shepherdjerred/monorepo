package com.shepherdjerred.thestorm.discord.app;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.towns.app.TownRoles.RoleTown;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/** Desired bridge-managed guild roles and the linked members who should hold them. */
public record DiscordRolePlan(Map<String, String> names, Map<Long, Set<String>> assigned) {
  public DiscordRolePlan {
    names = Map.copyOf(names);
    assigned =
        assigned.entrySet().stream()
            .collect(
                Collectors.toUnmodifiableMap(
                    Map.Entry::getKey, entry -> Set.copyOf(entry.getValue())));
  }

  public static DiscordRolePlan desired(
      DiscordRoleConfig config,
      Map<UUID, Links.Link> links,
      List<RoleTown> towns,
      Map<UUID, Set<String>> groups) {
    var names = new HashMap<String, String>();
    names.put("linked", config.linked());
    config.ranks().forEach((group, label) -> names.put(rankKey(group), label));
    var assignments = new HashMap<Long, Set<String>>();
    links.forEach((player, link) -> {
      var roles = new HashSet<String>();
      roles.add("linked");
      groups.getOrDefault(player, Set.of()).stream()
          .filter(config.ranks()::containsKey)
          .map(DiscordRolePlan::rankKey)
          .forEach(roles::add);
      assignments.put(link.discordUser(), roles);
    });
    for (var town : towns) {
      var key = "town:" + town.id();
      names.put(key, config.townPrefix() + town.name());
      for (var player : town.players()) {
        var link = links.get(player);
        if (link != null) requireNonNull(assignments.get(link.discordUser())).add(key);
      }
    }
    return new DiscordRolePlan(names, assignments);
  }

  private static String rankKey(String group) {
    return "rank:" + group;
  }
}
