package com.shepherdjerred.thestorm.tickets.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

final class FeedbackTest {

  private static List<String> text(List<Component> components) {
    return components.stream().map(PlainTextComponentSerializer.plainText()::serialize).toList();
  }

  @Test
  void feedbackThanksTheReporterAndPointsAtDiscord() {
    var replies = text(Feedback.filed(7, TicketCategory.FEEDBACK, false));

    assertThat(replies).hasSize(2);
    assertThat(replies.getFirst()).contains("Thanks! Feedback #7 sent for staff review.");
    assertThat(replies.getFirst()).contains("OpenAI may check feedback for harmful content.");
    assertThat(replies.getFirst()).contains("/ticket comment 7 <text>");
    assertThat(replies.get(1)).contains("#feedback on Discord (/discord)");
  }

  @Test
  void reportsSayWhenNoStaffAreOnline() {
    assertThat(text(Feedback.filed(3, TicketCategory.GRIEF, false)))
        .containsExactly(
            "[Tickets]: Ticket #3 opened for staff. OpenAI may check ticket text for harmful content."
                + " Anything to add? /ticket"
                + " comment 3 <text>",
            "[Tickets]: No staff are online right now; they will reply when they can.");
    assertThat(text(Feedback.filed(3, TicketCategory.OTHER, true))).hasSize(1);
  }
}
