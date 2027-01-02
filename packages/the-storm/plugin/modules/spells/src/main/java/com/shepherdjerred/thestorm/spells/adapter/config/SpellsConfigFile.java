package com.shepherdjerred.thestorm.spells.adapter.config;

import static java.util.stream.Collectors.joining;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.config.SpellEntry;
import com.shepherdjerred.thestorm.spells.domain.config.SpellItemsConfig;
import com.shepherdjerred.thestorm.spells.domain.config.Spellbook;
import com.shepherdjerred.thestorm.spells.domain.config.SpellsConfig;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.jspecify.annotations.Nullable;

/**
 * {@code spells.yml} after the first, strict parse. Each spell's entry stays plain values here,
 * because the spell's {@link SpellKind} decides which settings record it parses into; {@link
 * #resolve} then parses every entry as {@code SpellEntry<kind's settings>} with the same
 * strictness. An unknown spell, a missing spell and any bad entry are all reported together.
 *
 * @param label the message label
 * @param items the scrolls and books that hold a spell
 * @param immuneEntities entity type names no spell affects
 * @param spells each spell id's entry, still plain values
 */
public record SpellsConfigFile(
    String label,
    SpellItemsConfig items,
    List<String> immuneEntities,
    Map<String, @Nullable Object> spells) {

  /** The file name under the plugin's data directory. */
  public static final String NAME = "spells.yml";

  public SpellsConfigFile {
    immuneEntities = List.copyOf(immuneEntities);
    // An empty entry is a null value, which resolve reports; Map.copyOf would reject it unnamed.
    spells = Collections.unmodifiableMap(new LinkedHashMap<>(spells));
  }

  /** Parses a whole {@code spells.yml} document. */
  public static Result<SpellsConfig, List<Problem>> parse(String source, String yaml) {
    return StrictYaml.parse(source, yaml, SpellsConfigFile.class)
        .flatMap(file -> file.resolve(source));
  }

  /** The typed config, or every problem found. */
  public Result<SpellsConfig, List<Problem>> resolve(String source) {
    var problems = new ArrayList<Problem>();
    for (var id : spells.keySet()) {
      if (SpellKind.byId(id).isEmpty()) {
        problems.add(new Problem(source, "spells." + id, "there is no spell called " + id));
      }
    }
    var entries = new EnumMap<SpellKind, SpellEntry<?>>(SpellKind.class);
    for (var kind : SpellKind.values()) {
      var path = "spells." + kind.id();
      if (!spells.containsKey(kind.id())) {
        problems.add(new Problem(source, path, "missing spell " + kind.id()));
        continue;
      }
      switch (StrictYaml.<SpellEntry<?>>convert(
          new StrictYaml.Part(source, path, spells.get(kind.id())),
          SpellEntry.class,
          kind.settingsType())) {
        case Result.Ok<SpellEntry<?>, List<Problem>>(var entry) -> entries.put(kind, entry);
        case Result.Err<SpellEntry<?>, List<Problem>>(var errors) -> problems.addAll(errors);
      }
    }
    if (!problems.isEmpty()) {
      return Result.err(List.copyOf(problems));
    }
    try {
      return Result.ok(new SpellsConfig(label, items, immuneEntities, new Spellbook(entries)));
    } catch (IllegalArgumentException invalid) {
      var message =
          Objects.requireNonNull(invalid.getMessage(), "a spells.yml check without a message");
      return Result.err(List.of(new Problem(source, "", message)));
    }
  }

  /**
   * The typed config.
   *
   * @throws IllegalStateException listing every problem
   */
  public SpellsConfig require(String source) {
    return resolve(source)
        .fold(
            config -> config,
            problems -> {
              throw new IllegalStateException(
                  "Invalid "
                      + source
                      + ":\n"
                      + problems.stream().map(Problem::toString).collect(joining("\n")));
            });
  }
}
