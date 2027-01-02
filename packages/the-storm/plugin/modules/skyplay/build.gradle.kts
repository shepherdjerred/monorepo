plugins { id("storm.jooq-conventions") }

// Every module is reached only through the services in its app package.
dependencies {
  implementation(project(":qol"))
  implementation(project(":shards"))
  implementation(project(":skygear"))
  implementation(project(":skylands"))
  implementation(project(":spells"))
}

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/skyplay.json"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
