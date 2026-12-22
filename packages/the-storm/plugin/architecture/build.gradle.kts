// Architecture rules over every project, enforced with ArchUnit.
plugins { id("storm.module-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  testImplementation(project(":dist"))
  rootProject.childProjects.values
      .filter { it.projectDir.parentFile.name == "modules" }
      .forEach { testImplementation(project(it.path)) }
  testImplementation(libs.findLibrary("archunit").get())
  // npcs and rwfbots compile against Citizens (compileOnly, so not on
  // their runtime classpath); ArchUnit needs the classes to resolve the Citizens rules.
  testRuntimeOnly(libs.findLibrary("citizens").get()) { isTransitive = false }
}

tasks.test {
  // ArchUnit holds the full plugin class and dependency graph in this test worker.
  maxHeapSize = "1g"

  // CopyCatalogTest reads source and resource files directly.
  val copyCatalogSources =
      files(
          fileTree("../core") {
            include("src/main/java/**/*.java", "src/main/resources/copy/*.yml")
          },
          fileTree("../modules") {
            include("*/src/main/java/**/*.java", "*/src/main/resources/copy/*.yml")
          },
      )
  inputs
      .files(copyCatalogSources)
      .withPropertyName("copyCatalogSources")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
