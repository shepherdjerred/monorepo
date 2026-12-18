package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CommandHelp;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides.Link;
import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides.Topic;
import com.shepherdjerred.thestorm.essentials.domain.EssentialsCopy;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.inventory.Book;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.command.CommandSender;

/** Renders the virtual documentation book and the chat navigation for the same topics. */
final class DocsMenu {

  static final String LABEL = EssentialsCopy.docsLabel();
  static final String AUTHOR = EssentialsCopy.docsAuthor();

  private static final String TITLE = EssentialsCopy.docsTitle();
  private static final String DOCS_SITE = "https://docs.ts-mc.net";

  private DocsMenu() {}

  static Book book(FieldGuides guides) {
    var pages = new ArrayList<Component>();
    pages.add(indexPage(guides.topics()));
    guides.topics().forEach(topic -> pages.add(topicPage(topic)));
    return Book.book(Component.text(TITLE), Component.text(AUTHOR), pages);
  }

  static void chatHint(CommandSender sender) {
    sender.sendMessage(
        HouseStyle.info(
            LABEL,
            Component.text(EssentialsCopy.docsBrowsePrefix())
                .append(
                    chatAction("/docs list", ClickEvent.runCommand("/docs list"), "/docs list"))));
  }

  static void chatIndex(CommandSender sender, FieldGuides guides) {
    Say.info(sender, LABEL, TITLE);
    for (var topic : guides.topics()) {
      var command = topicCommand(topic);
      sender.sendMessage(
          Component.text("  ")
              .append(chatAction(topic.title(), ClickEvent.runCommand(command), command))
              .append(Component.text("  " + command, NamedTextColor.GRAY)));
    }
    sender.sendMessage(chatLink(EssentialsCopy.docsWebsiteLabel(), DOCS_SITE + "/"));
  }

  static void chatTopic(CommandSender sender, Topic topic) {
    Say.info(sender, LABEL, topic.title());
    for (var link : topic.links()) {
      sender.sendMessage(chatLink(link.label(), DOCS_SITE + link.path()));
    }
    var command = bookCommand(topic);
    sender.sendMessage(
        Component.text("  ")
            .append(
                chatAction(
                    EssentialsCopy.docsButtonGetGuidebook(),
                    ClickEvent.runCommand(command),
                    command))
            .append(Component.text("  " + command, NamedTextColor.GRAY))
            .append(Component.space())
            .append(
                chatAction(
                    EssentialsCopy.docsButtonAllTopics(),
                    ClickEvent.runCommand("/docs list"),
                    "/docs list")));
  }

  private static Component indexPage(List<Topic> topics) {
    var page =
        Component.text(EssentialsCopy.docsBookTitle(), NamedTextColor.BLACK, TextDecoration.BOLD)
            .append(Component.newline())
            .append(Component.newline());
    for (var index = 0; index < topics.size(); index++) {
      page =
          page.append(bookAction(topics.get(index).title(), ClickEvent.changePage(index + 2)))
              .append(Component.newline());
    }
    return page.append(Component.newline())
        .append(
            bookAction(EssentialsCopy.docsBookWebsiteLabel(), ClickEvent.openUrl(DOCS_SITE + "/")));
  }

  private static Component topicPage(Topic topic) {
    var page =
        Component.text(topic.title(), NamedTextColor.BLACK, TextDecoration.BOLD)
            .append(Component.newline())
            .append(Component.newline());
    for (Link link : topic.links()) {
      var url = DOCS_SITE + link.path();
      page =
          page.append(bookAction(link.label(), ClickEvent.openUrl(url)))
              .append(Component.space())
              .append(bookAction(EssentialsCopy.docsButtonCopy(), ClickEvent.copyToClipboard(url)))
              .append(Component.newline());
    }
    return page.append(Component.newline())
        .append(
            bookAction(
                EssentialsCopy.docsBookGetGuidebook(), ClickEvent.runCommand(bookCommand(topic))))
        .append(Component.newline())
        .append(bookAction(EssentialsCopy.docsBookAllTopics(), ClickEvent.changePage(1)));
  }

  private static Component chatLink(String label, String url) {
    return CommandHelp.link("  " + label + " — ", url)
        .append(Component.space())
        .append(
            chatAction(
                EssentialsCopy.docsButtonCopy(),
                ClickEvent.copyToClipboard(url),
                EssentialsCopy.docsHoverCopy(url)));
  }

  private static Component chatAction(String text, ClickEvent<?> click, String hover) {
    return Component.text(text, HouseStyle.BRAND, TextDecoration.UNDERLINED)
        .clickEvent(click)
        .hoverEvent(HoverEvent.showText(Component.text(hover)));
  }

  private static Component bookAction(String text, ClickEvent<?> click) {
    return Component.text(text, NamedTextColor.DARK_BLUE, TextDecoration.UNDERLINED)
        .decoration(TextDecoration.BOLD, false)
        .clickEvent(click);
  }

  private static String topicCommand(Topic topic) {
    return "/docs " + topic.id();
  }

  private static String bookCommand(Topic topic) {
    return topicCommand(topic) + " book";
  }
}
