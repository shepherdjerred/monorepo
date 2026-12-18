// ktfmt for every Kotlin Gradle script and build-logic Kotlin source under a build root.
// Apply once per build root (the plugin root and the client); subprojects stay covered
// because the targets are globs from the root project directory.
plugins { id("com.diffplug.spotless") }

val ktfmtVersion =
    the<VersionCatalogsExtension>().named("libs").findVersion("ktfmt").get().requiredVersion

spotless {
  kotlinGradle {
    target("**/*.gradle.kts")
    targetExclude("**/build/**", "**/.gradle/**")
    ktfmt(ktfmtVersion)
  }
  if (file("build-logic/src").isDirectory) {
    kotlin {
      target("build-logic/src/**/*.kt")
      ktfmt(ktfmtVersion)
    }
  }
}
