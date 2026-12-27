import javax.xml.parsers.DocumentBuilderFactory
import org.gradle.api.Action
import org.gradle.api.GradleException
import org.gradle.api.Task
import org.gradle.api.plugins.quality.Pmd
import org.w3c.dom.Element

/**
 * Fails the build when a PMD XML report contains `<error>` (processing error) or `<configerror>`
 * entries, or when PMD produced no XML report at all (AI-1506). Top-level class so tasks stay
 * configuration-cache serializable.
 */
class VerifyPmdReport : Action<Task> {
  override fun execute(task: Task) {
    val pmd = task as Pmd
    val reportFile = pmd.reports.xml.outputLocation.get().asFile
    if (!reportFile.isFile) {
      throw GradleException(
          "${pmd.path}: PMD did not produce an XML report at ${reportFile.absolutePath}",
      )
    }
    val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(reportFile)
    val problems = mutableListOf<String>()
    val configErrors = doc.getElementsByTagName("configerror")
    for (i in 0 until configErrors.length) {
      val el = configErrors.item(i) as Element
      problems.add("configerror [${el.getAttribute("rule")}]: ${el.getAttribute("msg")}")
    }
    val processingErrors = doc.getElementsByTagName("error")
    for (i in 0 until processingErrors.length) {
      val el = processingErrors.item(i) as Element
      problems.add("error [${el.getAttribute("filename")}]: ${el.getAttribute("msg")}")
    }
    if (problems.isNotEmpty()) {
      throw GradleException(
          "${pmd.path}: PMD reported ${problems.size} processing/configuration error(s):\n" +
              problems.joinToString("\n") { "  - $it" },
      )
    }
  }
}
