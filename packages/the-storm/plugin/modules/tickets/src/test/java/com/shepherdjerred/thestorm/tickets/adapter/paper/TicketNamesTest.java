package com.shepherdjerred.thestorm.tickets.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.tickets.app.TicketService;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketComment;
import com.shepherdjerred.thestorm.tickets.domain.TicketPriority;
import com.shepherdjerred.thestorm.tickets.domain.TicketStatus;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.junit.jupiter.api.Test;

/** Ticket lines name the agent's reporter as the server and never print an id. */
final class TicketNamesTest {

  private static final UUID STAFF = UUID.fromString("22222222-2222-2222-2222-222222222222");
  private static final Instant AT = Instant.parse("2026-12-01T12:00:00Z");

  @Test
  void theAgentReporterReadsAsTheStormAndEveryoneElseByResolvedName() {
    var names = TicketNames.of(Map.of(STAFF, "Unknown player"));
    var ticket =
        new Ticket(
            7,
            TicketService.SYSTEM_REPORTER,
            TicketCategory.GRIEF,
            TicketStatus.CLAIMED,
            TicketPriority.NORMAL,
            "lava cast at spawn",
            Optional.empty(),
            AT,
            AT,
            Optional.of(STAFF),
            Optional.empty(),
            "test");
    var comments =
        List.of(
            new TicketComment(
                1, TicketService.SYSTEM_REPORTER, true, "triage", AT, Optional.empty()));

    var shown =
        PlainTextComponentSerializer.plainText()
            .serialize(TicketViews.detail(ticket, comments, names, true));
    var queue =
        PlainTextComponentSerializer.plainText().serialize(TicketViews.queueLine(ticket, names));

    assertThat(shown).contains("From The Storm").contains("Claimed by Unknown player");
    assertThat(queue).contains("The Storm");
    for (var line : List.of(shown, queue)) {
      assertThat(line)
          .doesNotContain(TicketService.SYSTEM_REPORTER.toString())
          .doesNotContain(TicketService.SYSTEM_REPORTER.toString().substring(0, 8))
          .doesNotContain(STAFF.toString().substring(0, 8));
    }
  }

  @Test
  void anUnnamedPlayerIsABrokenContract() {
    var names = TicketNames.of(Map.of());

    assertThatThrownBy(() -> names.apply(STAFF)).isInstanceOf(IllegalStateException.class);
  }
}
