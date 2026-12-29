package com.shepherdjerred.thestorm.towns.domain.lock;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

/**
 * An immutable review. A double chest has one id. Only explicitly reviewed locks are ever saved.
 */
public record LockBatch(UUID actor, List<Edit> edits, int skipped, int unchanged) {
  public record Edit(Lock before, Lock after) {
    public Edit {
      if (!before.id().equals(after.id())
          || !before.owner().equals(after.owner())
          || !before.blocks().equals(after.blocks())
          || !before.restoration().equals(after.restoration())) {
        throw new IllegalArgumentException("An access edit cannot change ownership or location");
      }
    }

    public Edit reverse() {
      return new Edit(after, before);
    }
  }

  public LockBatch {
    edits = List.copyOf(edits);
    var ids = new HashSet<UUID>();
    for (var edit : edits) {
      if (!ids.add(edit.before().id())
          || !editable(actor, edit.before())
          || !editable(actor, edit.after())) {
        throw new IllegalArgumentException("Duplicate or ineligible lock in review");
      }
    }
  }

  public static boolean editable(UUID actor, Lock lock) {
    var type = lock.options().type();
    return lock.owner().equals(actor)
        && !lock.restoration().imported()
        && (type == LockType.PRIVATE || type == LockType.PUBLIC);
  }

  public static LockBatch plan(
      UUID actor, List<Lock> selection, boolean bulk, Function<Lock, Lock> apply) {
    var ids = new HashSet<UUID>();
    var edits = new ArrayList<Edit>();
    var skipped = 0;
    var same = 0;
    for (var lock : selection) {
      if (!ids.add(lock.id())) continue;
      if (!editable(actor, lock) || (bulk && lock.sharing().onlyMe())) {
        skipped++;
        continue;
      }
      var next = apply.apply(lock);
      if (next.equals(lock)) same++;
      else edits.add(new Edit(lock, next));
    }
    return new LockBatch(actor, edits, skipped, same);
  }

  /** Last use is telemetry, never a grant. Carry a later use forward through commit and undo. */
  public boolean matches(Function<UUID, Optional<Lock>> lookup) {
    return edits.stream().allMatch(edit -> sameAccess(edit.before(), lookup));
  }

  private static boolean sameAccess(Lock expected, Function<UUID, Optional<Lock>> lookup) {
    return lookup
        .apply(expected.id())
        .map(lock -> lock.touched(expected.options().lastUsed()).equals(expected))
        .orElse(false);
  }

  public LockBatch undo(Function<UUID, Optional<Lock>> lookup) {
    var unchangedEdits =
        edits.stream().filter(edit -> sameAccess(edit.after(), lookup)).map(Edit::reverse).toList();
    return new LockBatch(actor, unchangedEdits, edits.size() - unchangedEdits.size(), 0);
  }
}
