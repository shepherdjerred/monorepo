import java.io.File
import org.gradle.api.DefaultTask
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.CacheableTask
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import tools.jackson.core.StreamReadFeature
import tools.jackson.databind.JsonNode
import tools.jackson.dataformat.yaml.YAMLMapper

/**
 * Generates a pure-JDK {@code @NullMarked} Java copy accessor from a module's {@code
 * src/main/resources/copy/<module>.yml}.
 *
 * <p>Generated classes live in {@code com.shepherdjerred.thestorm.<module>.domain.<Module>Copy} so
 * {@code domain}, {@code app}, and {@code adapter} layers inside the module can all call them while
 * ArchUnit prevents cross-module coupling.
 */
@CacheableTask
abstract class GenerateCopy : DefaultTask() {

  @get:InputFile @get:PathSensitive(PathSensitivity.NONE) abstract val source: RegularFileProperty

  @get:Input abstract val moduleName: Property<String>

  @get:OutputDirectory abstract val destination: DirectoryProperty

  private sealed interface Entry {
    val keyPath: String
    val methodName: String
    val rich: Boolean

    data class Single(
        override val keyPath: String,
        override val methodName: String,
        override val rich: Boolean,
        val template: String,
    ) : Entry

    data class Multi(
        override val keyPath: String,
        override val methodName: String,
        override val rich: Boolean,
        val templates: List<String>,
    ) : Entry
  }

  private sealed interface Segment {
    data class Literal(val text: String) : Segment

    data class Param(val name: String) : Segment
  }

  @TaskAction
  fun generate() {
    val mod = moduleName.get()
    require(mod.matches(Regex("[a-z][a-z0-9]*"))) { "Invalid module name: $mod" }
    val yamlFile = source.get().asFile
    val mapper = YAMLMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build()
    val root = mapper.readTree(yamlFile)
    require(root != null && root.isObject) {
      "Copy file ${yamlFile.name} must be a YAML mapping at the root"
    }

    val entries = mutableListOf<Entry>()
    val seenMethods = mutableMapOf<String, String>()
    collect(root, emptyList(), entries, seenMethods, yamlFile)
    require(entries.isNotEmpty()) { "Copy file ${yamlFile.name} contains no entries" }

    val className = mod.replaceFirstChar { it.uppercaseChar() } + "Copy"
    val packageName = "com.shepherdjerred.thestorm.$mod.domain"
    val outDir = destination.get().asFile
    outDir.deleteRecursively()
    val outFile = File(outDir, packageName.replace('.', '/') + "/$className.java")
    outFile.parentFile.mkdirs()

    val sb = StringBuilder()
    sb.append("package ").append(packageName).append(";\n\n")
    sb.append("import java.util.List;\n")
    sb.append("import java.util.Objects;\n")
    sb.append("import org.jspecify.annotations.NullMarked;\n\n")
    sb.append("/** Generated from {@code copy/").append(mod).append(".yml}. */\n")
    sb.append("@NullMarked\n")
    sb.append("public final class ").append(className).append(" {\n\n")
    sb.append("  private ").append(className).append("() {}\n")

    for (entry in entries) {
      sb.append("\n")
      when (entry) {
        is Entry.Single -> emitSingle(sb, entry, yamlFile)
        is Entry.Multi -> emitMulti(sb, entry, yamlFile)
      }
    }
    sb.append("}\n")
    outFile.writeText(sb.toString(), Charsets.UTF_8)
  }

