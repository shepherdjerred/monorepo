package com.shepherdjerred.thestorm.arena.app.store;

import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Private match templates and custom kits, scoped by owner. */
public interface DuelPresets {
  enum Kind {
    MATCH,
    KIT
  }

  record Setup(String court, DuelRules rules) {
    public Setup {
      if (court.isBlank()) throw new IllegalArgumentException("Missing court");
    }
  }

  record Entry(Kind kind, String label, Setup setup) {
    public Entry {
      if (!label.matches("[A-Z0-9][A-Z0-9 -]{0,19}") || !label.equals(label.strip())) {
        throw new IllegalArgumentException("Invalid preset name");
      }
      if (kind == Kind.KIT && setup.rules().gear() != Duel.Gear.CUSTOM) {
        throw new IllegalArgumentException("Kits must include a loadout");
      }
    }
  }

  CompletableFuture<List<Entry>> list(UUID owner, Kind kind);

  /** A conflicting name requires explicit confirmation before overwriting. */
  CompletableFuture<Boolean> save(UUID owner, Entry entry, boolean overwrite);

  CompletableFuture<Void> delete(UUID owner, Kind kind, String label);
}
