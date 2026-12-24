import { takeGatewayWorkloadKeys } from "./gateway-workloads.ts";

/**
 * Import this first in the entry point of a process that calls models for more
 * than one workload. Later imports may already read credentials, and a mistake
 * in the workload list must stop the process before it does any work.
 */
takeGatewayWorkloadKeys();
