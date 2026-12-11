package com.shepherdjerred.thestorm.spells.domain.config;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.util.Arrays;
import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;

/**
 * Every spell's entry, keyed by {@link SpellKind}. Every kind has exactly one entry whose settings
 * are the kind's {@link SpellKind#settingsType()}, so no spell ever runs on defaults or on another
 * spell's numbers.
 */
public final class Spellbook {

  private final Map<SpellKind, SpellEntry<?>> entries;

  /**
   * @throws IllegalArgumentException when a kind has no entry or an entry's settings are not its
   *     kind's settings type
   */
  public Spellbook(Map<SpellKind, SpellEntry<?>> entries) {
    var copy = new EnumMap<SpellKind, SpellEntry<?>>(SpellKind.class);
    copy.putAll(entries);
    var missing =
        Arrays.stream(SpellKind.values()).filter(kind -> !copy.containsKey(kind)).toList();
    if (!missing.isEmpty()) {
      throw new IllegalArgumentException("the spellbook has no entry for " + missing);
    }
    copy.forEach((kind, entry) -> {
      if (!kind.settingsType().isInstance(entry.settings())) {
        throw new IllegalArgumentException(
            kind.id()
                + " settings must be "
                + kind.settingsType().getSimpleName()
                + ", not "
                + entry.settings().getClass().getSimpleName());
      }
    });
    this.entries = Collections.unmodifiableMap(copy);
  }

  /** The entry for {@code kind}. */
  public SpellEntry<?> entry(SpellKind kind) {
    var entry = entries.get(kind);
    if (entry == null) {
      throw new IllegalStateException("the spellbook has no entry for " + kind);
    }
    return entry;
  }

  /**
   * {@code kind}'s settings as {@code type}.
   *
   * @throws IllegalStateException when {@code type} is not the kind's settings type
   */
  public <S extends SpellSettings> S settings(SpellKind kind, Class<S> type) {
    if (kind.settingsType() != type) {
      throw new IllegalStateException(
          kind.id() + " settings are " + kind.settingsType().getSimpleName() + ", not " + type);
    }
    return type.cast(entry(kind).settings());
  }

  /** Every entry, in {@link SpellKind} order. */
  public Map<SpellKind, SpellEntry<?>> all() {
    return entries;
  }
}
