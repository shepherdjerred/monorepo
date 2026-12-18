import { defineArchitecture } from "@shepherdjerred/architecture";

/**
 * Delivery declares no layer boundaries yet; `check-architecture` still
 * enforces the universal `no-circular` rule over `src/`. Operation modules
 * type `this` as `DeliveryContext` (infrastructure/delivery-context.ts) rather
 * than the assembled `Delivery` class, which imports every operation.
 */
export default defineArchitecture({});
