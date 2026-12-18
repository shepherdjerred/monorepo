import java.io.File
import org.gradle.api.file.FileTreeElement
import org.gradle.api.specs.Spec

/**
 * Matches source files under [directory], whatever their package path. A top-level class rather
 * than a script lambda, so a task holding it stays configuration-cache serializable.
 */
class InsideDirectory(private val directory: File) : Spec<FileTreeElement> {
  override fun isSatisfiedBy(element: FileTreeElement): Boolean = element.file.startsWith(directory)
}
