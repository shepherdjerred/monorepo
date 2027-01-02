plugins { `kotlin-dsl` }

// The client and plugin can compile this included build at the same time.
// Keep their generated accessors, Kotlin classes and JARs in separate trees.
val owner = gradle.parent?.rootProject?.name ?: name

layout.buildDirectory.set(layout.projectDirectory.dir("build/$owner"))

kotlin { compilerOptions { allWarningsAsErrors = true } }

dependencies {
  implementation(plugin(libs.plugins.errorprone))
  implementation(plugin(libs.plugins.spotless))
  implementation(plugin(libs.plugins.shadow))
  implementation(plugin(libs.plugins.run.paper))
  // jOOQ codegen runs in-process: Flyway migrates a scratch SQLite file, then
  // jOOQ reads its real schema. No DDL interpretation, so generated types match
  // what SQLite actually stores.
  implementation(libs.jooq.codegen)
  implementation(libs.flyway.core)
  implementation(libs.sqlite.jdbc)
  implementation(libs.jackson.yaml)
  implementation(libs.jackson.databind)
}

fun plugin(provider: Provider<PluginDependency>): Provider<String> = provider.map {
  "${it.pluginId}:${it.pluginId}.gradle.plugin:${it.version.requiredVersion}"
}
