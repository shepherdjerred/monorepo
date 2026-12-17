package com.shepherdjerred.thestorm.messages.config;

import static java.util.stream.Collectors.toUnmodifiableSet;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.messages.adapter.paper.MiniText;
import com.shepherdjerred.thestorm.messages.domain.DeathCatalog;
import java.io.IOException;
import java.lang.reflect.Field;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.entity.EntityType;
import org.junit.jupiter.api.Test;

final class MessagesConfigTest {

  /** The file the server ships, relative to this module's project directory. */
  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/messages.yml");

  @Test
  void shippedLinkCommandsAreThisModulesCatalogEntries() {
    var catalog =
        com.shepherdjerred.thestorm.core.commands.CatalogCommands.load(getClass().getClassLoader())
            .catalog();

    var commands =
        shipped().serverLinks().stream().flatMap(link -> link.commands().stream()).toList();

    assertThat(commands).containsExactly("website", "wiki");
    assertThat(commands)
        .allSatisfy(command -> {
          assertThat(catalog.find(command).orElseThrow().name()).isEqualTo(command);
          assertThat(catalog.owner(command)).hasValue("commands/messages.yml");
        });
  }

  @Test
  void theShippedFileParses() {
    var config = shipped();

    assertThat(config.deaths().spam().maxDeaths()).isEqualTo(3);
    assertThat(config.deaths().spam().window()).isEqualTo(Duration.ofMinutes(5));
    assertThat(config.announcements().tips().interval()).isEqualTo(Duration.ofMinutes(10));
    assertThat(config.announcements().ads().interval()).isEqualTo(Duration.ofMinutes(20));
    assertThat(config.announcements().tips().messages()).hasSizeGreaterThanOrEqualTo(15);
    assertThat(config.motd()).isNotEmpty();
    assertThat(config.firstJoinMessage()).contains("<player>");
    assertThat(config.joinMotd()).isNotEmpty();
    assertThat(config.serverLinks())
        .extracting(MessagesConfig.ServerLink::label, MessagesConfig.ServerLink::url)
        .containsExactly(
            tuple("Website", "https://ts-mc.net/"),
            tuple("Docs", "https://docs.ts-mc.net/"),
            tuple("LiveMap", "https://livemap.ts-mc.net/"),
            tuple("Stats", "https://stats.ts-mc.net/"),
            tuple("Discord", "https://discord.gg/JWwcwpfHhq"));
    assertThat(config.versionLinks())
        .extracting(MessagesConfig.ServerLink::url)
        .containsExactly(
            "https://ts-mc.net/", "https://docs.ts-mc.net/", "https://livemap.ts-mc.net/");
    var blocklist = config.commands().blocklist(Set.of("pl", "plugins", "version"));
    assertThat(blocklist.redirectMessage("/bukkit:plugins")).contains("/plugins");
    assertThat(blocklist.redirectMessage("/pl")).isEmpty();
    assertThat(blocklist.blocksMessage("/bukkit:?")).isTrue();
    assertThat(blocklist.blocksMessage("/bukkit:help")).isTrue();
    assertThat(blocklist.blocksMessage("/?")).isFalse();
    assertThat(blocklist.blocksMessage("/help")).isFalse();
  }

  @Test
  void theShippedCatalogKeepsTheServersVoice() {
    var lines =
        shippedCatalog().pools().values().stream()
            .flatMap(tones -> tones.pools().stream())
            .flatMap(pool -> pool.templates().stream())
            .map(template -> template.source())
            .toList();
    assertThat(lines)
        .anyMatch(line -> line.contains("Nope, Chuck Testa"))
        .anyMatch(line -> line.contains("I told you not to dig straight"))
        .anyMatch(line -> line.contains("tree tops are immune to gravity"));
    assertThat(
            lines.stream()
                .map(line -> line.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{N}]", ""))
                .distinct()
                .count())
        .isGreaterThanOrEqualTo(1200L);
  }

