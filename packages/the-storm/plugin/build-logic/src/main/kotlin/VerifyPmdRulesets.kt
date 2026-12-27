import java.net.URLClassLoader
import org.gradle.api.Action
import org.gradle.api.GradleException
import org.gradle.api.Task
import org.gradle.api.plugins.quality.Pmd

/**
 * Fails the build before PMD runs if any configured ruleset file is missing, fails to parse/load,
 * or yields zero rules. PMD's Gradle task otherwise logs "Cannot load ruleset" and exits 0 with an
 * empty report (AI-1923). Top-level class so tasks stay configuration-cache serializable.
 */
class VerifyPmdRulesets : Action<Task> {
  override fun execute(task: Task) {
    val pmd = task as Pmd
    val rulesetFiles = pmd.ruleSetFiles.files
    if (rulesetFiles.isEmpty()) {
      throw GradleException("${pmd.path}: no PMD ruleset files configured")
    }
    for (file in rulesetFiles) {
      if (!file.isFile) {
        throw GradleException("${pmd.path}: PMD ruleset file does not exist: ${file.absolutePath}")
      }
    }
    val urls = pmd.pmdClasspath.files.map { it.toURI().toURL() }.toTypedArray()
    val previousTccl = Thread.currentThread().contextClassLoader
    URLClassLoader(urls, VerifyPmdRulesets::class.java.classLoader).use { loader ->
      Thread.currentThread().contextClassLoader = loader
      try {
        val loaderClass = loader.loadClass("net.sourceforge.pmd.lang.rule.RuleSetLoader")
        val ruleSetLoader = loaderClass.getDeclaredConstructor().newInstance()
        val loadFromResource = loaderClass.getMethod("loadFromResource", String::class.java)
        for (file in rulesetFiles) {
          val ruleSet =
              try {
                loadFromResource.invoke(ruleSetLoader, file.absolutePath)
              } catch (ex: java.lang.reflect.InvocationTargetException) {
                val cause = ex.targetException ?: ex
                throw GradleException(
                    "${pmd.path}: failed to load PMD ruleset ${file.absolutePath}: ${cause.message}",
                    cause,
                )
              }
          val rules = ruleSet.javaClass.getMethod("getRules").invoke(ruleSet) as Collection<*>
          if (rules.isEmpty()) {
            throw GradleException(
                "${pmd.path}: PMD ruleset ${file.absolutePath} loaded zero rules",
            )
          }
        }
      } finally {
        Thread.currentThread().contextClassLoader = previousTccl
      }
    }
  }
}
