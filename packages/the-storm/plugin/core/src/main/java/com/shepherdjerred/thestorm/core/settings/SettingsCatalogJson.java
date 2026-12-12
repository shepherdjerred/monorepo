package com.shepherdjerred.thestorm.core.settings;

import com.shepherdjerred.thestorm.core.settings.domain.SettingCategory;
import com.shepherdjerred.thestorm.core.settings.domain.SettingChoice;
import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingRange;
import com.shepherdjerred.thestorm.core.settings.domain.SettingShortcut;
import com.shepherdjerred.thestorm.core.settings.domain.SettingType;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.core.settings.domain.SettingsCatalog;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Reads {@code contracts/player-settings.json}, the language-neutral settings catalog the plugin
 * and the account website share. Strict: every field is required unless noted, unknown fields and
 * duplicate keys are errors, and there are no defaults.
 */
public final class SettingsCatalogJson {

  /** The classpath resource the build copies the contract to. */
  public static final String RESOURCE = "/contracts/player-settings.json";

  private static final int VERSION = 1;
  private static final JsonMapper JSON =
      JsonMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build();

  private SettingsCatalogJson() {}

  /** The catalog bundled with the plugin. */
  public static SettingsCatalog bundled() {
    try (var stream = SettingsCatalogJson.class.getResourceAsStream(RESOURCE)) {
      if (stream == null) {
        throw new IllegalStateException("The plugin jar is missing " + RESOURCE);
      }
      return parse(new String(stream.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8));
    } catch (IOException failure) {
      throw new UncheckedIOException("Cannot read " + RESOURCE, failure);
    }
  }

  /** Parses catalog JSON; any problem is an {@link IllegalArgumentException} naming the field. */
  public static SettingsCatalog parse(String json) {
    JsonNode root;
    try {
      root = JSON.readTree(json);
    } catch (JacksonException malformed) {
      throw new IllegalArgumentException("player-settings.json is not valid JSON", malformed);
    }
    fields(root, "catalog", Set.of("version", "categories", "shortcuts", "settings"), Set.of());
    var version = root.required("version");
    if (!version.isInt() || version.asInt() != VERSION) {
      throw new IllegalArgumentException("player-settings.json version must be " + VERSION);
    }
    return new SettingsCatalog(
        array(root, "categories").stream().map(SettingsCatalogJson::category).toList(),
        array(root, "shortcuts").stream().map(SettingsCatalogJson::shortcut).toList(),
        array(root, "settings").stream().map(SettingsCatalogJson::setting).toList());
  }

  private static SettingCategory category(JsonNode node) {
    fields(node, "category", Set.of("id", "label", "description", "icon"), Set.of());
    return new SettingCategory(
        text(node, "id"), text(node, "label"), text(node, "description"), text(node, "icon"));
  }

  private static SettingShortcut shortcut(JsonNode node) {
    fields(node, "shortcut", Set.of("module", "command", "label", "description", "icon"), Set.of());
    return new SettingShortcut(
        text(node, "module"),
        text(node, "command"),
        text(node, "label"),
        text(node, "description"),
        text(node, "icon"));
  }

  private static SettingDefinition setting(JsonNode node) {
    var where = node.isObject() && node.get("key") != null ? node.get("key").asString() : "setting";
    var typeId = text(node, "type");
    var type =
        SettingType.fromId(typeId)
            .orElseThrow(() -> new IllegalArgumentException(where + ": unknown type " + typeId));
    var common =
        Set.of("key", "module", "category", "type", "default", "label", "description", "web");
    var extra =
        switch (type) {
          case BOOL -> Set.<String>of();
          case ENUM -> Set.of("values");
          case INT -> Set.of("min", "max");
        };
    var required = new HashSet<>(common);
    required.addAll(extra);
    fields(node, where, required, Set.of("permission"));
    var choices =
        type == SettingType.ENUM
            ? array(node, "values").stream().map(SettingsCatalogJson::choice).toList()
            : List.<SettingChoice>of();
    var range =
        type == SettingType.INT
            ? Optional.of(new SettingRange(integer(node, "min"), integer(node, "max")))
            : Optional.<SettingRange>empty();
    var web = node.required("web");
    if (!web.isBoolean()) {
      throw new IllegalArgumentException(where + ": web must be true or false");
    }
    return new SettingDefinition(
        text(node, "key"),
        text(node, "module"),
        text(node, "category"),
        type,
        choices,
        range,
        value(type, node.required("default"), where),
        text(node, "label"),
        text(node, "description"),
        node.has("permission") ? Optional.of(text(node, "permission")) : Optional.empty(),
        web.asBoolean());
  }

  private static SettingChoice choice(JsonNode node) {
    fields(node, "choice", Set.of("id", "label"), Set.of());
    return new SettingChoice(text(node, "id"), text(node, "label"));
  }

  private static SettingValue value(SettingType type, JsonNode node, String where) {
    return switch (type) {
      case BOOL -> {
        if (!node.isBoolean()) {
          throw new IllegalArgumentException(where + ": default must be true or false");
        }
        yield SettingValue.of(node.asBoolean());
      }
      case ENUM -> {
        if (!node.isString()) {
          throw new IllegalArgumentException(where + ": default must be a choice id");
        }
        yield SettingValue.choice(node.asString());
      }
      case INT -> {
        if (!node.isInt()) {
          throw new IllegalArgumentException(where + ": default must be a whole number");
        }
        yield SettingValue.number(node.asInt());
      }
    };
  }

  private static void fields(
      JsonNode node, String where, Set<String> required, Set<String> optional) {
    if (!node.isObject()) {
      throw new IllegalArgumentException(where + " must be an object");
    }
    var present = new HashSet<String>();
    node.propertyNames().forEach(present::add);
    for (var name : required) {
      if (!present.contains(name)) {
        throw new IllegalArgumentException(where + " is missing " + name);
      }
    }
    for (var name : present) {
      if (!required.contains(name) && !optional.contains(name)) {
        throw new IllegalArgumentException(where + " has unknown field " + name);
      }
    }
  }

  private static List<JsonNode> array(JsonNode node, String field) {
    var value = node.required(field);
    if (!value.isArray()) {
      throw new IllegalArgumentException(field + " must be an array");
    }
    return value.valueStream().toList();
  }

  private static String text(JsonNode node, String field) {
    var value = node.required(field);
    if (!value.isString()) {
      throw new IllegalArgumentException(field + " must be a string");
    }
    return value.asString();
  }

  private static int integer(JsonNode node, String field) {
    var value = node.required(field);
    if (!value.isInt()) {
      throw new IllegalArgumentException(field + " must be a whole number");
    }
    return value.asInt();
  }
}
