package com.shepherdjerred.thestorm.core.settings.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.result.Result;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class SettingDefinitionTest {

  static SettingDefinition bool(String key, boolean defaultValue) {
    return new SettingDefinition(
        key,
        key.substring(0, key.indexOf('.')),
        "chat",
        SettingType.BOOL,
        List.of(),
        Optional.empty(),
        SettingValue.of(defaultValue),
        "Label",
        "Description.",
        Optional.empty(),
        true);
  }

  static SettingDefinition choice(String key) {
    return new SettingDefinition(
        key,
        key.substring(0, key.indexOf('.')),
        "chat",
        SettingType.ENUM,
        List.of(new SettingChoice("gui", "Menu"), new SettingChoice("chat", "Chat")),
        Optional.empty(),
        SettingValue.choice("gui"),
        "View",
        "Which view opens.",
        Optional.empty(),
        true);
  }

  static SettingDefinition whole(String key) {
    return new SettingDefinition(
        key,
        key.substring(0, key.indexOf('.')),
        "chat",
        SettingType.INT,
        List.of(),
        Optional.of(new SettingRange(1, 10)),
        SettingValue.number(5),
        "Volume",
        "How loud.",
        Optional.of("thestorm.test.volume"),
        false);
  }

  @Test
  void boolParsesCommonWordsAndFlips() {
    var setting = bool("chat.messages", true);
    assertThat(setting.parse(" ON ")).isEqualTo(Result.ok(SettingValue.of(true)));
    assertThat(setting.parse("false")).isEqualTo(Result.ok(SettingValue.of(false)));
    assertThat(setting.parse("maybe")).isEqualTo(Result.err("Label is on or off."));
    assertThat(setting.next(SettingValue.of(true))).contains(SettingValue.of(false));
    assertThat(setting.display(SettingValue.of(true))).isEqualTo("On");
    assertThat(setting.suggestions()).containsExactly("on", "off");
  }

  @Test
  void enumParsesIdsCyclesAndShowsLabels() {
    var setting = choice("skills.default_view");
    assertThat(setting.parse("Chat")).isEqualTo(Result.ok(SettingValue.choice("chat")));
    assertThat(setting.parse("book")).isEqualTo(Result.err("View is one of: gui, chat."));
    assertThat(setting.next(SettingValue.choice("gui"))).contains(SettingValue.choice("chat"));
    assertThat(setting.next(SettingValue.choice("chat"))).contains(SettingValue.choice("gui"));
    assertThat(setting.display(SettingValue.choice("chat"))).isEqualTo("Chat");
    assertThat(setting.problem(SettingValue.choice("book"))).isPresent();
    assertThat(setting.problem(SettingValue.of(true))).isPresent();
  }

  @Test
  void intParsesWithinRangeAndHasNoNext() {
    var setting = whole("hud.volume");
    assertThat(setting.parse("10")).isEqualTo(Result.ok(SettingValue.number(10)));
    assertThat(setting.parse("11")).isEqualTo(Result.err("Volume is a whole number from 1 to 10."));
    assertThat(setting.parse("ten")).isInstanceOf(Result.Err.class);
    assertThat(setting.next(SettingValue.number(3))).isEmpty();
    assertThat(setting.problem(SettingValue.number(0))).isPresent();
    assertThat(setting.suggestions()).containsExactly("1", "10");
  }

  @Test
  void rejectsBrokenDefinitions() {
    assertThatThrownBy(() -> bool("messages", true)).isInstanceOf(RuntimeException.class);
    assertThatThrownBy(() ->
            new SettingDefinition(
                "chat.focus",
                "towns",
                "chat",
                SettingType.BOOL,
                List.of(),
                Optional.empty(),
                SettingValue.of(true),
                "Label",
                "Description.",
                Optional.empty(),
                true))
        .hasMessageContaining("must start with its module");
    assertThatThrownBy(() ->
            new SettingDefinition(
                "chat.focus",
                "chat",
                "chat",
                SettingType.ENUM,
                List.of(new SettingChoice("a", "A"), new SettingChoice("b", "B")),
                Optional.empty(),
                SettingValue.choice("c"),
                "Label",
                "Description.",
                Optional.empty(),
                true))
        .hasMessageContaining("default c is not a valid value");
    assertThatThrownBy(() ->
            new SettingDefinition(
                "chat.focus",
                "chat",
                "chat",
                SettingType.ENUM,
                List.of(new SettingChoice("a", "A"), new SettingChoice("a", "B")),
                Optional.empty(),
                SettingValue.choice("a"),
                "Label",
                "Description.",
                Optional.empty(),
                true))
        .hasMessageContaining("repeated");
    assertThatThrownBy(() -> new SettingRange(3, 3)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void catalogChecksCategoriesKeysAndCoverage() {
    var chat = new SettingCategory("chat", "Chat", "Chat things.", "minecraft:book");
    var catalog =
        new SettingsCatalog(
            List.of(chat),
            List.of(
                new SettingShortcut(
                    "titles", "title", "Titles", "Choose a title.", "minecraft:name_tag")),
            List.of(bool("chat.messages", true), choice("skills.default_view")));
    assertThat(catalog.find("chat.messages")).isPresent();
    assertThat(catalog.in("chat")).hasSize(2);

    var narrowed = catalog.forModules(java.util.Set.of("chat"));
    assertThat(narrowed.settings())
        .extracting(SettingDefinition::key)
        .containsExactly("chat.messages");
    assertThat(narrowed.shortcuts()).isEmpty();

    assertThat(
            catalog.coverageProblems(
                java.util.Set.of("chat", "skills"),
                java.util.Set.of("chat.messages", "skills.default_view")))
        .isEmpty();
    assertThat(
            catalog.coverageProblems(
                java.util.Set.of("chat"), java.util.Set.of("skills.default_view", "chat.focus")))
        .containsExactly(
            "chat.messages has no binding from module chat",
            "chat.focus is bound but missing from the settings catalog",
            "skills.default_view is bound but its module skills is not enabled");

    assertThatThrownBy(
            () -> new SettingsCatalog(List.of(), List.of(), List.of(bool("chat.messages", true))))
        .hasMessageContaining("unknown category");
    assertThatThrownBy(() ->
            new SettingsCatalog(
                List.of(chat),
                List.of(),
                List.of(bool("chat.messages", true), bool("chat.messages", false))))
        .hasMessageContaining("repeated");
    assertThatThrownBy(() -> new SettingsCatalog(List.of(chat), List.of(), List.of()))
        .hasMessageContaining("has no settings");
  }
}
