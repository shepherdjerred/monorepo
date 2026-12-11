package com.shepherdjerred.thestorm.core.settings.domain;

import com.shepherdjerred.thestorm.core.domain.CoreCopy;
import com.shepherdjerred.thestorm.core.result.Result;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.function.Predicate;
import java.util.stream.Stream;

/**
 * One player setting from the catalog.
 *
 * @param key the dotted, stable key, starting with the owning module's id
 * @param module the module that binds it
 * @param category the {@link SettingCategory} it is shown under
 * @param type the kind of value
 * @param choices an enum setting's choices, in display order; empty otherwise
 * @param range an int setting's bounds; empty otherwise
 * @param defaultValue the value a player starts with and returns to on reset
 * @param label the name shown to players
 * @param description one sentence shown under the label
 * @param permission the permission a player needs to see and change it, if any
 * @param web whether the account website may change it
 */
public record SettingDefinition(
    String key,
    String module,
    String category,
    SettingType type,
    List<SettingChoice> choices,
    Optional<SettingRange> range,
    SettingValue defaultValue,
    String label,
    String description,
    Optional<String> permission,
    boolean web) {

  public SettingDefinition {
    Catalogs.requireKey(key);
    Catalogs.requireId(module, key + " module");
    Catalogs.requireId(category, key + " category");
    if (!key.startsWith(module + ".")) {
      throw new IllegalArgumentException(key + " must start with its module '" + module + ".'");
    }
    Catalogs.requireText(label, key + " label");
    Catalogs.requireText(description, key + " description");
    permission.ifPresent(node -> Catalogs.requirePermission(node, key + " permission"));
    choices = List.copyOf(choices);
    if ((type == SettingType.ENUM) == choices.isEmpty()) {
      throw new IllegalArgumentException(key + ": only enum settings have choices, and need two");
    }
    if (type == SettingType.ENUM && choices.size() < 2) {
      throw new IllegalArgumentException(key + ": an enum setting needs at least two choices");
    }
    var ids = new HashSet<String>();
    for (var choice : choices) {
      if (!ids.add(choice.id())) {
        throw new IllegalArgumentException(key + ": choice '" + choice.id() + "' is repeated");
      }
    }
    if ((type == SettingType.INT) != range.isPresent()) {
      throw new IllegalArgumentException(key + ": only int settings have a min and max");
    }
    if (check(type, choices, range, defaultValue).isPresent()) {
      throw new IllegalArgumentException(
          key + ": default " + defaultValue.text() + " is not a valid value");
    }
  }

  /** Whether {@code value} is one this setting can hold; empty when it is, else why not. */
  public Optional<String> problem(SettingValue value) {
    return check(type, choices, range, value).map(problem -> key + " " + problem);
  }

  /** Parses typed input, such as {@code on}, {@code town} or {@code 5}, into a value. */
  public Result<SettingValue, String> parse(String input) {
    var text = input.strip().toLowerCase(Locale.ROOT);
    return switch (type) {
      case BOOL ->
          switch (text) {
            case "on", "true", "yes", "enable", "enabled" -> Result.ok(SettingValue.of(true));
            case "off", "false", "no", "disable", "disabled" -> Result.ok(SettingValue.of(false));
            default -> Result.err(CoreCopy.settingsExpectedToggle(label));
          };
      case ENUM ->
          choices.stream()
              .filter(choice -> choice.id().equals(text))
              .findFirst()
              .<Result<SettingValue, String>>map(
                  choice -> Result.ok(SettingValue.choice(choice.id())))
              .orElseGet(() ->
                  Result.err(
                      CoreCopy.settingsExpectedChoice(label, String.join(", ", choiceIds()))));
      case INT -> parseNumber(text);
    };
  }

  /** The ids typed in commands for this setting, for tab completion. */
  public List<String> suggestions() {
    return switch (type) {
      case BOOL -> List.of("on", "off");
      case ENUM -> choiceIds();
      case INT -> {
        var bounds = range.orElseThrow();
        yield List.of(Integer.toString(bounds.min()), Integer.toString(bounds.max()));
      }
    };
  }

  /**
   * The value one click moves to: a bool flips and an enum moves to its next choice, wrapping. An
   * int has no next value; it is chosen with a slider.
   */
  public Optional<SettingValue> next(SettingValue current) {
    return next(current, choice -> true);
  }

  /** Like {@link #next(SettingValue)}, skipping enum choices that are unavailable to the player. */
  public Optional<SettingValue> next(SettingValue current, Predicate<String> offered) {
    return switch (current) {
      case SettingValue.Bool(var on) -> Optional.of(SettingValue.of(!on));
      case SettingValue.Choice(var id) -> {
        var ids = choiceIds();
        var index = ids.indexOf(id);
        if (index < 0) {
          throw new IllegalArgumentException(key + " has no choice " + id);
        }
        yield Stream.concat(
                ids.subList(index + 1, ids.size()).stream(), ids.subList(0, index).stream())
            .filter(offered)
            .findFirst()
            .map(SettingValue::choice);
      }
      case SettingValue.Whole _ -> Optional.empty();
    };
  }

  /** How {@code value} reads to players: on/off, a choice's label, or the number. */
  public String display(SettingValue value) {
    return switch (value) {
      case SettingValue.Bool(var on) ->
          on ? CoreCopy.settingsToggleOn() : CoreCopy.settingsToggleOff();
      case SettingValue.Choice(var id) ->
          choices.stream()
              .filter(choice -> choice.id().equals(id))
              .findFirst()
              .orElseThrow(() -> new IllegalArgumentException(key + " has no choice " + id))
              .label();
      case SettingValue.Whole(var number) -> Integer.toString(number);
    };
  }

  private List<String> choiceIds() {
    return choices.stream().map(SettingChoice::id).toList();
  }

  private Result<SettingValue, String> parseNumber(String text) {
    var bounds = range.orElseThrow();
    var outOfRange = CoreCopy.settingsExpectedNumber(label, bounds.min(), bounds.max());
    int number;
    try {
      number = Integer.parseInt(text);
    } catch (NumberFormatException notANumber) {
      return Result.err(outOfRange);
    }
    return bounds.contains(number)
        ? Result.ok(SettingValue.number(number))
        : Result.err(outOfRange);
  }

  private static Optional<String> check(
      SettingType type,
      List<SettingChoice> choices,
      Optional<SettingRange> range,
      SettingValue value) {
    if (value.type() != type) {
      return Optional.of("holds a " + type.id() + ", not a " + value.type().id());
    }
    return switch (value) {
      case SettingValue.Bool _ -> Optional.empty();
      case SettingValue.Choice(var id) ->
          choices.stream().anyMatch(choice -> choice.id().equals(id))
              ? Optional.empty()
              : Optional.of("has no choice '" + id + "'");
      case SettingValue.Whole(var number) ->
          range.orElseThrow().contains(number)
              ? Optional.empty()
              : Optional.of("must be between its min and max");
    };
  }
}
