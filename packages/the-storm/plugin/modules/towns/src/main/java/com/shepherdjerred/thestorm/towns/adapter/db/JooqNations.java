package com.shepherdjerred.thestorm.towns.adapter.db;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jooq.DSLContext;

/** Saves a single reviewed nation and retires newly redundant bilateral agreements atomically. */
final class JooqNations {
  private JooqNations() {}

  static List<Nation> load(DSLContext dsl) {
    var joined = new HashMap<String, Set<UUID>>();
    var invited = new HashMap<String, Set<UUID>>();
    for (var row : dsl.fetch("select nation_id,town_id,joined from towns_nation_link")) {
      var target = row.get(2, Integer.class) == 1 ? joined : invited;
      target
          .computeIfAbsent(row.get(0, String.class), _ -> new HashSet<>())
          .add(UUID.fromString(row.get(1, String.class)));
    }
    var nations = new ArrayList<Nation>();
    for (var row : dsl.fetch("select id,name,lead,successor from towns_nation")) {
      var id = row.get(0, String.class);
      nations.add(
          new Nation(
              UUID.fromString(id),
              row.get(1, String.class),
              new Nation.Leadership(
                  UUID.fromString(row.get(2, String.class)),
                  Optional.ofNullable(row.get(3, String.class)).map(UUID::fromString)),
              new Nation.Membership(
                  joined.getOrDefault(id, Set.of()), invited.getOrDefault(id, Set.of()))));
    }
    return nations;
  }

  static void save(DSLContext dsl, LandEdit.Diplomacy edit) {
    var id = edit.affected().id().toString();
    if (edit.before().isPresent()) {
      dsl.execute("delete from towns_nation_link where nation_id=?", id);
      if (dsl.execute("delete from towns_nation where id=?", id) != 1)
        throw new IllegalStateException("Nation no longer exists: " + id);
    }
    edit.after()
        .ifPresent(nation -> {
          dsl.execute(
              "insert into towns_nation(id,name,lead,successor) values (?,?,?,?)",
              id,
              nation.name(),
              nation.lead().toString(),
              nation.successor().map(UUID::toString).orElse(null));
          for (var member : nation.towns()) {
            dsl.execute(
                "insert into towns_nation_link(nation_id,town_id,joined) values (?,?,1)",
                id,
                member.toString());
          }
          for (var town : nation.invited()) {
            dsl.execute(
                "insert into towns_nation_link(nation_id,town_id,joined) values (?,?,0)",
                id,
                town.toString());
          }
          if (edit.action() == LandEdit.Action.JOIN || edit.action() == LandEdit.Action.CREATE) {
            dsl.execute(
                "delete from towns_nation_link where town_id=? and joined=0",
                edit.town().toString());
            dsl.execute(
                """
                delete from towns_alliance where first_town_id in
                    (select town_id from towns_nation_link where nation_id=? and joined=1)
                and second_town_id in
                    (select town_id from towns_nation_link where nation_id=? and joined=1)
                """,
                id,
                id);
          }
        });
  }

  static Optional<String> notice(DSLContext dsl, UUID player, Optional<String> existing) {
    if (dsl.fetchOne(
            "select player_id from towns_alliance_notice where player_id=?", player.toString())
        == null) return existing;
    return Optional.of(existing.map(s -> s + " ").orElse("") + TownsCopy.nationPendingRetired());
  }
}
