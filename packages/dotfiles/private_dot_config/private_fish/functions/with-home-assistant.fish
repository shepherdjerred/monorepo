function with-home-assistant --description 'Run one command with the Home Assistant credential from desktop 1Password'
    if not set -q argv[1]
        echo 'Usage: with-home-assistant <command> [args...]' >&2
        return 2
    end

    command /usr/bin/env -u OP_SERVICE_ACCOUNT_TOKEN -u OP_CONNECT_HOST -u OP_CONNECT_TOKEN -u HASS_TOKEN \
        op run --env-file "$__fish_config_dir/home-assistant.env.example" -- $argv
end