  @Test
  void theShippedMobGroupsNameRealEntityTypes() {
    var vanilla =
        Arrays.stream(EntityType.class.getFields())
            .filter(Field::isEnumConstant)
            .map(field -> field.getName().toLowerCase(Locale.ROOT))
            .collect(toUnmodifiableSet());
    var named = shippedCatalog().mobTypes();

    assertThat(named).isNotEmpty();
    assertThat(vanilla).containsAll(named);
  }

  @Test
  void theShippedTextIsStrictMiniMessage() {
    var config = shipped();
    var texts = new ArrayList<String>();
    config.motd().forEach(motd -> texts.addAll(List.of(motd.top(), motd.bottom())));
    texts.addAll(config.joinMotd());
    config.serverLinks().forEach(link -> texts.add(link.label()));
    texts.addAll(config.announcements().tips().messages());
    texts.addAll(config.announcements().ads().messages());
    texts.addAll(List.of(config.tab().header(), config.tab().footer()));
    texts.add(config.commands().blockedMessage());

    assertThat(texts).allSatisfy(text -> assertThat(MiniText.parse(text, "test")).isNotNull());
    assertThat(
            MiniText.parse(
                config.firstJoinMessage(),
                "firstJoinMessage",
                net.kyori.adventure.text.minimessage.tag.resolver.Placeholder.unparsed(
                    "player", "Player")))
        .isNotNull();
  }

  @Test
  void theShippedJoinMotdIncludesClickableSiteAndDiscordLinks() {
    var urls =
        shipped().joinMotd().stream()
            .map(line -> MiniText.parse(line, "joinMotd"))
            .flatMap(MessagesConfigTest::flatten)
            .map(Component::clickEvent)
            .filter(event -> event != null && event.action().equals(ClickEvent.Action.OPEN_URL))
            .map(event -> ((ClickEvent.Payload.Text) event.payload()).value())
            .toList();

    assertThat(urls).containsExactly("https://ts-mc.net/", "https://discord.gg/JWwcwpfHhq");
  }

  @Test
  void theShippedTipsOnlyMentionCommandsThatExist() {
    var config = shipped();
    var tips = config.announcements().tips().messages();

    assertThat(config.announcements().ads().messages()).isEmpty();
    assertThat(tips)
        .doesNotHaveDuplicates()
        .noneMatch(tip -> tip.contains("toggle-ads"))
        .noneMatch(tip -> tip.contains("Metropolis"))
        .noneMatch(tip -> tip.contains("Towns are the only way"));
  }

  @Test
  void theShippedTipsAndJoinMotdPointAtEveryHelpPath() {
    var config = shipped();
    var tips = config.announcements().tips().messages();

    assertThat(tips).anyMatch(tip -> tip.contains("/ticket</#4DCCC4> and what happened"));
    assertThat(tips).anyMatch(tip -> tip.contains("/feedback</#4DCCC4>"));
    assertThat(tips).anyMatch(tip -> tip.contains("#feedback channel on Discord"));
    assertThat(tips).anyMatch(tip -> tip.contains("Ask in chat"));
    assertThat(tips).anyMatch(tip -> tip.contains("a quarter (25%) of awake players"));
    assertThat(tips).noneMatch(tip -> tip.contains("half of awake players"));
    assertThat(tips)
        .anyMatch(tip ->
            tip.contains("Travel Compass works on Java and Bedrock")
                && tip.contains("/travelcompass"));
    assertThat(tips).noneMatch(tip -> tip.toLowerCase(java.util.Locale.ROOT).contains("broken"));
    assertThat(String.join("\n", config.joinMotd()))
        .contains("suggest_command:'/ticket '")
        .contains("suggest_command:'/feedback '");
  }

  @Test
  void rejectsMarkupAndAnUnknownPlaceholderInCatalogYaml() {
    var good =
        """
        pools:
          cause.fall:
            plain: ["{player} fell"]
            playful: ["Gravity caught {player}"]
            throwback: ["Goodbye, {player}"]
        """;
    for (var badLine : List.of("<aqua>{player} fell", "{victim} fell")) {
      var yaml = good.replace("{player} fell", badLine);
      var parsed = StrictYaml.parse("deaths/environment.yml", yaml, DeathCatalogConfig.class);
      var config =
          switch (parsed) {
            case Result.Ok<DeathCatalogConfig, List<Problem>>(var value) -> value;
            case Result.Err<DeathCatalogConfig, List<Problem>>(var problems) ->
                throw new AssertionError(problems);
          };
      assertThatThrownBy(() -> DeathCatalogConfig.combine(List.of(config)))
          .isInstanceOf(IllegalArgumentException.class)
          .hasMessageContaining(badLine.contains("aqua") ? "plain text" : "unknown placeholder");
    }
  }

