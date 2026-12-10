package com.shepherdjerred.thestorm.core.commands;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;

/**
 * Every module's command entries merged with the {@code /help} categories.
 *
 * <p>Each label (name or alias) belongs to exactly one entry across all modules, every entry names
 * a known category, and only staff entries use the staff category.
 */
public final class CommandCatalog {

  /** The resource folder holding {@code categories.yml} and one file per module. */
  public static final String FOLDER = "commands";

  /** The categories file inside {@link #FOLDER}. */
  public static final String CATEGORIES = "categories.yml";

  record CatalogFile(List<CommandEntry> commands) {
    CatalogFile {
      commands = List.copyOf(commands);
    }
  }

  record CategoryFile(List<CommandCategory> categories) {
    CategoryFile {
      categories = List.copyOf(categories);
    }
  }

  private final List<CommandCategory> categories;
  private final List<CommandEntry> entries;
  private final Map<String, CommandEntry> byLabel;
  private final Map<String, String> owners;

  private CommandCatalog(
      List<CommandCategory> categories,
      List<CommandEntry> entries,
      Map<String, CommandEntry> byLabel,
      Map<String, String> owners) {
    this.categories = List.copyOf(categories);
    this.entries = List.copyOf(entries);
    this.byLabel = Map.copyOf(byLabel);
    this.owners = Map.copyOf(owners);
  }

  /**
   * Parses the categories file and every module file.
   *
   * @param categoriesYaml the contents of {@code commands/categories.yml}
   * @param modules each module file's source name (such as {@code commands/towns.yml}) and contents
   */
  public static Result<CommandCatalog, List<Problem>> parse(
      String categoriesYaml, Map<String, String> modules) {
    var problems = new ArrayList<Problem>();
    var categories = categories(categoriesYaml, problems);
    var categoryIds = new HashMap<String, CommandCategory>();
    categories.forEach(category -> categoryIds.put(category.id(), category));
    var entries = new ArrayList<CommandEntry>();
    var byLabel = new HashMap<String, CommandEntry>();
    var owners = new HashMap<String, String>();
    for (var module : new TreeMap<>(modules).entrySet()) {
      var source = module.getKey();
      for (var entry : entries(source, module.getValue(), problems)) {
        problems.addAll(check(source, entry, categoryIds));
        for (var label : entry.labels()) {
          var owner = owners.putIfAbsent(label, source);
          if (owner == null) byLabel.put(label, entry);
          else
            problems.add(
                new Problem(source, entry.name(), "label /" + label + " is also in " + owner));
        }
        entries.add(entry);
      }
    }
    if (!problems.isEmpty()) return Result.err(List.copyOf(problems));
    return Result.ok(new CommandCatalog(categories, entries, byLabel, owners));
  }

  private static List<CommandCategory> categories(String yaml, List<Problem> problems) {
    var source = FOLDER + "/" + CATEGORIES;
    var categories =
        switch (StrictYaml.parse(source, yaml, CategoryFile.class)) {
          case Result.Ok<CategoryFile, List<Problem>>(var file) -> file.categories();
          case Result.Err<CategoryFile, List<Problem>>(var errors) -> {
            problems.addAll(errors);
            yield List.<CommandCategory>of();
          }
        };
    var ids = new HashSet<String>();
    for (var category : categories) {
      if (!ids.add(category.id()))
        problems.add(new Problem(source, category.id(), "duplicate category"));
    }
    if (!categories.isEmpty() && !ids.contains(CommandCategory.STAFF))
      problems.add(new Problem(source, "", "the staff category is missing"));
    return categories;
  }

  private static List<CommandEntry> entries(String source, String yaml, List<Problem> problems) {
    return switch (StrictYaml.parse(source, yaml, CatalogFile.class)) {
      case Result.Ok<CatalogFile, List<Problem>>(var parsed) -> parsed.commands();
      case Result.Err<CatalogFile, List<Problem>>(var errors) -> {
        problems.addAll(errors);
        yield List.of();
      }
    };
  }

  private static List<Problem> check(
      String source, CommandEntry entry, Map<String, CommandCategory> categories) {
    var problems = new ArrayList<Problem>();
    if (!categories.containsKey(entry.category()))
      problems.add(new Problem(source, entry.name(), "unknown category " + entry.category()));
    var staffCategory = CommandCategory.STAFF.equals(entry.category());
    var staffAudience = entry.audience() == CommandAudience.STAFF;
    if (staffCategory != staffAudience)
      problems.add(
          new Problem(
              source, entry.name(), "staff commands, and only they, use the staff category"));
    return problems;
  }

  /** The categories in {@code /help} order. */
  public List<CommandCategory> categories() {
    return categories;
  }

  /** Every entry, ordered by module file and then file order. */
  public List<CommandEntry> entries() {
    return entries;
  }

  /** The entry a label (name or alias, with or without {@code /}) belongs to. */
  public Optional<CommandEntry> find(String label) {
    var key = label.strip().toLowerCase(Locale.ROOT);
    if (key.length() > 1 && key.startsWith("/")) key = key.substring(1);
    return Optional.ofNullable(byLabel.get(key));
  }

  /** The category with this id. */
  public Optional<CommandCategory> category(String id) {
    return categories.stream().filter(category -> category.id().equals(id)).findFirst();
  }

  /** The entries in one category, in catalog order. */
  public List<CommandEntry> inCategory(String id) {
    return entries.stream().filter(entry -> entry.category().equals(id)).toList();
  }

  /** The module file that declares a label. */
  public Optional<String> owner(String label) {
    return Optional.ofNullable(owners.get(label));
  }

  /** Entries keyed by name, in catalog order. */
  public Map<String, CommandEntry> byName() {
    var map = new LinkedHashMap<String, CommandEntry>();
    entries.forEach(entry -> map.put(entry.name(), entry));
    return map;
  }
}
