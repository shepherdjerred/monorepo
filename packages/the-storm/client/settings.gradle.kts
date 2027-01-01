pluginManagement {
  repositories {
    maven("https://maven.fabricmc.net/") { content { includeGroupAndSubgroups("net.fabricmc") } }
    gradlePluginPortal()
  }
  includeBuild("../plugin/build-logic")
}

dependencyResolutionManagement {
  versionCatalogs { create("libs") { from(files("../plugin/gradle/libs.versions.toml")) } }
}

rootProject.name = "the-storm-client"

apply(from = "../plugin/gradle/build-cache.settings.gradle.kts")
