plugins { id("storm.module-conventions") }

tasks.processTestResources {
  from(rootProject.file("../contracts/storm-account-login-vector.json")) { into("contracts") }
}
