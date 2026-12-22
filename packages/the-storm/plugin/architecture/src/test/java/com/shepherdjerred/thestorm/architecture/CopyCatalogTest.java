package com.shepherdjerred.thestorm.architecture;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.dataformat.yaml.YAMLMapper;

/**
 * Guardrails for plugin player-facing copy catalogs ({@code core} and {@code modules/*}, {@code
 * src/main/resources/copy/*.yml}): every defined key must be referenced by its project, and
 * player-facing prose must not be inlined directly into sends, GUI titles, Brigadier tooltips,
 * Discord DMs, perk metadata, or non-logger {@code Component.text} calls.
 */
final class CopyCatalogTest {

  private static final Path PLUGIN_ROOT = Path.of("..");
  private static final Path CORE_DIR = PLUGIN_ROOT.resolve("core");
  private static final Path MODULES_DIR = PLUGIN_ROOT.resolve("modules");
  private static final YAMLMapper YAML = YAMLMapper.builder().build();

  private static final String COMPONENT_TEXT =
      "(?:net\\.kyori\\.adventure\\.text\\.)?Component\\.text";
  private static final String ALPHA_LITERAL = "\"[^\"]*[A-Za-z]{2,}[^\"]*\"";
  private static final String ARGS_BEFORE_COMMA = "(?:[^();{}]|\\([^();{}]*\\))*";

  private static final Pattern INLINE_SEND_LITERAL =
      Pattern.compile(
          "(?:sendMessage|sendActionBar)\\s*\\(\\s*"
              + COMPONENT_TEXT
              + "\\s*\\(\\s*"
              + ALPHA_LITERAL
              + "|HouseStyle\\.(?:info|success|error)\\s*\\([^,]+,\\s*"
              + COMPONENT_TEXT
              + "\\s*\\(\\s*"
              + ALPHA_LITERAL);

  private static final Pattern INLINE_INVENTORY_TITLE_LITERAL =
      Pattern.compile(
          "createInventory\\s*\\("
              + ARGS_BEFORE_COMMA
              + ",\\s*"
              + COMPONENT_TEXT
              + "\\s*\\(\\s*"
              + ALPHA_LITERAL);

  private static final Pattern INLINE_TOOLTIP_LITERAL =
      Pattern.compile(
          "new\\s+(?:com\\.mojang\\.brigadier\\.)?LiteralMessage\\s*\\(\\s*" + ALPHA_LITERAL);

  private static final Pattern INLINE_DISCORD_DM_LITERAL =
      Pattern.compile(
          "(?:notifyPlayer|dmNotify)\\s*\\(" + ARGS_BEFORE_COMMA + ",\\s*" + ALPHA_LITERAL);

  /**
   * Matches inline display name (arg 2) or description (arg 3) literals in {@code new PerkMeta(id,
   * name, description)} while allowing the snake_case perk ID literal in arg 1.
   */
  private static final Pattern INLINE_PERK_META_LITERAL =
      Pattern.compile("new\\s+PerkMeta\\s*\\(" + ARGS_BEFORE_COMMA + ",\\s*" + ALPHA_LITERAL);

  /** Matches {@code Component.text("...")} literals containing two or more alphabetic words. */
  private static final Pattern INLINE_COMPONENT_PROSE_LITERAL =
      Pattern.compile(
          COMPONENT_TEXT + "\\s*\\(\\s*\"([^\"]*[A-Za-z]{2,}[^\"A-Za-z]+[A-Za-z]{2,}[^\"]*)\"");

  private static final Pattern LOGGER_CALL_PREFIX =
      Pattern.compile(
          "(?:logger(?:\\(\\))?|LOG|System\\.getLogger\\([^)]*\\))"
              + "\\.(?:trace|debug|info|warn|error|log)\\([^;{}]*$");

  /**
   * Strictly literal lowercase slash commands (e.g. {@code "/help"}, {@code "/skills settings"}).
   */
  private static final Pattern COMMAND_SYNTAX_LITERAL = Pattern.compile("^/[a-z][a-z0-9 -]*$");

  /** Strictly non-prose protocol tokens required verbatim by sign parsing. */
  private static final Set<String> ALLOWED_COMPONENT_LITERALS = Set.of("[Shelf]");

  /**
   * Offline-only debug E2E probe bridge (refuses online servers and non-debug runs); its fixture
   * zombie custom names are never shown to players.
   */
  private static final Set<String> OFFLINE_TEST_PROBES =
      Set.of(
          "modules/arena/src/main/java/com/shepherdjerred/thestorm/arena/adapter/paper/ArenaNativeProbe.java");

  private static List<SourceFile> mainJavaFiles = List.of();

  private record SourceFile(String relativePath, String content) {}

  @BeforeAll
  static void loadSources() throws IOException {
    var files = new ArrayList<SourceFile>();
    for (var projectDir : catalogProjects()) {
      var javaRoot = projectDir.resolve("src/main/java");
      if (!Files.isDirectory(javaRoot)) {
        continue;
      }
      try (Stream<Path> walk = Files.walk(javaRoot)) {
        for (var file : walk.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
          var rel = PLUGIN_ROOT.relativize(file).toString().replace('\\', '/');
          files.add(new SourceFile(rel, Files.readString(file)));
        }
      }
    }
    mainJavaFiles = List.copyOf(files);
  }

