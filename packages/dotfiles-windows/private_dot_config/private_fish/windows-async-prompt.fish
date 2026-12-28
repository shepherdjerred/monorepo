# Keep the reader editable while Starship examines the current checkout.
set -g __windows_prompt_generation 0

function __windows_prompt_next --on-event fish_postexec
    set -g __windows_prompt_generation (math $__windows_prompt_generation + 1)
end

function __windows_prompt_cleanup --on-event fish_exit
    if set -q __windows_prompt_dir
        /usr/bin/rm -f -- "$__windows_prompt_dir/left"
        /usr/bin/rmdir -- "$__windows_prompt_dir"
    end
end

function __windows_prompt_draw_placeholder --argument-names result
    set_color brblack
    printf '%s … ' (prompt_pwd)
    if test "$result" = 0
        set_color green
    else
        set_color red
    end
    printf '❯ '
    set_color normal
end

function __windows_prompt_start
    set -g __windows_prompt_active $__windows_prompt_requested
    command starship prompt $__windows_prompt_args >"$__windows_prompt_dir/left" &
    set -l pid $last_pid
    function __windows_prompt_finished --on-job-exit $pid
        functions -e __windows_prompt_finished
        set -l completed $__windows_prompt_active
        set -e __windows_prompt_active
        if test "$completed" = "$__windows_prompt_requested"
            set -g __windows_prompt_done $completed
            set -g __windows_prompt_text (string collect <"$__windows_prompt_dir/left")
            commandline -f repaint 2>/dev/null
        else
            __windows_prompt_start
        end
    end
end

function fish_prompt
    set -l results $pipestatus
    set -l result $results[-1]
    if contains -- --final-rendering $argv; or test "$TRANSIENT" = 1
        set -g TRANSIENT 0
        __windows_prompt_draw_placeholder "$result"
        return
    end

    set -l mode insert
    if contains -- "$fish_key_bindings" fish_vi_key_bindings fish_hybrid_key_bindings fish_helix_key_bindings
        set mode "$fish_bind_mode"
    end
    set -l key "$__windows_prompt_generation|$COLUMNS|$mode|$PWD"
    if test "$key" != "$__windows_prompt_requested"
        if not set -q __windows_prompt_dir
            set -l directory (/usr/bin/mktemp -d)
            or begin
                printf '❯ '
                return
            end
            set -g __windows_prompt_dir "$directory"
        end
        __starship_set_job_count
        set -g __windows_prompt_requested $key
        set -g __windows_prompt_args --terminal-width="$COLUMNS" --status="$result" --pipestatus="$results" --keymap="$mode" --cmd-duration="$CMD_DURATION" --jobs="$STARSHIP_JOBS"
        set -q __windows_prompt_active; or __windows_prompt_start
    end
    if test "$key" = "$__windows_prompt_done"; and set -q __windows_prompt_text[1]
        printf '%s' "$__windows_prompt_text"
    else if test "$key" != "$__windows_prompt_done"
        __windows_prompt_draw_placeholder "$result"
    else
        printf '❯ '
    end
end

# The managed Starship configuration has no right prompt.
function fish_right_prompt
end
