// Deliberate violation of middleware-wraps-every-request.
import "../src/routes/health.ts";

export const illegalMiddlewareImportsRoutes = true;