  private fun collect(
      node: JsonNode,
      prefix: List<String>,
      entries: MutableList<Entry>,
      seenMethods: MutableMap<String, String>,
      yamlFile: File,
  ) {
    val props = node.properties()
    for (prop in props) {
      val seg = prop.key
      val value = prop.value
      require(seg.matches(KEY_SEGMENT)) {
        "${yamlFile.name}: key segment '$seg' under '${prefix.joinToString(".")}' must match [a-z][a-z0-9_]*"
      }
      val path = prefix + seg
      val dotted = path.joinToString(".")
      val isRich = path.first() == "rich"
      when {
        value.isObject -> collect(value, path, entries, seenMethods, yamlFile)
        value.isString -> {
          val text = value.asString()
          require(text.isNotEmpty()) { "${yamlFile.name}: '$dotted' must not be empty" }
          val method = toMethodName(path)
          val prev = seenMethods.put(method, dotted)
          require(prev == null) {
            "${yamlFile.name}: keys '$prev' and '$dotted' collide on method name '$method'"
          }
          entries.add(Entry.Single(dotted, method, isRich, text))
        }
        value.isArray -> {
          require(value.size() > 0) { "${yamlFile.name}: list '$dotted' must not be empty" }
          val lines = mutableListOf<String>()
          for (i in 0 until value.size()) {
            val item = value.get(i)
            require(item.isString) {
              "${yamlFile.name}: '$dotted[$i]' must be a string"
            }
            lines.add(item.asString())
          }
          val method = toMethodName(path)
          val prev = seenMethods.put(method, dotted)
          require(prev == null) {
            "${yamlFile.name}: keys '$prev' and '$dotted' collide on method name '$method'"
          }
          entries.add(Entry.Multi(dotted, method, isRich, lines))
        }
        else -> {
          error(
              "${yamlFile.name}: '$dotted' must be a string, list of strings, or nested mapping (found ${value.nodeType})",
          )
        }
      }
    }
  }

  private fun emitSingle(sb: StringBuilder, entry: Entry.Single, yamlFile: File) {
    if (entry.rich) {
      sb.append("  public static String ").append(entry.methodName).append("() {\n")
      sb.append("    return ").append(quoteJava(entry.template)).append(";\n")
      sb.append("  }\n")
      return
    }
    val segments = parseTemplate(entry.template, entry.keyPath, yamlFile)
    val params = linkedSetOf<String>()
    for (seg in segments) {
      if (seg is Segment.Param) {
        params.add(seg.name)
      }
    }
    val paramList = params.joinToString(", ") { "Object $it" }
    sb.append("  public static String ")
        .append(entry.methodName)
        .append("(")
        .append(paramList)
        .append(") {\n")
    for (p in params) {
      sb.append("    Objects.requireNonNull(")
          .append(p)
          .append(", ")
          .append(quoteJava(p))
          .append(");\n")
    }
    sb.append("    return ").append(formatExpression(segments)).append(";\n")
    sb.append("  }\n")
  }

  private fun emitMulti(sb: StringBuilder, entry: Entry.Multi, yamlFile: File) {
    if (entry.rich) {
      sb.append("  public static List<String> ").append(entry.methodName).append("() {\n")
      sb.append("    return List.of(\n")
      entry.templates.forEachIndexed { idx, line ->
        sb.append("        ").append(quoteJava(line))
        if (idx < entry.templates.lastIndex) sb.append(",")
        sb.append("\n")
      }
      sb.append("    );\n")
      sb.append("  }\n")
      return
    }
    val parsedLines = entry.templates.map { parseTemplate(it, entry.keyPath, yamlFile) }
    val params = linkedSetOf<String>()
    for (segments in parsedLines) {
      for (seg in segments) {
        if (seg is Segment.Param) {
          params.add(seg.name)
        }
      }
    }
    val paramList = params.joinToString(", ") { "Object $it" }
    sb.append("  public static List<String> ")
        .append(entry.methodName)
        .append("(")
        .append(paramList)
        .append(") {\n")
    for (p in params) {
      sb.append("    Objects.requireNonNull(")
          .append(p)
          .append(", ")
          .append(quoteJava(p))
          .append(");\n")
    }
    sb.append("    return List.of(\n")
    parsedLines.forEachIndexed { idx, segments ->
      sb.append("        ").append(formatExpression(segments))
      if (idx < parsedLines.lastIndex) sb.append(",")
      sb.append("\n")
    }
    sb.append("    );\n")
    sb.append("  }\n")
  }

