// Strict Java baseline for every project: Java 25, all javac lints as errors,
// Error Prone + NullAway (JSpecify mode) + Picnic checks as errors,
// google-java-format, a curated PMD ruleset, JaCoCo, and no skipped tests.
import net.ltgt.gradle.errorprone.errorprone
import org.gradle.api.tasks.testing.logging.TestExceptionFormat

plugins {
  `java-library`
  jacoco
  pmd
  id("net.ltgt.errorprone")
  id("com.diffplug.spotless")
}

val libs = the<VersionCatalogsExtension>().named("libs")

fun lib(alias: String) = libs.findLibrary(alias).get()

fun version(alias: String): String = libs.findVersion(alias).get().requiredVersion

java { toolchain { languageVersion = JavaLanguageVersion.of(25) } }

dependencyLocking { lockAllConfigurations() }

dependencies {
  compileOnly(lib("jspecify"))
  testCompileOnly(lib("jspecify"))
  errorprone(lib("errorprone-core"))
  errorprone(lib("nullaway"))
  errorprone(lib("errorprone-support-contrib"))

  testImplementation(platform(lib("junit-bom")))
  testImplementation(lib("junit-jupiter"))
  testImplementation(lib("assertj"))
  testRuntimeOnly(lib("junit-platform-launcher"))
}

// maven 3.9 (via paper-api) uses the XML classes that plexus-utils 4 no longer
// ships. Tie plexus-xml to plexus-utils so it reaches only the same classpaths.
dependencies.components {
  withModule("org.codehaus.plexus:plexus-utils") {
    allVariants { withDependencies { add(lib("security-plexus-xml").get().toString()) } }
  }
}

// Include custom source sets such as dist's e2e configuration, which does not
// inherit implementation. Constraints add no new libraries; remove each once
// the upstream dependency graph carries its patched minimum.
sourceSets.configureEach {
  val targetConfiguration = implementationConfigurationName
  dependencies.constraints {
    add(targetConfiguration, lib("security-plexus-utils")) { because("CVE-2025-67030") }
    add(targetConfiguration, lib("security-jackson2-core")) {
      because("CVE-2026-89407 and CVE-2026-89425")
    }
    add(targetConfiguration, lib("security-jackson2-databind")) {
      because("CVE-2026-91776 and CVE-2026-91777")
    }
    add(targetConfiguration, lib("security-guava")) { because("CVE-2026-102554") }
  }
}

val sidecarJarOnly = providers.gradleProperty("storm.sidecarJarOnly").isPresent

tasks.withType<JavaCompile>().configureEach {
  options.release = 25
  options.encoding = "UTF-8"
  // JOML 1.10.9, pulled in by the Paper API, is a Java 1.2 class file that
  // still carries type annotations. javac's classfile lint cannot be fixed here.
  options.compilerArgs.addAll(
      listOf("-Xlint:all", "-Xlint:-processing", "-Xlint:-classfile", "-Werror", "-parameters"),
  )
  options.errorprone {
    enabled.set(!sidecarJarOnly)
    disableWarningsInGeneratedCode = true
    excludedPaths = ".*/build/generated/.*"
    error("NullAway")
    error("SystemExitOutsideMain")
    error("CatchAndPrintStackTrace")
    error("ReturnsNullCollection")
    error("MutablePublicArray")
    error("WildcardImport")
    error("RedundantOverride")
    error("RedundantThrows")
    error("UnnecessaryAnonymousClass")
    error("MultipleTopLevelClasses")
    error("StringCaseLocaleUsage")
    error("EqualsUsingHashCode")
    error("SelfAssertion")
    option("NullAway:OnlyNullMarked", "true")
    option("NullAway:JSpecifyMode", "true")
    option("NullAway:CheckOptionalEmptiness", "true")
    option("NullAway:AssertsEnabled", "true")
    option("NullAway:HandleTestAssertionLibraries", "true")
  }
}

// Every main package says whether NullAway checks it: NullMarked, or an explicit
// NullUnmarked that the root java-null-unmarked quality ratchet holds so it can only fall.
tasks.named<JavaCompile>("compileJava") {
  options.errorprone { error("RequireExplicitNullMarking") }
}

spotless {
  java {
    target("src/**/*.java")
    googleJavaFormat(version("google-java-format"))
    formatAnnotations()
    removeUnusedImports()
  }
}

pmd {
  toolVersion = version("pmd")
  isConsoleOutput = true
  ruleSets = emptyList()
  ruleSetFiles = rootProject.files("config/pmd/ruleset.xml")
}

