package com.shepherdjerred.mcbridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.shepherdjerred.mcbridge.adapter.http.Fields;
import com.shepherdjerred.mcbridge.adapter.http.Json;
import com.shepherdjerred.mcbridge.adapter.http.Request;
import com.shepherdjerred.mcbridge.adapter.http.Response;
import com.shepherdjerred.mcbridge.adapter.http.Router;
import com.shepherdjerred.mcbridge.adapter.paper.RegionReader;
import com.shepherdjerred.mcbridge.adapter.paper.ServerService;
import com.shepherdjerred.mcbridge.adapter.worldedit.SnapshotStore;
import com.shepherdjerred.mcbridge.adapter.worldedit.WorldEditService;
import com.shepherdjerred.mcbridge.app.Actors;
import com.shepherdjerred.mcbridge.domain.ActorName;
import com.shepherdjerred.mcbridge.domain.ActorRequests;
import com.shepherdjerred.mcbridge.domain.BridgeEvent;
import com.shepherdjerred.mcbridge.domain.BridgeException;
import com.shepherdjerred.mcbridge.domain.EventRing;
import com.shepherdjerred.mcbridge.domain.Limits;
import com.shepherdjerred.mcbridge.domain.Rotation;
import com.shepherdjerred.mcbridge.domain.SessionName;
import com.shepherdjerred.mcbridge.domain.SnapshotId;
import com.shepherdjerred.mcbridge.domain.WeOp;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/** The {@code /v1} routes of the wire contract, bound to the services. */
final class BridgeRoutes {
  static final int API_VERSION = 1;

  private static final Set<String> NO_KEYS = Set.of();
  private static final Set<String> POS_KEYS = Set.of("pos");
  private static final Set<String> WE_OP_KEYS = Set.of("command", "pos1", "pos2", "at");

  private final String bridgeVersion;
  private final ServerService server;
  private final RegionReader regions;
  private final WorldEditService worldEdit;
  private final SnapshotStore snapshots;
  private final EventRing events;
  private final Actors actors;

  /** The services the routes call. */
  record Services(
      ServerService server,
      RegionReader regions,
      WorldEditService worldEdit,
      SnapshotStore snapshots,
      EventRing events,
      Actors actors) {}

  BridgeRoutes(String bridgeVersion, Services services) {
    this.bridgeVersion = bridgeVersion;
    this.server = services.server();
    this.regions = services.regions();
    this.worldEdit = services.worldEdit();
    this.snapshots = services.snapshots();
    this.events = services.events();
    this.actors = services.actors();
  }

  Router router() {
    return new Router()
        .add("GET", "/v1/health", this::health)
        .add("GET", "/v1/info", this::info)
        .add("GET", "/v1/registry", this::registry)
        .add("POST", "/v1/command", this::command)
        .add(
            "POST",
            "/v1/evidence",
            request -> {
              request.json(
                  Set.of(
                      "action", "player", "text", "surface", "since", "until", "after", "limit",
                      "id"));
              return Response.json(
                  com.google.gson.JsonParser.parseString(
                          server.evidence(
                              new String(request.body(), java.nio.charset.StandardCharsets.UTF_8)))
                      .getAsJsonObject());
            })
        .add("POST", "/v1/regions/read", this::readRegion)
        .add(
            "POST",
            "/v1/capture/inspect",
            request ->
                Response.json(server.captureInspection(request.json(Set.of("box")).box("box"))))
        .add(
            "POST",
            "/v1/capture/player",
            request ->
                Response.json(
                    server.capturePlayer(request.json(Set.of("name")).nonEmptyString("name"))))
        .add(
            "POST",
            "/v1/capture/prepare",
            request -> {
              var fields = request.json(Set.of("name", "resource", "id"));
              return Response.json(
                  server.capturePrepare(
                      fields.nonEmptyString("name"),
                      fields.nonEmptyString("resource"),
                      fields.nonEmptyString("id")));
            })
        .add(
            "POST",
            "/v1/capture/cleanup",
            request -> {
              var fields = request.json(Set.of("name", "resource", "id"));
              return Response.json(
                  server.captureCleanup(
                      fields.nonEmptyString("name"),
                      fields.nonEmptyString("resource"),
                      fields.nonEmptyString("id")));
            })
        .add(
            "POST",
            "/v1/capture/player/restore",
            request ->
                Response.json(
                    server.restoreCapturePlayer(
                        request.json(Set.of("checkpoint", "expectedInventory")))))
        .add("POST", "/v1/snapshots", this::createSnapshot)
        .add("GET", "/v1/snapshots", request -> Response.json(snapshots.list()))
        .add("GET", "/v1/snapshots/:id", this::snapshotBytes)
        .add("POST", "/v1/snapshots/:id/restore", this::restoreSnapshot)
        .add("POST", "/v1/we/run", this::weRun)
        .add("POST", "/v1/we/paste", this::wePaste)
        .add("POST", "/v1/we/undo", this::weUndo)
        .add("GET", "/v1/players", request -> Response.json(server.players()))
        .add("GET", "/v1/events", this::events)
        .add("POST", "/v1/actors", this::spawnActor)
        .add("GET", "/v1/actors", request -> Response.json(actors.list()))
        .add("GET", "/v1/actors/:name", request -> Response.json(actors.observe(actor(request))))
        .add("DELETE", "/v1/actors/:name", request -> Response.json(actors.remove(actor(request))))
        .add("POST", "/v1/actors/:name/goto", this::actorGoto)
        .add("POST", "/v1/actors/:name/look", this::actorLook)
        .add("POST", "/v1/actors/:name/equip", this::actorEquip)
        .add("POST", "/v1/actors/:name/command", this::actorCommand)
        .add("POST", "/v1/actors/:name/chat", this::actorChat)
        .add("POST", "/v1/actors/:name/break", this::actorBreak)
        .add("POST", "/v1/actors/:name/place", this::actorPlace)
        .add("POST", "/v1/actors/:name/use", this::actorUse)
        .add("POST", "/v1/actors/:name/attack", this::actorAttack);
  }

