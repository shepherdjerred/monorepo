package com.shepherdjerred.thestorm.towns.domain.town;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.Optional;
import java.util.UUID;

/** A reviewed decision, including the value that the player saw before making it. */
public sealed interface LandEdit {
  UUID town();

  enum Action {
    CREATE,
    INVITE,
    JOIN,
    LEAVE,
    REMOVE,
    TRANSFER,
    ACCEPT,
    DISSOLVE
  }

  record Proposal(UUID town, UUID actor, Action action, String argument) {}

  record Diplomacy(Proposal proposal, Optional<Nation> before, Optional<Nation> after)
      implements LandEdit {
    @Override
    public UUID town() {
      return proposal.town();
    }

    public UUID actor() {
      return proposal.actor();
    }

    public Action action() {
      return proposal.action();
    }

    public String argument() {
      return proposal.argument();
    }

    public Nation affected() {
      return after.orElseGet(before::orElseThrow);
    }
  }

  record Settings(UUID town, TownCharter before, TownCharter after) implements LandEdit {}

  record Zone(UUID town, ChunkPos chunk, LandZone before, LandZone after) implements LandEdit {}
}
