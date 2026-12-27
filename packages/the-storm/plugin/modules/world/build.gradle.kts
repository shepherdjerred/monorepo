plugins { id("storm.jooq-conventions") }

dependencies { compileOnly(libs.bluemap.api) }

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/world.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
