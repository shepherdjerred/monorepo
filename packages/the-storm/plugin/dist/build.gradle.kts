import groovy.json.JsonSlurper
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest

// Assembles TheStorm.jar: core, every gameplay module and the shared runtime
// libraries in one shaded jar. Dependencies are not relocated: paper-plugin.yml
// gives the plugin an isolated class loader, and relocation breaks
// sqlite-jdbc's native loading and Flyway's service discovery.
plugins { id("storm.dist-conventions") }

val gameplayModules =
    rootProject.childProjects.values.filter { it.projectDir.parentFile.name == "modules" }

dependencies { gameplayModules.forEach { implementation(project(it.path)) } }

tasks.processResources {
  val pluginVersion = project.version.toString()
  inputs.property("version", pluginVersion)
  filesMatching("paper-plugin.yml") { expand(mapOf("version" to pluginVersion)) }
}

tasks.shadowJar {
  archiveFileName = "TheStorm.jar"
  mergeServiceFiles()
  exclude("META-INF/*.SF", "META-INF/*.DSA", "META-INF/*.RSA", "module-info.class")
  // sqlite-jdbc ships natives for every OS. Keep the server's (Linux glibc) and
  // Apple silicon for local runServer.
  exclude { element ->
    val path = element.path
    path.startsWith("org/sqlite/native/") &&
        !path.startsWith("org/sqlite/native/Linux/aarch64/") &&
        !path.startsWith("org/sqlite/native/Linux/x86_64/") &&
        !path.startsWith("org/sqlite/native/Mac/aarch64/") &&
        !element.isDirectory
  }
}

tasks.jar { enabled = false }

tasks.assemble { dependsOn(tasks.shadowJar) }

// Disposable world fixtures for the full-module real-Paper suite. This jar is
// separate from TheStorm.jar and is never copied into the production image.
val e2e =
    sourceSets.create("e2e") {
      java.srcDir("src/e2eSupport/java")
      // One pure-JDK codec is compiled into both local tools. It never enters TheStorm.jar.
      java.srcDir(
          rootProject.file("../client/src/main/java/com/shepherdjerred/thestorm/client/wire"),
      )
      compileClasspath += configurations.compileClasspath.get() + sourceSets.main.get().output
      runtimeClasspath += output + compileClasspath
    }

// Pure fixture lifecycle support is tested without adding it to the production plugin.
sourceSets.test { java.srcDir("src/e2eSupport/java") }

configurations[e2e.compileOnlyConfigurationName].extendsFrom(configurations.compileOnly.get())

val fixturesJar =
    tasks.register<Jar>("fixturesJar") {
      archiveFileName = "TheStormFixtures.jar"
      from(e2e.output)
      dependsOn(e2e.classesTaskName)
    }

tasks.assemble { dependsOn(fixturesJar) }

val testPython =
    listOf(
        "uv",
        "run",
        "--project",
        rootProject.file("../tools/learning").absolutePath,
        "--locked",
        "python",
    )
val worldMaintenanceTest =
    tasks.register<Exec>("worldMaintenanceTest") {
      workingDir(rootProject.file("../server"))
      commandLine(
          testPython +
              listOf("-m", "unittest", "-v", "maintenance.test_startup", "maintenance.test_files"),
      )
    }

// ErrorScrubberTest checks the cases every language's error scrubber must pass.
tasks.processTestResources {
  from(rootProject.file("../../bugsink-config/contracts/scrub-cases.json"))
}

tasks.test {
  dependsOn(worldMaintenanceTest)
  // ModulesTest imports every plugin class with ArchUnit to discover module implementations.
  maxHeapSize = "1g"
  // ModulesTest checks the shipped module inventory against the registry.
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/config.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}

abstract class DownloadVerifiedRunServerAssets : DefaultTask() {
  @get:InputFile abstract val manifestFile: RegularFileProperty

  @get:Input abstract val requiredPlugins: ListProperty<String>

  @get:OutputDirectory abstract val outputDir: DirectoryProperty

  private data class ArtifactSpec(
      val name: String,
      val url: String,
      val sha256: String,
      val file: String,
  )