  private Response health(Request request) {
    JsonObject response = new JsonObject();
    response.addProperty("ok", true);
    response.addProperty("apiVersion", API_VERSION);
    response.addProperty("bridgeVersion", bridgeVersion);
    return Response.json(response);
  }

  private Response info(Request request) {
    JsonObject response = server.serverFacts();
    response.addProperty("apiVersion", API_VERSION);
    response.addProperty("bridgeVersion", bridgeVersion);
    response.addProperty("dataVersion", worldEdit.dataVersion());
    JsonArray capabilities = new JsonArray();
    capabilities.add("worldedit");
    if (server.captureSupported()) capabilities.add("capture");
    if (actors.supported()) {
      capabilities.add("citizens");
    }
    response.add("capabilities", capabilities);
    return Response.json(response);
  }

  private Response registry(Request request) {
    JsonObject facts = server.serverFacts();
    JsonObject response = new JsonObject();
    response.addProperty("dataVersion", worldEdit.dataVersion());
    response.add("minecraftVersion", facts.get("minecraftVersion"));
    response.add("blocks", worldEdit.registryBlocks());
    return Response.json(response);
  }

  private Response command(Request request) {
    Fields body = request.json(Set.of("command"));
    return Response.json(server.command(body.nonEmptyString("command")));
  }

  private Response readRegion(Request request) {
    return Response.json(regions.read(request.json(Fields.BOX_KEYS).asBox()));
  }

  private Response createSnapshot(Request request) {
    Fields body = request.json(Set.of("box", "label"));
    String label = body.optionalString("label").orElse(null);
    if (label != null && label.length() > 80) {
      throw BridgeException.badRequest("label must be at most 80 characters");
    }
    return Response.json(snapshots.create(body.box("box"), Optional.ofNullable(label)));
  }

  private Response snapshotBytes(Request request) {
    return Response.bytes(snapshots.bytes(new SnapshotId(request.param("id"))));
  }

  private Response restoreSnapshot(Request request) {
    if (request.hasBody()) {
      request.json(NO_KEYS);
    }
    return Response.json(snapshots.restore(new SnapshotId(request.param("id"))));
  }

  private Response weRun(Request request) {
    Fields body = request.json(Set.of("session", "world", "ops"));
    JsonArray rawOps = body.array("ops");
    if (rawOps.isEmpty() || rawOps.size() > Limits.MAX_WE_OPS) {
      throw BridgeException.badRequest("ops must hold 1.." + Limits.MAX_WE_OPS + " entries");
    }
    List<WeOp> ops = new ArrayList<>();
    for (int i = 0; i < rawOps.size(); i++) {
      Fields op = Fields.of(rawOps.get(i), "body.ops[" + i + "]", WE_OP_KEYS);
      ops.add(
          new WeOp(
              op.nonEmptyString("command"),
              op.optionalBlockPos("pos1").orElse(null),
              op.optionalBlockPos("pos2").orElse(null),
              op.optionalBlockPos("at").orElse(null)));
    }
    return Response.json(
        worldEdit.run(new SessionName(body.string("session")), body.nonEmptyString("world"), ops));
  }

