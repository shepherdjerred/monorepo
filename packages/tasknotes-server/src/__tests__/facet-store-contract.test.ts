import { InMemoryFacetStore } from "../v1/stores/in-memory-store.ts";
import { describeFacetStoreContract } from "./contract/facet-store-contract.ts";

describeFacetStoreContract(
  "InMemoryFacetStore",
  () => new InMemoryFacetStore(),
);