jacoco { toolVersion = version("jacoco") }

// Generated jOOQ (storm.jooq-conventions) and copy-catalog (storm.module-conventions)
// sources are not ours to lint. Exclude their output directories rather than name
// patterns, so hand-written sources such as core's MiniCopy stay linted.
tasks.withType<Pmd>().configureEach {
  val generatedSources = layout.buildDirectory.dir("generated/sources").get().asFile
  exclude(InsideDirectory(generatedSources.resolve("jooq")))
  exclude(InsideDirectory(generatedSources.resolve("copy")))
  reports.xml.required = true
  doFirst(VerifyPmdRulesets())
  doLast(VerifyPmdReport())
}

// config/pmd/ratchet.xml holds rules that existing code still breaks. One task per
// source set writes its findings as XML for scripts/pmd-ratchet.ts, which fails when
// a (rule, file) count rises above ratchet-baseline.json. These are the only PMD
// tasks that ignore failures; the ratchet script is their gate.
val ratchetRuleset = rootProject.file("config/pmd/ratchet.xml")

if (ratchetRuleset.isFile) {
  sourceSets.configureEach {
    val sourceSet = this
    val pluginRootDir = rootProject.projectDir
    tasks.register<Pmd>("pmdRatchet${sourceSet.name.replaceFirstChar(Char::uppercaseChar)}") {
      group = "verification"
      description = "Reports ratchet.xml findings in the ${sourceSet.name} source set."
      ruleSets = emptyList()
      ruleSetFiles = rootProject.files("config/pmd/ratchet.xml")
      source = sourceSet.allJava
      classpath = sourceSet.output + sourceSet.compileClasspath
      ignoreFailures = true
      isConsoleOutput = false
      reports {
        xml.required = true
        xml.outputLocation = layout.buildDirectory.file("reports/pmd-ratchet/${sourceSet.name}.xml")
        html.required = false
      }
      val reportFile = reports.xml.outputLocation.get().asFile
      doLast(RelativizePmdReport(pluginRootDir, reportFile))
    }
  }
}

// Spotless and PMD over every source set (main, test, e2e, gametest, ...), so a
// new source set is linted without editing the lint:jvm script.
tasks.register("lint") {
  group = "verification"
  description = "Runs Spotless and PMD on every source set."
  dependsOn(tasks.named("spotlessCheck"), tasks.withType<Pmd>())
}

val noSkippedTests =
    tasks.register<NoSkippedTests>("noSkippedTests") {
      reports.from(
          layout.buildDirectory.dir("test-results/test").map { dir ->
            dir.asFileTree.matching { include("TEST-*.xml") }
          },
      )
    }

tasks.test {
  // Headless whole-match simulations run in the extended tier (each module's simulationTest),
  // not the PR unit suite.
  useJUnitPlatform { excludeTags("simulation") }
  // sqlite-jdbc loads a native library; JDK 25 warns unless native access is granted.
  jvmArgs("--enable-native-access=ALL-UNNAMED")
  maxHeapSize = "512m"
  // Each fork is its own JVM, so classes never share MockBukkit or database
  // state; half the cores keeps the largest suites from running one class at a time.
  maxParallelForks = (Runtime.getRuntime().availableProcessors() / 2).coerceAtLeast(1)
  testLogging { exceptionFormat = TestExceptionFormat.FULL }
  finalizedBy(noSkippedTests)
}

tasks.jacocoTestReport {
  dependsOn(tasks.test)
  reports {
    xml.required = true
    html.required = false
  }
}

tasks.check { dependsOn(noSkippedTests, tasks.jacocoTestReport) }

tasks.withType<AbstractArchiveTask>().configureEach {
  // Byte-identical jars for identical sources, so an unchanged plugin never
  // produces a new image digest.
  isPreserveFileTimestamps = false
  isReproducibleFileOrder = true
}

// `gradle resolveAndLockAll --write-locks` refreshes every gradle.lockfile.
tasks.register("resolveAndLockAll") {
  notCompatibleWithConfigurationCache("resolves every configuration to write lock state")
  doFirst {
    require(gradle.startParameter.isWriteDependencyLocks) { "run with --write-locks" }
  }
  doLast {
    // PMD creates its auxiliary configurations lazily when the task classpath is read.
    tasks.withType<Pmd>().toList().forEach { it.classpath?.files }
    configurations.filter { it.isCanBeResolved }.toList().forEach { it.resolve() }
  }
}
