// A Paper-facing project: compiles against the Paper API (provided at runtime
// by the server) and tests with MockBukkit. Every module except core depends
// on core.
plugins { id("storm.java-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

fun lib(alias: String) = libs.findLibrary(alias).get()

dependencies {
  compileOnly(lib("paper-api"))
  testImplementation(lib("paper-api"))
  testImplementation(lib("mockbukkit"))
  if (project.path != ":core") {
    implementation(project(":core"))
  }
}

val copyFile = layout.projectDirectory.file("src/main/resources/copy/${project.name}.yml")

if (copyFile.asFile.exists()) {
  val generateCopy =
      tasks.register<GenerateCopy>("generateCopy") {
        source.set(copyFile)
        moduleName.set(project.name)
        destination.set(layout.buildDirectory.dir("generated/sources/copy/java"))
      }
  sourceSets.main { java.srcDir(generateCopy.flatMap { it.destination }) }
  tasks.compileJava { dependsOn(generateCopy) }
}