  @TaskAction
  fun downloadAndVerify() {
    val parsed =
        JsonSlurper().parse(manifestFile.get().asFile) as? Map<*, *>
            ?: throw GradleException("plugins.json must be a JSON object")
    val paperMap =
        parsed["paper"] as? Map<*, *>
            ?: throw GradleException("plugins.json is missing 'paper' entry")
    val paperSpec = parseArtifact("paper", paperMap)

    val pluginsList =
        parsed["plugins"] as? List<*>
            ?: throw GradleException("plugins.json is missing 'plugins' array")
    val pluginsByName = pluginsList.associate { entry ->
      val map =
          entry as? Map<*, *>
              ?: throw GradleException("plugins.json plugin entry must be an object")
      val name =
          map["name"] as? String
              ?: throw GradleException("plugins.json plugin entry missing 'name'")
      name to parseArtifact(name, map)
    }

    val selectedPlugins =
        requiredPlugins.get().map { pluginName ->
          pluginsByName[pluginName]
              ?: throw GradleException("plugins.json is missing required plugin '$pluginName'")
        }

    val baseDir = outputDir.get().asFile
    val pluginsDir = baseDir.resolve("plugins")
    baseDir.mkdirs()
    pluginsDir.mkdirs()

    verifyOrDownload(paperSpec, baseDir.resolve("paper.jar"))

    val expectedPluginFiles = selectedPlugins.map { it.file }.toSet()
    pluginsDir
        .listFiles()
        ?.filter { it.isFile && it.name !in expectedPluginFiles }
        ?.forEach { it.delete() }

    for (plugin in selectedPlugins) {
      verifyOrDownload(plugin, pluginsDir.resolve(plugin.file))
    }
  }

  private fun parseArtifact(label: String, map: Map<*, *>): ArtifactSpec {
    val url = map["url"] as? String ?: throw GradleException("plugins.json '$label' missing 'url'")
    val sha256 =
        (map["sha256"] as? String)?.lowercase()
            ?: throw GradleException("plugins.json '$label' missing 'sha256'")
    val file =
        map["file"] as? String ?: throw GradleException("plugins.json '$label' missing 'file'")
    if (!Regex("^[a-f0-9]{64}$").matches(sha256)) {
      throw GradleException("plugins.json '$label' has invalid sha256 '$sha256'")
    }
    return ArtifactSpec(label, url, sha256, file)
  }

  private fun verifyOrDownload(spec: ArtifactSpec, target: File) {
    if (target.isFile && sha256Hex(target) == spec.sha256) {
      return
    }
    val tmp = File(target.parentFile, "${target.name}.tmp")
    try {
      URI.create(spec.url).toURL().openStream().use { input ->
        Files.copy(input, tmp.toPath(), StandardCopyOption.REPLACE_EXISTING)
      }
      val actual = sha256Hex(tmp)
      if (actual != spec.sha256) {
        tmp.delete()
        target.delete()
        throw GradleException(
            "SHA-256 mismatch for ${spec.name} (${spec.file}): expected ${spec.sha256}, got $actual",
        )
      }
      Files.move(
          tmp.toPath(),
          target.toPath(),
          StandardCopyOption.REPLACE_EXISTING,
          StandardCopyOption.ATOMIC_MOVE,
      )
    } catch (e: Exception) {
      tmp.delete()
      throw e
    }
  }

  private fun sha256Hex(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(8192)
      while (true) {
        val read = input.read(buffer)
        if (read < 0) break
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }
}

val runServerDirectory = rootProject.file("run")
val downloadVerifiedRunServerAssets =
    tasks.register<DownloadVerifiedRunServerAssets>("downloadVerifiedRunServerAssets") {
      manifestFile.set(rootProject.layout.projectDirectory.file("../server/plugins.json"))
      requiredPlugins.set(listOf("LuckPerms", "WorldEdit", "CoreProtect"))
      outputDir.set(layout.buildDirectory.dir("verified-run-server"))
    }

val prepareRunServerContent =
    tasks.register<Copy>("prepareRunServerContent") {
      // rwfbots loads the nav artifacts, which exist in a checkout only once fetched.
      dependsOn(":rwfmap:fetchRwfNavs")
      from(rootProject.file("../server/owned/plugins/TheStorm"))
      into(runServerDirectory.resolve("plugins/TheStorm"))
    }

tasks.runServer {
  runDirectory = runServerDirectory
  dependsOn(prepareRunServerContent, downloadVerifiedRunServerAssets)
  serverJar(downloadVerifiedRunServerAssets.flatMap { it.outputDir.file("paper.jar") })
  pluginJars.from(
      downloadVerifiedRunServerAssets.map { task ->
        fileTree(task.outputDir.dir("plugins")) { include("*.jar") }
      },
  )
}

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  testImplementation(libs.findLibrary("archunit").get())
  implementation(libs.findLibrary("sentry").get())
  compileOnly(libs.findLibrary("log4j-core").get())
  testImplementation(libs.findLibrary("log4j-core").get())
  compileOnly(libs.findLibrary("coreprotect").get()) { isTransitive = false }
  add(e2e.compileOnlyConfigurationName, libs.findLibrary("worldedit-core").get())
  add(e2e.compileOnlyConfigurationName, libs.findLibrary("worldedit-bukkit").get())
}
