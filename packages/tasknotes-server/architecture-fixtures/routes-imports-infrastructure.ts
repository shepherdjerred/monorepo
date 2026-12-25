// Deliberate violation of routes-take-their-dependencies.
import "../src/infrastructure/database.ts";

export const illegalRoutesImportsInfrastructure = true;
