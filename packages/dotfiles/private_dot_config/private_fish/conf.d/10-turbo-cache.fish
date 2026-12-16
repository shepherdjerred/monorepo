# Route Turborepo through toolkit's Keychain-backed ci-cache broker (no
# plaintext tokens on disk). Guard on both files existing so a fresh machine
# before `install:local` still runs node_modules/.bin/turbo directly.
if test -x ~/.local/bin/toolkit-turbo; and test -x ~/.local/bin/toolkit
    set -gx TURBO_BINARY_PATH "$HOME/.local/bin/toolkit-turbo"
end

function turbo_cache_local
    set -gx TURBO_CACHE 'local:rw'
end

function turbo_cache_remote
    set -gx TURBO_CACHE 'local:rw,remote:r'
end

function turbo_cache_remote_only
    set -gx TURBO_CACHE 'remote:r'
end
