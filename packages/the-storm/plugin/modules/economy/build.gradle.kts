plugins { id("storm.jooq-conventions") }

tasks.test {
  inputs
      .file(rootProject.file("../server/owned/plugins/TheStorm/economy.yml"))
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
