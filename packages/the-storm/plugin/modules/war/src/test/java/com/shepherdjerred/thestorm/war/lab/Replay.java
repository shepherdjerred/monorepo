package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.sim.Sighting;
import com.shepherdjerred.thestorm.war.domain.Conquest;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.War;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import tools.jackson.databind.json.JsonMapper;

/**
 * A battle as a file somebody can watch: version 1 of the lab's replay format, which the viewer
 * reads. Frames are every {@link #FRAME_TICKS} ticks.
 */
final class Replay {

  static final int FRAME_TICKS = 5;

  private static final int VERSION = 1;
  private static final String EMPTY =
      "<script type=\"application/json\" id=\"replay\">null</script>";

  private final Map<String, Object> head = new LinkedHashMap<>();
  private final Landscape land;
  private final List<Tile> chunks;
  private final Map<UUID, Integer> actors = new LinkedHashMap<>();
  private final List<Map<String, Object>> cast = new ArrayList<>();
  private final List<Map<String, Object>> frames = new ArrayList<>();
  private final List<Map<String, Object>> events = new ArrayList<>();

  /** Starts a replay of {@code seed} on {@code land}, which is painted as it is now. */
  Replay(Course course, long seed, Landscape land, Conquest conquest) {
    this.land = land;
    this.chunks = conquest.tiles();
    head.put("version", VERSION);
    head.put("title", course.name() + ", seed " + seed);
    head.put("course", course.name());
    head.put("seed", seed);
    head.put("map", map());
    head.put("chunks", chunks.stream().map(tile -> chunk(conquest, tile)).toList());
    head.put("sides", List.of(Side.ATTACKERS.name(), Side.DEFENDERS.name()));
  }

  private Map<String, Object> map() {
    var bounds = land.bounds();
    var heights = new byte[bounds.sizeX() * bounds.sizeZ()];
    var colors = new byte[heights.length];
    for (var z = 0; z < bounds.sizeZ(); z++) {
      for (var x = 0; x < bounds.sizeX(); x++) {
        var column = land.column(bounds.origin().x() + x, bounds.origin().z() + z);
        heights[z * bounds.sizeX() + x] = (byte) column.height();
        colors[z * bounds.sizeX() + x] = (byte) color(column.top());
      }
    }
    var map = new LinkedHashMap<String, Object>();
    map.put("originX", bounds.origin().x());
    map.put("originZ", bounds.origin().z());
    map.put("width", bounds.sizeX());
    map.put("depth", bounds.sizeZ());
    map.put("minY", bounds.origin().y());
    map.put("palette", Arrays.stream(Stuff.values()).map(Stuff::color).toList());
    map.put("heights", Base64.getEncoder().encodeToString(heights));
    map.put("colors", Base64.getEncoder().encodeToString(colors));
    return map;
  }

  private static int color(Stuff stuff) {
    return List.of(Stuff.values()).indexOf(stuff);
  }

  private static Map<String, Object> chunk(Conquest conquest, Tile tile) {
    var owner = conquest.holder(tile).map(Replay::index).orElse(-1);
    return fields("x", tile.x(), "z", tile.z(), "owner", owner);
  }

  private static int index(Side side) {
    return side == Side.ATTACKERS ? 0 : 1;
  }

  /** A JSON object of alternating names and values, in that order. */
  private static Map<String, Object> fields(Object... pairs) {
    var fields = new LinkedHashMap<String, Object>();
    for (var n = 0; n < pairs.length; n += 2) fields.put((String) pairs[n], pairs[n + 1]);
    return fields;
  }

  /** Adds an automaton to the cast. */
  void cast(UUID id, Side side, boolean archer) {
    var number = actors.size() + 1;
    actors.put(id, actors.size());
    var name = (side == Side.ATTACKERS ? "a" : "d") + number;
    cast.add(
        fields(
            "side",
            index(side),
            "kind",
            "automaton",
            "role",
            archer ? "archer" : "fighter",
            "name",
            name));
  }

  void frame(long tick, List<Sighting> sightings) {
    var standing = sightings.stream().filter(Sighting::alive).map(this::sighting).toList();
    frames.add(fields("t", tick, "a", standing));
  }

  private List<Object> sighting(Sighting seen) {
    return List.of(
        actor(seen.id()),
        tenth(seen.stance().pos().x()),
        tenth(seen.stance().pos().y()),
        tenth(seen.stance().pos().z()),
        Math.round(seen.stance().yaw()),
        tenth(seen.condition().health()),
        state(seen.condition().activity()));
  }

  private static int state(Sighting.Activity activity) {
    return switch (activity) {
      case MOVING -> 0;
      case HOLDING -> 1;
      case FIGHTING -> 2;
      case STUCK -> 3;
    };
  }

  private static double tenth(double value) {
    return Math.round(value * 10) / 10.0;
  }

  private int actor(UUID id) {
    var actor = actors.get(id);
    if (actor == null) throw new IllegalArgumentException("nobody cast as " + id);
    return actor;
  }

  /** Something that happened to an automaton: a {@code death}, {@code spawn} and so on. */
  void event(long tick, String type, UUID id) {
    events.add(fields("t", tick, "type", type, "actor", actor(id)));
  }

  void taken(long tick, Conquest.Capture capture) {
    var chunk = chunks.indexOf(capture.tile());
    events.add(fields("t", tick, "type", "owner", "chunk", chunk, "side", index(capture.by())));
  }

  void blast(long tick, Vec3 at, double radius) {
    events.add(
        fields("t", tick, "type", "blast", "x", at.x(), "y", at.y(), "z", at.z(), "r", radius));
  }

  void changed(long tick, List<Landscape.Column> columns) {
    var cells =
        columns.stream()
            .map(column -> List.of(column.x(), column.z(), column.height(), color(column.top())))
            .toList();
    events.add(fields("t", tick, "type", "blocks", "cells", cells));
  }

  void over(long tick, War.Ending ending) {
    events.add(
        fields(
            "t", tick, "type", "over", "winner", index(ending.winner()), "reason", ending.name()));
  }

  /** The whole battle as JSON. */
  String json(Scorecard card) {
    return json(card.scores());
  }

  String json(Map<String, Object> scores) {
    var all = new LinkedHashMap<>(head);
    all.put("actors", cast);
    all.put("frames", frames);
    all.put("events", events);
    all.put("scores", scores);
    return JsonMapper.shared().writeValueAsString(all);
  }

  /** {@code json} inside the viewer page {@code template}. */
  static String html(String template, String json) {
    var at = template.indexOf(EMPTY);
    if (at < 0 || template.indexOf(EMPTY, at + 1) >= 0) {
      throw new IllegalArgumentException("a viewer has exactly one place for a replay");
    }
    return template.replace(EMPTY, EMPTY.replace("null", json.replace("<", "\\u003c")));
  }
}
