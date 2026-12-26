import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * Delivery declares no layer boundaries yet; `check-architecture` enforces the
 * universal `no-circular` rule over `src/` and the owner below. Operation
 * modules type `this` as `DeliveryContext` (infrastructure/delivery-context.ts)
 * rather than the assembled `Delivery` class, which imports every operation.
 */
export default defineArchitecture({
  owners: [
    {
      name: "delivery-class-at-composition-roots",
      comment:
        "Take DeliveryContext (infrastructure/delivery-context.ts). Only the server, test support and forum seed data use the assembled Delivery class, which imports every operation.",
      module: "infrastructure/delivery",
      allowedFrom: ["server", "testing", "infrastructure/forum/fixtures"],
      tests: "exempt",
    },
  ],
});
