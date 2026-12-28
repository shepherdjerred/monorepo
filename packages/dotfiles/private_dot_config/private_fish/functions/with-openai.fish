function with-openai --description 'Run one command with the personal OpenAI credential from desktop 1Password'
    if not set -q argv[1]
        echo 'Usage: with-openai <command> [args...]' >&2
        return 2
    end

    command /usr/bin/env -u OP_SERVICE_ACCOUNT_TOKEN -u OP_CONNECT_HOST -u OP_CONNECT_TOKEN \
        op run --env-file "$__fish_config_dir/openai.env.example" -- $argv
end
