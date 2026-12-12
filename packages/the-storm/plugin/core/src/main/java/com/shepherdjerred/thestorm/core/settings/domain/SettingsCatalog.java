package com.shepherdjerred.thestorm.core.settings.domain;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Every player setting, the categories they are shown in and links to screens outside the value
 * model. Keys, category ids and shortcut commands are unique, and every setting names a category.
 *
 * @param categories the categories, in display order
 * @param shortcuts links to other preference screens, in display order
 * @param settings the settings, in display order
 */
public record SettingsCatalog(
    List<SettingCategory> categories,
    List<SettingShortcut> shortcuts,
    List<SettingDefinition> settings) {

  public SettingsCatalog {
    categories = List.copyOf(categories);
    shortcuts = List.copyOf(shortcuts);
    settings = List.copyOf(settings);
    var categoryIds = unique(categories.stream().map(SettingCategory::id).toList(), "category");
    unique(shortcuts.stream().map(SettingShortcut::command).toList(), "shortcut command");
    unique(settings.stream().map(SettingDefinition::key).toList(), "setting key");
    for (var setting : settings) {
      if (!categoryIds.contains(setting.category())) {
        throw new IllegalArgumentException(
            setting.key() + " names unknown category '" + setting.category() + "'");
      }
    }
    for (var category : categories) {
      if (settings.stream().noneMatch(setting -> setting.category().equals(category.id()))) {
        throw new IllegalArgumentException("category '" + category.id() + "' has no settings");
      }
    }
  }

  /** The setting with {@code key}, if the catalog has one. */
  public Optional<SettingDefinition> find(String key) {
    return settings.stream().filter(setting -> setting.key().equals(key)).findFirst();
  }

  /** The catalog narrowed to {@code modules}: their settings, shortcuts and the used categories. */
  public SettingsCatalog forModules(Collection<String> modules) {
    var kept = settings.stream().filter(setting -> modules.contains(setting.module())).toList();
    var used = new HashSet<String>();
    kept.forEach(setting -> used.add(setting.category()));
    return new SettingsCatalog(
        categories.stream().filter(category -> used.contains(category.id())).toList(),
        shortcuts.stream().filter(shortcut -> modules.contains(shortcut.module())).toList(),
        kept);
  }

  /** The settings in {@code category}, in display order. */
  public List<SettingDefinition> in(String category) {
    return settings.stream().filter(setting -> setting.category().equals(category)).toList();
  }

  /**
   * Why {@code bound} keys do not cover exactly the settings of {@code enabledModules}: a key an
   * enabled module owns but nothing bound, or a bound key the catalog lacks or whose module is off.
   * Empty when they match.
   */
  public List<String> coverageProblems(Set<String> enabledModules, Set<String> bound) {
    var problems = new ArrayList<String>();
    Map<String, SettingDefinition> byKey = new LinkedHashMap<>();
    settings.forEach(setting -> byKey.put(setting.key(), setting));
    for (var setting : settings) {
      if (enabledModules.contains(setting.module()) && !bound.contains(setting.key())) {
        problems.add(setting.key() + " has no binding from module " + setting.module());
      }
    }
    for (var key : bound.stream().sorted().toList()) {
      var setting = byKey.get(key);
      if (setting == null) {
        problems.add(key + " is bound but missing from the settings catalog");
      } else if (!enabledModules.contains(setting.module())) {
        problems.add(key + " is bound but its module " + setting.module() + " is not enabled");
      }
    }
    return List.copyOf(problems);
  }

  private static Set<String> unique(List<String> ids, String what) {
    var seen = new HashSet<String>();
    for (var id : ids) {
      if (!seen.add(id)) {
        throw new IllegalArgumentException(what + " '" + id + "' is repeated");
      }
    }
    return Set.copyOf(seen);
  }
}
