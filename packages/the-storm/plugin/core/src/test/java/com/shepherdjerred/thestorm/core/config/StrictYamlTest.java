package com.shepherdjerred.thestorm.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import com.shepherdjerred.thestorm.core.result.Result;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class StrictYamlTest {

  record Reward(String item, int amount) {
    Reward {
      if (amount <= 0) {
        throw new IllegalArgumentException("amount must be positive");
      }
    }
  }

  record Quest(String name, List<Reward> rewards) {
    Quest {
      rewards = List.copyOf(rewards);
    }
  }

  @Test
  void parsesAValidDocument() {
    var yaml =
        """
        name: A Blacksmith's Task
        rewards:
          - item: IRON_INGOT
            amount: 32
        """;

    assertThat(StrictYaml.parse("quest.yml", yaml, Quest.class))
        .isEqualTo(
            Result.ok(new Quest("A Blacksmith's Task", List.of(new Reward("IRON_INGOT", 32)))));
  }

  @Test
  void rejectsUnknownKeys() {
    var result = StrictYaml.parse("quest.yml", "name: x\nrewards: []\nextra: 1\n", Quest.class);

    assertThat(problems(result))
        .singleElement()
        .satisfies(problem -> {
          assertThat(problem.source()).isEqualTo("quest.yml");
          assertThat(problem.message()).contains("extra");
        });
  }

  @Test
  void rejectsDuplicateKeysAtEveryDepth() {
    var topLevel = "name: first\nname: second\nrewards: []\n";
    assertThat(problems(StrictYaml.parse("quest.yml", topLevel, Quest.class)))
        .singleElement()
        .satisfies(problem -> assertThat(problem.message()).contains("Duplicate", "name"));

    var nested =
        """
        name: x
        rewards:
          - item: COD
            amount: 1
            amount: 2
        """;
    assertThat(problems(StrictYaml.parse("quest.yml", nested, Quest.class)))
        .singleElement()
        .satisfies(problem -> assertThat(problem.message()).contains("Duplicate", "amount"));
  }

  @Test
  void rejectsMissingProperties() {
    var result = StrictYaml.parse("quest.yml", "name: x\n", Quest.class);

    assertThat(problems(result))
        .singleElement()
        .satisfies(problem -> assertThat(problem.message()).contains("rewards"));
  }

  @Test
  void reportsInvariantViolationsWithTheirPath() {
    var yaml =
        """
        name: x
        rewards:
          - item: COD
            amount: 0
        """;

    assertThat(problems(StrictYaml.parse("quest.yml", yaml, Quest.class)))
        .singleElement()
        .satisfies(problem -> {
          assertThat(problem.path()).isEqualTo("rewards[0]");
          assertThat(problem.message()).isEqualTo("amount must be positive");
        });
  }

  private static List<Problem> problems(Result<Quest, List<Problem>> result) {
    return result.fold(value -> List.of(), errors -> errors);
  }

  @Test
  void integerFieldsRejectFractionalValuesInBothFormats() {
    var yaml = "name: x\nrewards: [{item: COD, amount: 2.5}]";
    var json = "{\"name\":\"x\",\"rewards\":[{\"item\":\"COD\",\"amount\":2.5}]}";
    for (var result :
        List.of(
            StrictYaml.parse("quest.yml", yaml, Quest.class),
            StrictYaml.parseJson("quest.json", json, Quest.class))) {
      assertThat(problems(result))
          .singleElement()
          .satisfies(problem -> assertThat(problem.path()).isEqualTo("rewards[0].amount"));
    }
  }

  /** A document whose {@code sections} values are typed by their keys. */
  record Keyed(String name, Map<String, Object> sections) {}

  record Section<S>(int weight, S settings) {}

  private static Map<String, Object> sections(String yaml) {
    return StrictYaml.parse("keyed.yml", yaml, Keyed.class)
        .fold(
            Keyed::sections,
            errors -> {
              throw new AssertionError(errors.toString());
            });
  }

  @Test
  void convertsAPlainSubtreeIntoAGenericRecord() {
    var tree =
        sections(
            "name: x\nsections:\n  reward: { weight: 2, settings: { item: COD, amount: 3 } }\n");

    assertThat(
            StrictYaml.<Section<Reward>>convert(
                new StrictYaml.Part("keyed.yml", "sections.reward", tree.get("reward")),
                Section.class,
                Reward.class))
        .isEqualTo(Result.ok(new Section<>(2, new Reward("COD", 3))));
  }

  @Test
  void conversionKeepsTheParserStrictnessAndPrefixesPaths() {
    var tree =
        sections(
            """
            name: x
            sections:
              extra: { weight: 1, settings: { item: COD, amount: 1, bonus: 2 } }
              fraction: { weight: 1.5, settings: { item: COD, amount: 1 } }
              invalid: { weight: 1, settings: { item: COD, amount: 0 } }
              missing: { weight: 1 }
            """);

    assertThat(sectionProblem(tree, "extra").path()).isEqualTo("sections.extra.settings.bonus");
    assertThat(sectionProblem(tree, "fraction").path()).isEqualTo("sections.fraction.weight");
    assertThat(sectionProblem(tree, "invalid").message()).isEqualTo("amount must be positive");
    assertThat(sectionProblem(tree, "missing").message()).contains("settings");
    assertThat(sectionProblem(tree, "absent").message()).isEqualTo("missing value");
  }

  private static Problem sectionProblem(Map<String, Object> tree, String key) {
    var result =
        StrictYaml.<Section<Reward>>convert(
            new StrictYaml.Part("keyed.yml", "sections." + key, tree.get(key)),
            Section.class,
            Reward.class);
    return result.fold(value -> List.<Problem>of(), errors -> errors).getFirst();
  }

  sealed interface Prize permits Coins, Item {}

  record Coins(long amount) implements Prize {}

  record Item(String material, int amount) implements Prize {
    Item {
      if (amount <= 0) {
        throw new IllegalArgumentException("amount must be positive");
      }
    }
  }

  record Chest(List<Prize> prizes) {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "type")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Coins.class, name = "coins"),
    @JsonSubTypes.Type(value = Item.class, name = "item")
  })
  interface PrizeMixIn {}

  @Test
  void mixInsDescribeSealedHierarchiesStrictly() {
    Map<Class<?>, Class<?>> mixIns = Map.of(Prize.class, PrizeMixIn.class);
    var yaml =
        """
        prizes:
          - {type: coins, amount: 5}
          - {type: item, material: COD, amount: 2}
        """;

    assertThat(StrictYaml.parse("chest.yml", yaml, Chest.class, mixIns))
        .isEqualTo(Result.ok(new Chest(List.of(new Coins(5), new Item("COD", 2)))));
    assertThat(
            StrictYaml.parse("chest.yml", "prizes: [{type: gem, amount: 1}]", Chest.class, mixIns)
                .isOk())
        .isFalse();
    assertThat(StrictYaml.parse("chest.yml", "prizes: [{amount: 1}]", Chest.class, mixIns).isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "chest.yml",
                    "prizes: [{type: coins, amount: 1, extra: 2}]",
                    Chest.class,
                    mixIns)
                .isOk())
        .isFalse();
    assertThat(
            StrictYaml.parse(
                    "chest.yml",
                    "prizes: [{type: item, material: COD, amount: 0}]",
                    Chest.class,
                    mixIns)
                .isOk())
        .isFalse();
  }
}
