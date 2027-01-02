plugins { id("storm.jooq-conventions") }

// Every module is reached only through the services in its app package.
dependencies {
  implementation(project(":mobs"))
  implementation(project(":npcs"))
  implementation(project(":qol"))
  implementation(project(":skylands"))
}

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/skygear.json"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
