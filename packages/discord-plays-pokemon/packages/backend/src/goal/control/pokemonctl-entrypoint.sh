#!/bin/sh
set -eu
exec bun /app/packages/discord-plays-pokemon/packages/backend/src/goal/control/pokemonctl.ts "$@"