  private fun parseTemplate(template: String, keyPath: String, yamlFile: File): List<Segment> {
    val result = mutableListOf<Segment>()
    val literal = StringBuilder()
    var i = 0
    while (i < template.length) {
      val ch = template[i]
      when {
        ch == '{' && i + 1 < template.length && template[i + 1] == '{' -> {
          literal.append('{')
          i += 2
        }
        ch == '}' && i + 1 < template.length && template[i + 1] == '}' -> {
          literal.append('}')
          i += 2
        }
        ch == '{' -> {
          val close = template.indexOf('}', i + 1)
          require(close != -1) {
            "${yamlFile.name}: unclosed '{' in '$keyPath': $template"
          }
          val name = template.substring(i + 1, close)
          require(name.matches(PLACEHOLDER_NAME) && name !in JAVA_KEYWORDS) {
            "${yamlFile.name}: invalid placeholder '{$name}' in '$keyPath'"
          }
          if (literal.isNotEmpty()) {
            result.add(Segment.Literal(literal.toString()))
            literal.setLength(0)
          }
          result.add(Segment.Param(name))
          i = close + 1
        }
        ch == '}' -> {
          error("${yamlFile.name}: stray '}' in '$keyPath': $template")
        }
        else -> {
          literal.append(ch)
          i++
        }
      }
    }
    if (literal.isNotEmpty() || result.isEmpty()) {
      result.add(Segment.Literal(literal.toString()))
    }
    return result
  }

  private fun formatExpression(segments: List<Segment>): String {
    if (segments.size == 1 && segments[0] is Segment.Literal) {
      return quoteJava((segments[0] as Segment.Literal).text)
    }
    if (segments.size == 1 && segments[0] is Segment.Param) {
      return "String.valueOf(" + (segments[0] as Segment.Param).name + ")"
    }
    val parts = segments.mapIndexed { idx, seg ->
      when (seg) {
        is Segment.Literal -> quoteJava(seg.text)
        is Segment.Param -> if (idx == 0) "String.valueOf(${seg.name})" else seg.name
      }
    }
    return parts.joinToString(" + ")
  }

  private fun toMethodName(path: List<String>): String {
    val words = path.flatMap { it.split('_') }.filter { it.isNotEmpty() }
    val raw =
        words
            .mapIndexed { idx, w ->
              if (idx == 0) w else w.replaceFirstChar { it.uppercaseChar() }
            }
            .joinToString("")
    require(raw !in JAVA_KEYWORDS) { "Method name '$raw' is a Java keyword" }
    return raw
  }

  private fun quoteJava(text: String): String {
    val sb = StringBuilder("\"")
    for (ch in text) {
      when (ch) {
        '\\' -> sb.append("\\\\")
        '"' -> sb.append("\\\"")
        '\n' -> sb.append("\\n")
        '\r' -> sb.append("\\r")
        '\t' -> sb.append("\\t")
        else -> sb.append(ch)
      }
    }
    sb.append('"')
    return sb.toString()
  }

  companion object {
    private val KEY_SEGMENT = Regex("[a-z][a-z0-9_]*")
    private val PLACEHOLDER_NAME = Regex("[a-z][a-zA-Z0-9_]*")
    private val JAVA_KEYWORDS =
        setOf(
            "abstract",
            "assert",
            "boolean",
            "break",
            "byte",
            "case",
            "catch",
            "char",
            "class",
            "const",
            "continue",
            "default",
            "do",
            "double",
            "else",
            "enum",
            "extends",
            "final",
            "finally",
            "float",
            "for",
            "goto",
            "if",
            "implements",
            "import",
            "instanceof",
            "int",
            "interface",
            "long",
            "native",
            "new",
            "package",
            "private",
            "protected",
            "public",
            "return",
            "short",
            "static",
            "strictfp",
            "super",
            "switch",
            "synchronized",
            "this",
            "throw",
            "throws",
            "transient",
            "try",
            "void",
            "volatile",
            "while",
            "true",
            "false",
            "null",
            "var",
            "record",
            "sealed",
            "permits",
            "yield",
        )
  }
}