  private Response wePaste(Request request) {
    Fields body =
        request.json(
            Set.of("session", "world", "schematic", "at", "rotate", "ignoreAir", "history"));
    byte[] schematic;
    try {
      schematic = Base64.getDecoder().decode(body.nonEmptyString("schematic"));
    } catch (IllegalArgumentException e) {
      throw BridgeException.badRequest("schematic is not valid base64");
    }
    WorldEditService.PasteResult result =
        worldEdit.paste(
            new SessionName(body.string("session")),
            body.nonEmptyString("world"),
            WorldEditService.decode(schematic),
            new WorldEditService.PastePlacement(
                body.blockPos("at"),
                new Rotation(body.integer("rotate")),
                body.bool("ignoreAir"),
                body.optionalBool("history").orElse(true)));
    JsonObject response = new JsonObject();
    response.addProperty("changed", result.changed());
    response.add("min", Json.pos(result.min()));
    response.add("max", Json.pos(result.max()));
    response.addProperty("historySize", result.historySize());
    return Response.json(response);
  }

  private Response weUndo(Request request) {
    Fields body = request.json(Set.of("session", "steps"));
    int steps = body.integer("steps");
    if (steps < 1 || steps > Limits.MAX_UNDO_STEPS) {
      throw BridgeException.badRequest("steps must be 1.." + Limits.MAX_UNDO_STEPS);
    }
    return Response.json(worldEdit.undo(new SessionName(body.string("session")), steps));
  }

  private Response events(Request request) {
    request.requireQueryKeys(Set.of("since", "limit"));
    long since = request.queryLong("since", 0);
    long limit = request.queryLong("limit", Limits.MAX_EVENT_PAGE);
    if (limit < 1 || limit > Limits.MAX_EVENT_PAGE) {
      throw BridgeException.badRequest("limit must be 1.." + Limits.MAX_EVENT_PAGE);
    }
    EventRing.Page page = events.since(since, (int) limit);
    JsonArray list = new JsonArray();
    for (BridgeEvent event : page.events()) {
      list.add(Json.event(event));
    }
    JsonObject response = new JsonObject();
    response.addProperty("cursor", page.cursor());
    response.addProperty("truncated", page.truncated());
    response.add("events", list);
    return Response.json(response);
  }

  private static ActorName actor(Request request) {
    return new ActorName(request.param("name"));
  }

  private Response spawnActor(Request request) {
    Fields body = request.json(Set.of("name", "world", "at", "gameMode", "op", "pickupItems"));
    return Response.json(
        actors.spawn(
            new ActorRequests.Spawn(
                new ActorName(body.string("name")),
                body.nonEmptyString("world"),
                body.blockPos("at"),
                body.optionalString("gameMode")
                    .map(ActorRequests.Mode::parse)
                    .orElse(ActorRequests.Mode.SURVIVAL),
                body.optionalBool("op").orElse(false),
                body.optionalBool("pickupItems").orElse(false))));
  }

  private Response actorGoto(Request request) {
    Fields body = request.json(Set.of("pos", "range", "timeoutMs"));
    return Response.json(
        actors.goTo(
            actor(request),
            ActorRequests.Goto.of(
                body.blockPos("pos"),
                body.optionalNumber("range"),
                body.optionalInteger("timeoutMs"))));
  }

  private Response actorLook(Request request) {
    return Response.json(actors.look(actor(request), request.json(POS_KEYS).blockPos("pos")));
  }

  private Response actorEquip(Request request) {
    Fields body = request.json(Set.of("item", "count", "slot"));
    return Response.json(
        actors.equip(
            actor(request),
            new ActorRequests.Equip(
                body.nonEmptyString("item"),
                body.optionalInteger("count").orElse(1),
                body.optionalString("slot")
                    .map(ActorRequests.Slot::parse)
                    .orElse(ActorRequests.Slot.HAND))));
  }

  private Response actorCommand(Request request) {
    Fields body = request.json(Set.of("command"));
    return Response.json(actors.command(actor(request), body.nonEmptyString("command")));
  }

  private Response actorChat(Request request) {
    Fields body = request.json(Set.of("message"));
    return Response.json(
        actors.chat(actor(request), new ActorRequests.Chat(body.string("message"))));
  }

  private Response actorBreak(Request request) {
    return Response.json(actors.breakBlock(actor(request), request.json(POS_KEYS).blockPos("pos")));
  }

  private Response actorPlace(Request request) {
    Fields body = request.json(Set.of("pos", "block"));
    return Response.json(
        actors.place(actor(request), body.blockPos("pos"), body.nonEmptyString("block")));
  }

  private Response actorUse(Request request) {
    return Response.json(actors.use(actor(request), request.json(POS_KEYS).blockPos("pos")));
  }

  private Response actorAttack(Request request) {
    Fields body = request.json(Set.of("entity", "type"));
    return Response.json(
        actors.attack(
            actor(request),
            ActorRequests.attackTarget(
                body.optionalString("entity"), body.optionalString("type"))));
  }
}
