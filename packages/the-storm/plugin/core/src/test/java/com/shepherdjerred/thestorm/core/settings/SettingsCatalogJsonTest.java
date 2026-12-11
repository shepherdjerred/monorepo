package com.shepherdjerred.thestorm.core.settings;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.settings.domain.SettingDefinition;
import com.shepherdjerred.thestorm.core.settings.domain.SettingType;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import org.junit.jupiter.api.Test;

final class SettingsCatalogJsonTest {

  private static final String VALID =
      """
      {
        "version": 1,
        "categories": [
          {"id": "chat", "label": "Chat", "description": "Chat things.", "icon": "minecraft:book"}
        ],
        "shortcuts": [],
        "settings": [
          {"key": "chat.messages", "module": "chat", "category": "chat", "type": "bool",
           "default": true, "label": "Messages", "description": "Get messages.", "web": true},
          {"key": "chat.focus", "module": "chat", "category": "chat", "type": "enum",
           "values": [{"id": "global", "label": "Global"}, {"id": "town", "label": "Town"}],
           "default": "town", "label": "Focus", "description": "Where chat goes.", "web": false,
           "permission": "thestorm.chat.focus"},
          {"key": "chat.volume", "module": "chat", "category": "chat", "type": "int",
           "min": 0, "max": 10, "default": 3, "label": "Volume", "description": "How loud.",
           "web": true}
        ]
      }
      """;

  @Test
  void bundledCatalogParses() {
    var catalog = SettingsCatalogJson.bundled();
    assertThat(catalog.settings()).isNotEmpty();
    assertThat(catalog.find("skills.ability_trigger").orElseThrow().type())
        .isEqualTo(SettingType.ENUM);
    assertThat(catalog.shortcuts()).extracting(s -> s.command()).contains("title");
  }

  @Test
  void parsesEveryType() {
    var catalog = SettingsCatalogJson.parse(VALID);
    assertThat(catalog.settings())
        .extracting(SettingDefinition::defaultValue)
        .containsExactly(
            SettingValue.of(true), SettingValue.choice("town"), SettingValue.number(3));
    assertThat(catalog.find("chat.focus").orElseThrow().permission())
        .contains("thestorm.chat.focus");
    assertThat(catalog.find("chat.volume").orElseThrow().web()).isTrue();
  }

  @Test
  void rejectsUnknownMissingAndMistypedFields() {
    assertThatThrownBy(() ->
            SettingsCatalogJson.parse(
                VALID.replace("\"web\": true}", "\"web\": true, \"extra\": 1}")))
        .hasMessageContaining("unknown field extra");
    assertThatThrownBy(
            () -> SettingsCatalogJson.parse(VALID.replace("\"label\": \"Messages\", ", "")))
        .hasMessageContaining("missing label");
    assertThatThrownBy(() ->
            SettingsCatalogJson.parse(VALID.replace("\"default\": true", "\"default\": \"yes\"")))
        .hasMessageContaining("default must be true or false");
    assertThatThrownBy(() -> SettingsCatalogJson.parse(VALID.replace("\"min\": 0, ", "")))
        .hasMessageContaining("missing min");
    assertThatThrownBy(() ->
            SettingsCatalogJson.parse(VALID.replace("\"type\": \"bool\"", "\"type\": \"float\"")))
        .hasMessageContaining("unknown type float");
    assertThatThrownBy(
            () -> SettingsCatalogJson.parse(VALID.replace("\"version\": 1", "\"version\": 2")))
        .hasMessageContaining("version must be 1");
    assertThatThrownBy(() ->
            SettingsCatalogJson.parse(
                VALID.replace("\"default\": \"town\"", "\"default\": \"war\"")))
        .hasMessageContaining("not a valid value");
    assertThatThrownBy(() -> SettingsCatalogJson.parse("{\"version\": 1, \"version\": 1}"))
        .hasMessageContaining("not valid JSON");
  }
}
