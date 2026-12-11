package com.shepherdjerred.thestorm.core.commands;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.result.Result;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class CommandCatalogTest {

  static final String CATEGORIES =
      """
      categories:
        - id: travel
          title: "Travel"
          summary: "Get around"
          page: travel
        - id: start
          title: "Start"
          summary: "Begin here"
          page: help-and-tickets
        - id: staff
          title: "Staff"
          summary: "Staff tools"
      """;

  static final String TRAVEL =
      """
      commands:
        - name: spawn
          aliases: [hub, lobby]
          category: travel
          page: travel
          audience: player
          summary: "Go to the server spawn."
          usage:
            - { syntax: "/spawn", does: "Teleport to spawn." }
        - name: ticket
          aliases: [report]
          category: start
          page: help-and-tickets
          audience: player
          summary: "Report a problem to staff."
          usage:
            - { syntax: "/ticket <what happened>", does: "File a ticket." }
            - { syntax: "/ticket view <id>", does: "View a ticket." }
          guide:
            - "Describe what happened and where."
        - name: kick
          category: staff
          audience: staff
          summary: "Kick a player."
          usage:
            - { syntax: "/kick <player> [reason]", does: "Kick a player." }
      """;

  static CommandCatalog catalog(Map<String, String> modules) {
    return switch (CommandCatalog.parse(CATEGORIES, modules)) {
      case Result.Ok<CommandCatalog, List<Problem>>(var catalog) -> catalog;
      case Result.Err<CommandCatalog, List<Problem>>(var problems) ->
          throw new AssertionError(problems.toString());
    };
  }

  static List<Problem> problems(String categories, Map<String, String> modules) {
    return switch (CommandCatalog.parse(categories, modules)) {
      case Result.Ok<CommandCatalog, List<Problem>>(var catalog) ->
          throw new AssertionError("parsed " + catalog.entries());
      case Result.Err<CommandCatalog, List<Problem>>(var problems) -> problems;
    };
  }

  @Test
  void parsesEntriesAndFindsThemByAnyLabel() {
    var catalog = catalog(Map.of("commands/travel.yml", TRAVEL));

    assertThat(catalog.categories())
        .extracting(CommandCategory::id)
        .containsExactly("travel", "start", "staff");
    assertThat(catalog.find("/HUB")).map(CommandEntry::name).hasValue("spawn");
    assertThat(catalog.find("report")).map(CommandEntry::name).hasValue("ticket");
    assertThat(catalog.find("kick").orElseThrow().page()).isEmpty();
    assertThat(catalog.find("kick").orElseThrow().aliases()).isEmpty();
    assertThat(catalog.find("spawn").orElseThrow().guide()).isEmpty();
    assertThat(catalog.owner("lobby")).hasValue("commands/travel.yml");
    assertThat(catalog.inCategory("start"))
        .extracting(CommandEntry::name)
        .containsExactly("ticket");
    assertThat(catalog.find("nothing")).isEmpty();
  }

  @Test
  void aLabelBelongsToOneEntryAcrossModules() {
    var other =
        """
        commands:
          - name: lobby
            category: travel
            page: travel
            audience: player
            summary: "Another lobby."
            usage:
              - { syntax: "/lobby", does: "Go." }
        """;

    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", TRAVEL, "commands/b.yml", other)))
        .extracting(Problem::message)
        .containsExactly("label /lobby is also in commands/a.yml");
  }

  @Test
  void unknownKeysAndMissingKeysFail() {
    var unknown = TRAVEL.replace("audience: staff", "audience: staff\n    permission: op");
    var missing = TRAVEL.replace("    summary: \"Kick a player.\"\n", "");

    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", unknown)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("permission");
    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", missing)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("summary");
  }

  @Test
  void pagesMatchTheAudience() {
    var staffWithPage = TRAVEL.replace("category: staff\n", "category: staff\n    page: travel\n");
    var playerWithoutPage = TRAVEL.replace("    page: travel\n", "");

    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", staffWithPage)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("staff commands have no page");
    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", playerWithoutPage)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("player commands need a page");
  }

  @Test
  void categoriesAndUsageAreChecked() {
    var playerInStaff = TRAVEL.replace("category: travel", "category: staff");
    var unknownCategory = TRAVEL.replace("category: travel", "category: nowhere");
    var foreignUsage = TRAVEL.replace("syntax: \"/spawn\"", "syntax: \"/home\"");
    var longGuide =
        TRAVEL.replace(
            "      - \"Describe what happened and where.\"",
            "      - \"a\"\n      - \"b\"\n      - \"c\"\n      - \"d\"\n      - \"e\"");

    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", playerInStaff)))
        .extracting(Problem::message)
        .containsExactly("staff commands, and only they, use the staff category");
    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", unknownCategory)))
        .extracting(Problem::message)
        .containsExactly("unknown category nowhere");
    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", foreignUsage)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("must start with /spawn");
    assertThat(problems(CATEGORIES, Map.of("commands/a.yml", longGuide)))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("at most 4 lines");
  }

  @Test
  void theStaffCategoryHasNoPageAndMustExist() {
    var withoutStaff = CATEGORIES.substring(0, CATEGORIES.indexOf("  - id: staff"));
    var staffPage = CATEGORIES + "    page: staff\n";

    assertThat(problems(withoutStaff, Map.of()))
        .extracting(Problem::message)
        .containsExactly("the staff category is missing");
    assertThat(problems(staffPage, Map.of()))
        .extracting(Problem::message)
        .singleElement()
        .asString()
        .contains("staff links none");
  }

  @Test
  void usageSuggestsTheFixedWords() {
    assertThat(new CommandUsage("/camp invite <player>", "Invite.").suggestion())
        .isEqualTo("/camp invite ");
    assertThat(new CommandUsage("/pvp [on|off]", "Toggle.").suggestion()).isEqualTo("/pvp ");
    assertThat(new CommandUsage("/lock share on|off", "Share.").suggestion())
        .isEqualTo("/lock share ");
    assertThat(new CommandUsage("/spawn", "Go.").suggestion()).isEqualTo("/spawn");
  }
}
