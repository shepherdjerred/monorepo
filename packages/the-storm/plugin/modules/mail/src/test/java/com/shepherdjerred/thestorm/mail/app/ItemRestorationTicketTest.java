package com.shepherdjerred.thestorm.mail.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import org.junit.jupiter.api.Test;

final class ItemRestorationTicketTest {
  @Test
  void requiresAnExplicitKeyAndNonblankBoundedReason() {
    for (var key : new String[] {"", "WithUppercase", "-starts-wrong", "a".repeat(65)}) {
      assertThatIllegalArgumentException()
          .isThrownBy(() -> new ItemRestorations.Ticket(key, "Damaged sword"));
    }
    for (var reason : new String[] {"", "   ", "x".repeat(501)}) {
      assertThatIllegalArgumentException()
          .isThrownBy(() -> new ItemRestorations.Ticket("case-42", reason));
    }
    assertThat(new ItemRestorations.Ticket("case-42", "  Damaged sword   ").reason())
        .isEqualTo("Damaged sword");
    assertThat(ItemRestorations.Ticket.valid("a".repeat(64), "x".repeat(500))).isTrue();
  }
}
