package com.shepherdjerred.thestorm.stats.domain;

import java.util.Locale;
import java.util.Optional;

/** Classifies Minecraft and The Storm advancement keys into contract namespaces and tabs. */
public final class AdvancementClassifier {

  private AdvancementClassifier() {}

  public record ClassifiedAdvancement(AdvancementNamespace namespace, AdvancementTab tab) {}

  /**
   * Classifies a full {@code namespace:path} advancement key, skipping recipes and foreign keys.
   */
  public static Optional<ClassifiedAdvancement> classifyKey(String fullKey) {
    int colon = fullKey.indexOf(':');
    if (colon <= 0 || colon >= fullKey.length() - 1) {
      return Optional.empty();
    }
    return classify(fullKey.substring(0, colon), fullKey.substring(colon + 1));
  }

  /** Classifies an advancement namespace and path into a contract namespace and tab. */
  public static Optional<ClassifiedAdvancement> classify(String rawNamespace, String rawPath) {
    var namespace = rawNamespace.strip().toLowerCase(Locale.ROOT);
    var path = rawPath.strip().toLowerCase(Locale.ROOT);
    if (path.isEmpty()) {
      return Optional.empty();
    }
    if ("thestorm".equals(namespace)) {
      return stormTab(path)
          .map(tab -> new ClassifiedAdvancement(AdvancementNamespace.THESTORM, tab));
    }
    if ("minecraft".equals(namespace)) {
      if (path.startsWith("recipes/") || "recipes".equals(path)) {
        return Optional.empty();
      }
      return Optional.of(
          new ClassifiedAdvancement(AdvancementNamespace.MINECRAFT, AdvancementTab.VANILLA));
    }
    return Optional.empty();
  }

  private static Optional<AdvancementTab> stormTab(String path) {
    int slash = path.indexOf('/');
    var prefix = slash < 0 ? path : path.substring(0, slash);
    return switch (prefix) {
      case "a_survival" -> Optional.of(AdvancementTab.A_SURVIVAL);
      case "b_tracks" -> Optional.of(AdvancementTab.B_TRACKS);
      case "c_skills" -> Optional.of(AdvancementTab.C_SKILLS);
      case "d_spells" -> Optional.of(AdvancementTab.D_SPELLS);
      case "e_arena" -> Optional.of(AdvancementTab.E_ARENA);
      case "f_search" -> Optional.of(AdvancementTab.F_SEARCH);
      default -> Optional.empty();
    };
  }
}
