plugins { id("storm.jooq-conventions") }

dependencies {
  implementation(project(":qol"))
  compileOnly(libs.bluemap.api)
}

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/skytravel.json"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
