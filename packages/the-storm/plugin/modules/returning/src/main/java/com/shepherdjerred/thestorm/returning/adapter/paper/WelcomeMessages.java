package com.shepherdjerred.thestorm.returning.adapter.paper;

import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.returning.domain.ReturningConfig;
import com.shepherdjerred.thestorm.returning.domain.ReturningCopy;
import com.shepherdjerred.thestorm.returning.domain.WelcomeBack;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;

/**
 * Renders a {@link WelcomeBack} as chat lines with clickable commands and links, and as the plain
 * text of the matching letter. Names and towns are inserted as text, never parsed as MiniMessage.
 */
final class WelcomeMessages {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();

  private final ReturningConfig config;

  WelcomeMessages(ReturningConfig config) {
    this.config = config;
  }

  /** Each part of the welcome, greeting first, in the order chat and the letter show them. */
  List<Component> sections(WelcomeBack plan) {
    var sections = new ArrayList<Component>();
    sections.add(greeting(plan.greeting()));
    if (plan.ogTitle()) {
      sections.add(
          MiniCopy.render(
              ReturningCopy.richWelcomeOgTitle(),
              MiniCopy.component(
                  "command",
                  suggest("/title og <text>", "/title og ", ReturningCopy.welcomeHoverOg()))));
    }
    sections.add(town(plan.town()));
    sections.add(
        MiniCopy.render(
            ReturningCopy.richWelcomeDiscord(),
            MiniCopy.component("invite", url(config.discordInviteUrl())),
            MiniCopy.component(
                "command",
                suggest(
                    "/discord link <code>",
                    "/discord link ",
                    ReturningCopy.welcomeHoverSuggest("/discord link")))));
    var register = MiniCopy.component("register", url(config.forumRegisterUrl()));
    sections.add(
        plan.forumName()
            .map(forum ->
                MiniCopy.render(
                    ReturningCopy.richWelcomeForumNamed(), MiniCopy.text("forum", forum), register))
            .orElseGet(() -> MiniCopy.render(ReturningCopy.richWelcomeForumGeneric(), register)));
    return List.copyOf(sections);
  }

  /** The chat lines: the labelled greeting, then each further section on its own line. */
  List<Component> chat(List<Component> sections) {
    var lines = new ArrayList<Component>();
    lines.add(HouseStyle.success(ReturningCopy.welcomeLabel(), sections.getFirst()));
    for (var section : sections.subList(1, sections.size())) {
      lines.add(
          Component.text(" » ", NamedTextColor.DARK_GRAY)
              .append(section.colorIfAbsent(NamedTextColor.GRAY)));
    }
    lines.add(
        Component.text(" » ", NamedTextColor.DARK_GRAY)
            .append(
                MiniCopy.render(
                        ReturningCopy.richWelcomeMail(),
                        MiniCopy.component(
                            "command", run("/mail", ReturningCopy.welcomeHoverRun("/mail"))))
                    .colorIfAbsent(NamedTextColor.GRAY)));
    return List.copyOf(lines);
  }

  /** The letter: the same sections as plain text, trimmed from the end to {@code maxLength}. */
  static String letter(List<Component> sections, int maxLength) {
    return WelcomeBack.letter(sections.stream().map(PLAIN::serialize).toList(), maxLength);
  }

  private static Component greeting(WelcomeBack.Greeting greeting) {
    if (greeting.firstYear().isEmpty()) {
      return MiniCopy.render(
          ReturningCopy.richWelcomeGreetingGranted(),
          MiniCopy.text("current", greeting.currentName()));
    }
    var year = MiniCopy.text("year", greeting.firstYear().getAsInt());
    var archived = MiniCopy.text("archived", greeting.archivedName());
    if (greeting.renamed()) {
      return MiniCopy.render(
          ReturningCopy.richWelcomeGreetingRenamed(),
          archived,
          MiniCopy.text("current", greeting.currentName()),
          year);
    }
    return MiniCopy.render(ReturningCopy.richWelcomeGreeting(), archived, year);
  }

  private static Component town(WelcomeBack.Town town) {
    return switch (town) {
      case WelcomeBack.Town.Owned(var name) ->
          MiniCopy.render(
              ReturningCopy.richWelcomeTownOwned(),
              MiniCopy.text("town", name),
              MiniCopy.component("command", run("/town", ReturningCopy.welcomeHoverRun("/town"))));
      case WelcomeBack.Town.Reclaimable(var names) ->
          MiniCopy.render(
              names.size() == 1
                  ? ReturningCopy.richWelcomeTownReclaimableOne()
                  : ReturningCopy.richWelcomeTownReclaimableMany(),
              MiniCopy.text("towns", String.join(", ", names)),
              MiniCopy.component(
                  "command",
                  suggest("/ticket", "/ticket ", ReturningCopy.welcomeHoverSuggest("/ticket"))));
      case WelcomeBack.Town.Homes() ->
          MiniCopy.render(
              ReturningCopy.richWelcomeHomes(),
              MiniCopy.component(
                  "command", run("/homes", ReturningCopy.welcomeHoverRun("/homes"))));
    };
  }

  private static Component run(String command, String hover) {
    return clickable(command, ClickEvent.runCommand(command), hover);
  }

  private static Component suggest(String shown, String typed, String hover) {
    return clickable(shown, ClickEvent.suggestCommand(typed), hover);
  }

  private static Component url(String url) {
    return clickable(url, ClickEvent.openUrl(url), ReturningCopy.welcomeHoverOpen(url))
        .decorate(TextDecoration.UNDERLINED);
  }

  private static Component clickable(String shown, ClickEvent<?> click, String hover) {
    return Component.text(shown, HouseStyle.BRAND)
        .clickEvent(click)
        .hoverEvent(HoverEvent.showText(Component.text(hover)));
  }
}