  @Test
  void everyCopyKeyIsReferencedInItsModule() throws IOException {
    var unused = new ArrayList<String>();
    var checkedCatalogs = new ArrayList<String>();
    for (var projectDir : catalogProjects()) {
      var name = projectDir.getFileName().toString();
      var copyFile = projectDir.resolve("src/main/resources/copy/" + name + ".yml");
      if (!Files.isRegularFile(copyFile)) {
        continue;
      }
      checkedCatalogs.add(name);
      var className = name.substring(0, 1).toUpperCase(Locale.ROOT) + name.substring(1) + "Copy";
      var sourceCorpus =
          readJavaSources(projectDir.resolve("src/main/java"))
              .replaceAll("\\s*\\.\\s*", ".")
              .replaceAll("\\s*::\\s*", "::");
      var root = YAML.readTree(copyFile.toFile());
      var methods = new ArrayList<String>();
      collectMethodNames(root, List.of(), methods);
      for (var method : methods) {
        var directCall = className + "." + method + "(";
        var methodRef = className + "::" + method;
        if (!sourceCorpus.contains(directCall) && !sourceCorpus.contains(methodRef)) {
          unused.add(name + ": " + className + "." + method);
        }
      }
    }
    assertThat(checkedCatalogs).as("Checked plugin copy catalogs").contains("core");
    assertThat(unused).as("Unused copy catalog keys").isEmpty();
  }

  @Test
  void noInlinePlayerFacingStringLiteralsInSendCalls() {
    assertThat(findPatternViolations(INLINE_SEND_LITERAL))
        .as("Inline player-facing string literals in sendMessage/sendActionBar/HouseStyle")
        .isEmpty();
  }

  @Test
  void noInlineInventoryTitleLiterals() {
    assertThat(findPatternViolations(INLINE_INVENTORY_TITLE_LITERAL))
        .as("Inline player-facing string literals in createInventory titles")
        .isEmpty();
  }

  @Test
  void noInlineBrigadierTooltipLiterals() {
    assertThat(findPatternViolations(INLINE_TOOLTIP_LITERAL))
        .as("Inline player-facing string literals in Brigadier LiteralMessage tooltips")
        .isEmpty();
  }

  @Test
  void noInlineDiscordDmLiterals() {
    assertThat(findPatternViolations(INLINE_DISCORD_DM_LITERAL))
        .as("Inline player-facing string literals in notifyPlayer/dmNotify Discord DMs")
        .isEmpty();
  }

  @Test
  void noInlinePerkMetaLiterals() {
    assertThat(findPatternViolations(INLINE_PERK_META_LITERAL))
        .as("Inline player-facing display name or description literals in PerkMeta")
        .isEmpty();
  }

  @Test
  void noInlineComponentTextProseLiterals() {
    var violations = new ArrayList<String>();
    for (var file : mainJavaFiles) {
      if (OFFLINE_TEST_PROBES.contains(file.relativePath())) {
        continue;
      }
      var matcher = INLINE_COMPONENT_PROSE_LITERAL.matcher(file.content());
      while (matcher.find()) {
        if (isLoggerCall(file.content(), matcher.start())
            || isAllowedComponentLiteral(matcher.group(1))) {
          continue;
        }
        violations.add(file.relativePath() + ": " + matcher.group());
      }
    }
    assertThat(violations)
        .as("Inline English prose literals in non-logger Component.text calls")
        .isEmpty();
  }

  private static List<String> findPatternViolations(Pattern pattern) {
    var violations = new ArrayList<String>();
    for (var file : mainJavaFiles) {
      var matcher = pattern.matcher(file.content());
      while (matcher.find()) {
        violations.add(file.relativePath() + ": " + matcher.group());
      }
    }
    return violations;
  }

  private static boolean isLoggerCall(String content, int matchStart) {
    var statementStart = 0;
    for (var i = matchStart - 1; i >= 0; i--) {
      var ch = content.charAt(i);
      if (ch == ';' || ch == '{' || ch == '}') {
        statementStart = i + 1;
        break;
      }
    }
    var compact = content.substring(statementStart, matchStart).replaceAll("\\s+", "");
    return LOGGER_CALL_PREFIX.matcher(compact).find();
  }

  private static boolean isAllowedComponentLiteral(String literal) {
    return ALLOWED_COMPONENT_LITERALS.contains(literal)
        || COMMAND_SYNTAX_LITERAL.matcher(literal).matches();
  }

  private static List<Path> catalogProjects() throws IOException {
    var projects = new ArrayList<Path>();
    if (Files.isDirectory(CORE_DIR)) {
      projects.add(CORE_DIR);
    }
    try (Stream<Path> modules = Files.list(MODULES_DIR)) {
      projects.addAll(modules.filter(Files::isDirectory).sorted().toList());
    }
    return projects;
  }

  private static String readJavaSources(Path javaRoot) throws IOException {
    if (!Files.isDirectory(javaRoot)) {
      return "";
    }
    var sb = new StringBuilder();
    try (Stream<Path> walk = Files.walk(javaRoot)) {
      for (var file : walk.filter(p -> p.toString().endsWith(".java")).sorted().toList()) {
        sb.append(Files.readString(file)).append('\n');
      }
    }
    return sb.toString();
  }

  private static void collectMethodNames(JsonNode node, List<String> prefix, List<String> out) {
    for (var prop : node.properties()) {
      var path = new ArrayList<>(prefix);
      path.add(prop.getKey());
      var value = prop.getValue();
      if (value.isObject()) {
        collectMethodNames(value, path, out);
      } else {
        out.add(toMethodName(path));
      }
    }
  }

  private static String toMethodName(List<String> path) {
    var sb = new StringBuilder();
    var first = true;
    for (var segment : path) {
      for (var word : segment.split("_", -1)) {
        if (word.isEmpty()) {
          continue;
        }
        if (first) {
          sb.append(word);
          first = false;
        } else {
          sb.append(Character.toUpperCase(word.charAt(0))).append(word.substring(1));
        }
      }
    }
    return sb.toString();
  }
}
