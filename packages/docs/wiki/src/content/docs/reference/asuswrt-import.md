---
title: AsusWRT import options
description: Import-script modes for existing router configuration and forwards that apply creates.
---

The [router import script](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/asuswrt/import.sh)
adopts existing device configuration into OpenTofu state.

## Modes

| Argument                      | Behavior                                                                                                                | Requirement                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| None                          | Import existing configuration. Skip Mario Kart and Storm forwards that apply creates when they are missing from state.  | Use before those rules exist on the router. |
| `--mario-kart-forwards-exist` | Also adopt the Arcade HTTP and HTTPS forwards when missing from state.                                                  | Both rules already exist on the router.     |
| `--storm-forwards-exist`      | Also adopt the Java 25565 forward and the Bedrock signaling, default-port, and WebRTC forwards when missing from state. | Those rules already exist on the router.    |

## Common behavior

| Condition                    | Result                                              |
| ---------------------------- | --------------------------------------------------- |
| Resource is already in state | Skip its import.                                    |
| State listing fails          | Stop before importing.                              |
| An import fails              | Stop; earlier successful imports remain in state.   |
| Unknown argument             | Reject the invocation. Known flags may be combined. |

## Related

- [Apply the router stack](/how-to/apply-the-asuswrt-stack/)
- [Cut over Mario Kart to direct HTTPS](/how-to/cut-over-mario-kart-direct-ingress/)