  @Test
  void rejectsNoTips() throws IOException {
    var yaml =
        shippedYaml()
            .replaceFirst(
                "(?s)(  tips:\n    interval: PT10M\n)    messages:\n.*?\n  ads:",
                "$1    messages: []\n  ads:");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("at least one tip"));
  }

  @Test
  void rejectsABadInterval() throws IOException {
    assertThat(problems(shippedYaml().replace("interval: PT20M", "interval: 20 minutes")))
        .isNotEmpty();
    assertThat(problems(shippedYaml().replace("interval: PT20M", "interval: PT0S")))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("at least one second"));
  }

  @Test
  void rejectsABadSpamLimit() throws IOException {
    assertThat(problems(shippedYaml().replace("maxDeaths: 3", "maxDeaths: 0")))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("maxDeaths"));
  }

  @Test
  void rejectsASlashedBlockedCommand() throws IOException {
    assertThat(problems(shippedYaml().replace("blocked: []", "blocked: [/pl]")))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("bare lowercase label"));
  }

  @Test
  void rejectsFirstJoinMessageWithoutPlayerPlaceholder() throws IOException {
    var yaml =
        shippedYaml()
            .replace(
                "firstJoinMessage: \"<#4DCCC4><player></#4DCCC4> joined for the first time!\"",
                "firstJoinMessage: \"Someone joined for the first time!\"");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("<player>"));
  }

  @Test
  void rejectsAVersionLinkThatNamesNoServerLink() throws IOException {
    var yaml =
        shippedYaml()
            .replace("versionLinks: [Website, Docs, LiveMap]", "versionLinks: [Website, Forum]");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("names no serverLinks label: Forum"));
  }

  @Test
  void rejectsNoVersionLinks() throws IOException {
    var yaml = shippedYaml().replace("versionLinks: [Website, Docs, LiveMap]", "versionLinks: []");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("commands.versionLinks"));
  }

  @Test
  void rejectsEmptyJoinMotd() throws IOException {
    var yaml =
        shippedYaml()
            .replaceFirst("(?s)joinMotd:\n.*?\n\n# Pause-menu", "joinMotd: []\n\n# Pause-menu");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("joinMotd must list at least one line"));
  }

  @Test
  void rejectsNonHttpServerLinkUrl() throws IOException {
    var yaml = shippedYaml().replace("https://ts-mc.net/", "ftp://ts-mc.net/");

    assertThat(problems(yaml))
        .singleElement()
        .satisfies(p -> assertThat(p.message()).contains("http(s) URL"));
  }

  @Test
  void rejectsUnknownKeys() throws IOException {
    assertThat(problems(shippedYaml() + "extra: true\n")).isNotEmpty();
  }

  private static Stream<Component> flatten(Component root) {
    return Stream.concat(
        Stream.of(root), root.children().stream().flatMap(MessagesConfigTest::flatten));
  }

  private static DeathCatalog shippedCatalog() {
    return DeathCatalogConfig.combine(
        DeathCatalogConfig.FILES.stream()
            .map(file -> ConfigFiles.load(SHIPPED.resolveSibling(file), DeathCatalogConfig.class))
            .toList());
  }

  private static MessagesConfig shipped() {
    return ConfigFiles.load(SHIPPED, MessagesConfig.class);
  }

  private static String shippedYaml() throws IOException {
    return Files.readString(SHIPPED);
  }

  private static List<Problem> problems(String yaml) {
    return switch (StrictYaml.parse("messages.yml", yaml, MessagesConfig.class)) {
      case Result.Ok<MessagesConfig, List<Problem>>(var _) -> List.of();
      case Result.Err<MessagesConfig, List<Problem>>(var problems) -> problems;
    };
  }
}
