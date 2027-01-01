package com.shepherdjerred.thestorm.settings.adapter.http;

import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** The language-neutral v1 Storm Account snapshot, change and acknowledgement format. */
public final class AccountWire {

  public static final int PAGE_SIZE = 50;
  private static final String CODE = "[0-9A-Z]{3}(?:-[0-9A-Z]{3}){2}";
  private static final JsonMapper JSON = JsonMapper.builder().build();

  private AccountWire() {}

  public record Change(UUID id, UUID player, String key, SettingValue value) {}

  public record Snapshot(String playerName, Map<String, SettingState> settings) {
    public Snapshot {
      settings = Map.copyOf(settings);
    }

    public String json() {
      var payload = JSON.createObjectNode();
      payload.put("version", 1);
      payload.put("playerName", playerName);
      var entries = payload.putObject("settings");
      settings.forEach((key, state) -> {
        var entry = entries.putObject(key);
        switch (state) {
          case SettingState.Available(var value) -> {
            entry.put("status", "available");
            value(entry, value);
          }
          case SettingState.Unavailable(var reason) -> {
            entry.put("status", "unavailable");
            entry.put("reason", shortReason(reason));
          }
        }
      });
      return JSON.writeValueAsString(payload);
    }
  }

  public sealed interface Ack permits Applied, Rejected {
    String json();
  }

  public record Applied(SettingValue value) implements Ack {
    @Override
    public String json() {
      var node = JSON.createObjectNode();
      node.put("status", "applied");
      AccountWire.value(node, value);
      return JSON.writeValueAsString(node);
    }
  }

  public record Rejected(String reason) implements Ack {
    @Override
    public String json() {
      var node = JSON.createObjectNode();
      node.put("status", "rejected");
      node.put("reason", shortReason(reason));
      return JSON.writeValueAsString(node);
    }
  }

  /** A code to type on the website. Printing it says nothing. */
  public record Code(String text) {
    @Override
    public String toString() {
      return "Storm Account code";
    }
  }

  static String codeRequest(String link) {
    return JSON.writeValueAsString(JSON.createObjectNode().put("link", link));
  }

  static Code code(String body) {
    try {
      var root = JSON.readTree(body);
      var text = root.path("code").asString();
      if (root.path("version").asInt() == 1 && text.matches(CODE)) return new Code(text);
    } catch (JacksonException _) {
      // The parser's own message can quote the code.
      throw invalidCode();
    }
    throw invalidCode();
  }

  private static IllegalArgumentException invalidCode() {
    return new IllegalArgumentException("Invalid Storm Account code reply");
  }

  public static List<Change> changes(String body) {
    var root = JSON.readTree(body);
    var batch = root.path("changes");
    if (root.size() != 2
        || !root.path("version").isIntegralNumber()
        || root.path("version").intValue() != 1
        || !batch.isArray()
        || batch.size() > PAGE_SIZE) {
      throw new IllegalArgumentException("Invalid Storm Account change batch");
    }
    var unique = new LinkedHashMap<UUID, Change>();
    for (var row : batch) {
      if (!row.isObject() || row.size() != 4) {
        throw new IllegalArgumentException("Invalid Storm Account change");
      }
      var id = id(row.path("id"));
      var player = id(row.path("playerId"));
      var key = row.path("key").asString();
      if (key.length() > 96 || !key.matches("[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*)+")) {
        throw new IllegalArgumentException("Invalid Storm Account setting key");
      }
      if (unique.putIfAbsent(id, new Change(id, player, key, value(row.path("value")))) != null) {
        throw new IllegalArgumentException("Repeated Storm Account change id");
      }
    }
    return List.copyOf(unique.values());
  }

  private static UUID id(JsonNode value) {
    var id = value.asString();
    if (!id.matches("[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}")) {
      throw new IllegalArgumentException("Invalid Storm Account identifier");
    }
    return UUID.fromString(id);
  }

  private static SettingValue value(JsonNode value) {
    if (value.isBoolean()) return SettingValue.of(value.booleanValue());
    if (value.isString() && !value.asString().isEmpty() && value.asString().length() <= 96) {
      return SettingValue.choice(value.asString());
    }
    if (value.isIntegralNumber() && value.canConvertToInt())
      return SettingValue.number(value.intValue());
    throw new IllegalArgumentException("Invalid Storm Account setting value");
  }

  private static void value(ObjectNode node, SettingValue value) {
    switch (value) {
      case SettingValue.Bool(var on) -> node.put("value", on);
      case SettingValue.Choice(var id) -> node.put("value", id);
      case SettingValue.Whole(var number) -> node.put("value", number);
    }
  }

  private static String shortReason(String reason) {
    return reason
        .codePoints()
        .limit(240)
        .collect(StringBuilder::new, StringBuilder::appendCodePoint, StringBuilder::append)
        .toString();
  }
}
