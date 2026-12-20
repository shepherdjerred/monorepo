#!/bin/bash
set -euo pipefail

# Export this machine's inventory for comparison with the managed Brewfile.
exec brew bundle dump --file=-
