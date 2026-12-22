import java.io.File
import java.nio.file.Path
import org.gradle.api.Action
import org.gradle.api.Task

/**
 * Rewrites absolute `<file name="...">` and `<error filename="...">` paths in a PMD XML report to
 * forward-slash paths relative to [pluginRootDir] before Gradle packs the report into the build
 * cache. A top-level class rather than a script lambda, so a task holding it stays
 * configuration-cache serializable.
 */
class RelativizePmdReport(
    private val pluginRootDir: File,
    private val reportFile: File,
) : Action<Task> {
  override fun execute(task: Task) {
    if (!reportFile.isFile) {
      return
    }
    val pluginRoot = pluginRootDir.toPath().toAbsolutePath().normalize()
    val packageRoot = pluginRoot.parent ?: pluginRoot
    val original = reportFile.readText(Charsets.UTF_8)
    val rewritten =
        PATH_ATTR_REGEX.replace(original) { match ->
          val prefix = match.groupValues[1]
          val rawPath = decodeXml(match.groupValues[2])
          val relativized = relativize(rawPath, pluginRoot, packageRoot)
          if (relativized == rawPath) {
            match.value
          } else {
            """$prefix"${encodeXml(relativized)}""""
          }
        }
    if (rewritten != original) {
      reportFile.writeText(rewritten, Charsets.UTF_8)
    }
  }

  private fun relativize(rawPath: String, pluginRoot: Path, packageRoot: Path): String {
    val file = File(rawPath)
    if (!file.isAbsolute) {
      return rawPath
    }
    val candidate = file.toPath().normalize()
    if (!candidate.startsWith(packageRoot)) {
      return rawPath
    }
    return pluginRoot.relativize(candidate).toString().replace(File.separatorChar, '/')
  }

  private fun decodeXml(text: String): String =
      text
          .replace("&apos;", "'")
          .replace("&quot;", "\"")
          .replace("&gt;", ">")
          .replace("&lt;", "<")
          .replace("&amp;", "&")

  private fun encodeXml(text: String): String =
      text
          .replace("&", "&amp;")
          .replace("<", "&lt;")
          .replace(">", "&gt;")
          .replace("\"", "&quot;")
          .replace("'", "&apos;")

  private companion object {
    val PATH_ATTR_REGEX =
        Regex("""(<file\s+(?:[^>]*\s+)?name=|<error\s+(?:[^>]*\s+)?filename=)"([^"]*)"""")
  }
}
