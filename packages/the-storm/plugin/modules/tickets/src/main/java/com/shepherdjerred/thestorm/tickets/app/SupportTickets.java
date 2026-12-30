package com.shepherdjerred.thestorm.tickets.app;

import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Requester operations backed by Support. Callers supply UUIDs from authenticated players. */
public interface SupportTickets {

  record CaseId(String value) {
    public CaseId {
      if (!value.matches("SUP-[1-9][0-9]{0,9}")) {
        throw new IllegalArgumentException("Invalid Support case ID");
      }
      if (Long.parseLong(value.substring(4)) > Integer.MAX_VALUE) {
        throw new IllegalArgumentException("Support case ID is out of range");
      }
    }
  }

  /** Persist this pair when retiring the old queue so replies survive server restarts. */
  record CaseThread(CaseId id, UUID submissionId) {}

  record PlayerIdentity(UUID id, String name) {}

  record Receipt(CaseId id, int revision) {
    public Receipt {
      if (revision < 1) throw new IllegalArgumentException("Invalid Support case revision");
    }
  }

  enum State {
    NEEDS_REPLY,
    INVESTIGATING,
    WAITING_ON_CUSTOMER,
    RESOLVED
  }

  enum MessageKind {
    INBOUND,
    REPLY
  }

  record MessageText(String author, String body) {}

  record Message(String id, MessageKind kind, MessageText text, Instant createdAt) {}

  record CaseProgress(State state, Instant createdAt, Instant updatedAt) {}

  record Case(CaseId id, String title, CaseProgress progress, List<Message> messages) {
    public Case {
      messages = List.copyOf(messages);
    }
  }

  /** Retry the same submission ID with the same payload. Empty means previously erased. */
  CompletableFuture<Optional<Receipt>> file(
      UUID submissionId, String playerName, TicketDraft draft);

  /** Returns only the authenticated player's cases, most recent case number first. */
  CompletableFuture<List<Case>> history(UUID playerId);

  /** Returns a case only if it belongs to this authenticated player. */
  CompletableFuture<Optional<Case>> view(UUID playerId, CaseId caseId);

  /** Adds a requester follow-up. Reuse the event ID and its payload for a retry. */
  CompletableFuture<Optional<Receipt>> followUp(
      UUID eventId, PlayerIdentity player, CaseThread thread, String text);
}
