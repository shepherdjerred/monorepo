import { defineArchitecture } from "@shepherdjerred/architecture";

// Runtime import cycles under src/, and who may reach the in-memory repository.
export default defineArchitecture({
  owners: [
    {
      name: "memory-repository-is-for-fixtures",
      comment:
        "The in-memory repository loses every run on restart. Only the fixture seeds may import it.",
      module: "store/repository-memory",
      allowedFrom: ["fixtures", "fixtures-rich"],
      tests: "exempt",
    },
    {
      name: "fixtures-are-for-the-fixture-server",
      comment:
        "The seeds build an in-memory repository, so product code must not import them.",
      module: "fixtures",
      allowedFrom: ["fixture-server", "fixtures-rich"],
      tests: "exempt",
    },
    {
      name: "rich-fixtures-are-for-tests",
      comment:
        "The seeds build an in-memory repository, so product code must not import them.",
      module: "fixtures-rich",
      tests: "exempt",
    },
  ],
});
