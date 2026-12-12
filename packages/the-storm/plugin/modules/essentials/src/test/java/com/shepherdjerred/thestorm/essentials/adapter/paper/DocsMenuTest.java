package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.adapter.files.FieldGuides;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.junit.jupiter.api.Test;

final class DocsMenuTest {

  @Test
  void eachPublishedTopicHasWorkingBookNavigationAndActions() {
    var guides = FieldGuides.load();
    var pages = DocsMenu.book(guides).pages();
    assertThat(pages).hasSize(guides.topics().size() + 1);
    var index = pages.getFirst().children().stream().map(Component::clickEvent).toList();

    for (var i = 0; i < guides.topics().size(); i++) {
      var pageNumber = i + 2;
      var topic = guides.topics().get(i);
      var topicActions =
          pages.get(pageNumber - 1).children().stream().map(Component::clickEvent).toList();
      assertThat(index).contains(ClickEvent.changePage(pageNumber));
      assertThat(topicActions)
          .contains(
              ClickEvent.changePage(1), ClickEvent.runCommand("/docs " + topic.id() + " book"));
      for (var link : topic.links()) {
        var url = "https://docs.ts-mc.net" + link.path();
        assertThat(topicActions).contains(ClickEvent.openUrl(url), ClickEvent.copyToClipboard(url));
      }
    }
  }
}
