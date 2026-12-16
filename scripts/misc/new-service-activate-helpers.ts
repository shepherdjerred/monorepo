import {
  serviceActivationConstant,
  TAILNET_DOMAIN,
} from "@shepherdjerred/ops-model/service-scaffold/schema.ts";

export function activationConstant(name: string): string {
  return serviceActivationConstant(name);
}

export function serviceTailnetDomain(): string {
  return TAILNET_DOMAIN;
}
