import java.io.File
import net.fabricmc.loom.configuration.processors.JarProcessor
import net.fabricmc.loom.util.ZipReprocessorUtil
import org.gradle.api.tasks.bundling.ZipEntryCompression

class ReproducibleMinecraftJarProcessor : JarProcessor {
  override fun getId() = "storm:reproducible-minecraft-archive:v1:stored"

  override fun setup() = Unit

  override fun process(file: File) {
    ZipReprocessorUtil.reprocessZip(file.toPath(), true, false, ZipEntryCompression.STORED)
  }
}

plugins {
  alias(libs.plugins.fabric.loom)
  id("storm.java-conventions")
  id("storm.kotlin-format")
}

version = "1.0.0"

group = "com.shepherdjerred.thestorm"

// Fabric Loom registers its Fabric and Mojang (libraries.minecraft.net) repositories
// ahead of Maven Central. Route JaCoCo exclusively to Maven Central so Gradle never
// probes libraries.minecraft.net or maven.fabricmc.net for org.jacoco artifacts.
repositories {
  exclusiveContent {
    forRepository { mavenCentral() }
    filter { includeGroup("org.jacoco") }
  }
}

// Loom obtains these exact library pins from Minecraft 26.3. Upgrade the
// affected pins in every Minecraft compile/runtime configuration, including
// native transports. Remove the rules once Minecraft publishes patched pins;
// later upstream versions remain untouched.
configurations.configureEach {
  resolutionStrategy.eachDependency {
    if (requested.group == "io.netty" && requested.version == "4.2.16.Final") {
      useVersion(libs.versions.security.netty.get())
      because("Patched Netty compression, HTTP, and handler advisories")
    }
    if (
        requested.group == "at.yawk.lz4" &&
            requested.name == "lz4-java" &&
            requested.version == "1.10.1"
    ) {
      useVersion(libs.versions.security.lz4.get())
      because("CVE-2026-106451")
    }
    if (
        requested.group == "com.google.guava" &&
            requested.name == "guava" &&
            requested.version == "33.6.0-jre"
    ) {
      useVersion(libs.versions.security.guava.get())
      because("CVE-2026-102554")
    }
  }
}

// Fabric includes this bridge only in macOS client libraries. Keep its lock on macOS,
// where it resolves, while ignoring that absent platform-specific entry elsewhere.
if (!System.getProperty("os.name").startsWith("Mac")) {
  dependencyLocking {
    ignoredDependencies.add("ca.weblite:java-objc-bridge")
  }
}

dependencies {
  minecraft(libs.client.minecraft)
  implementation(libs.fabric.loader)
  implementation(libs.fabric.api)
  implementation(libs.jackson.databind)
  include(libs.jackson.databind)
  include(libs.jackson.core)
  include(libs.jackson.annotations)
  compileOnly(libs.errorprone.annotations)
  testCompileOnly(libs.errorprone.annotations)
}

// Stage the exact pinned Fabric API alongside the client mod for an isolated
// Prism instance. Prism owns account authentication; no credentials are copied.
val prismFabricApi = configurations.create("prismFabricApi") { isTransitive = false }

dependencies { add(prismFabricApi.name, libs.fabric.api) }

val prismModsDirProvider =
    providers
        .gradleProperty("prismModsDir")
        .map { file(it) }
        .orElse(layout.buildDirectory.dir("prism-mods").map { it.asFile })

tasks.register<Copy>("stagePrism") {
  dependsOn(tasks.jar)
  val minecraftVersion = libs.versions.client.minecraft
  val fabricLoaderVersion = libs.versions.fabric.loader
  val clientJarName = tasks.jar.flatMap { it.archiveFileName }
  inputs.property("minecraftVersion", minecraftVersion)
  inputs.property("fabricLoaderVersion", fabricLoaderVersion)
  inputs.property("clientJarName", clientJarName)
  from(tasks.jar)
  from(prismFabricApi) { rename { "fabric-api.jar" } }
  into(prismModsDirProvider)
  doLast {
    destinationDir
        .resolve("metadata.json")
        .writeText(
            """{"minecraft":"${minecraftVersion.get()}","fabricLoader":"${fabricLoaderVersion.get()}","clientJar":"${clientJarName.get()}"}""",
        )
  }
}

pmd { ruleSetFiles = files("../plugin/config/pmd/ruleset.xml") }

loom {
  addJarProcessor(ReproducibleMinecraftJarProcessor())
  runs {
    named("client") {
      val gameDir = providers.gradleProperty("previewGameDir")
      if (gameDir.isPresent) runDirectory.set(file(gameDir.get()))
      else runDirectory.set(layout.buildDirectory.dir("preview"))
      if (System.getProperty("os.name").startsWith("Mac")) jvmArguments.add("-XstartOnFirstThread")
      val session = providers.gradleProperty("previewSession")
      if (session.isPresent) systemProperties.put("storm.client.session", session.get())
      // The mc-harness daemon names each client (`toolkit mc client start --name`).
      val username = providers.gradleProperty("previewUsername").getOrElse("StormPreview")
      programArguments.addAll("--username", username, "--width", "1280", "--height", "720")
    }
  }
}

fabricApi {
  configureTests {
    createSourceSet = true
    modId = "storm-client-tests"
    enableGameTests = false
    enableClientGameTests = true
    eula = true
  }
}

tasks.processResources {
  from("../../mc-harness/src/protocol/client-ui.json") { rename { "storm-docs-ui.json" } }
  // The mod's loader and game requirements come from the version catalog, so a catalog bump can
  // never leave the client demanding a loader the harness does not install.
  val fabricLoader = libs.versions.fabric.loader.get()
  val minecraft = libs.versions.client.minecraft.get()
  val modVersion = project.version.toString()
  inputs.property("version", modVersion)
  inputs.property("fabricLoader", fabricLoader)
  inputs.property("minecraft", minecraft)
  filesMatching("fabric.mod.json") {
    expand("version" to modVersion, "fabricLoader" to fabricLoader, "minecraft" to minecraft)
  }
}
