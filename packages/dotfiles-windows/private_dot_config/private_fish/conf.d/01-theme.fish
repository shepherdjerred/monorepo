# Catppuccin latte/mocha from Windows AppsUseLightTheme. Color strings match
# packages/dotfiles/bin/executable_sync-theme.sh.tmpl. 0 is dark (mocha).
# Runs from conf.d and from `fish --no-config`, so call MSYS tools by path.

function __windows_theme_rewrite_line --argument-names path regex replacement
    test -f $path
    or return 0
    set -l updated
    set -l changed 0
    while read -l line
        if string match --quiet --regex -- $regex $line
            if test "$line" != "$replacement"
                set changed 1
            end
            set -a updated $replacement
        else
            set -a updated $line
        end
    end <$path
    if test $changed -eq 1
        printf '%s\n' $updated >$path
    end
end

set -l light (/usr/bin/od -An -tu4 /proc/registry/HKEY_CURRENT_USER/Software/Microsoft/Windows/CurrentVersion/Themes/Personalize/AppsUseLightTheme | string trim)
set -l read_status $status
if test $read_status -ne 0
    echo "01-theme: failed to read AppsUseLightTheme" >&2
    functions -e __windows_theme_rewrite_line
    return 1
end

set -l flavor latte
set -l mode light
if test "$light" = 0
    set flavor mocha
    set mode dark
end

__windows_theme_rewrite_line ~/.config/starship.toml '^palette = "catppuccin_(latte|frappe|macchiato|mocha)"' "palette = \"catppuccin_$flavor\""
# Starship's 500ms default drops git status in this monorepo. The scan
# finishes in a little over 500ms here, so give it two seconds. The Mac
# config keeps the default.
set -l starship_config ~/.config/starship.toml
if test -f $starship_config
    and not string match --quiet --regex -- '^command_timeout = ' <$starship_config
    set -l starship_lines "command_timeout = 2000"
    while read -l line
        set -a starship_lines "$line"
    end <$starship_config
    printf '%s\n' $starship_lines >$starship_config
end
__windows_theme_rewrite_line ~/.config/atuin/config.toml '^name = "catppuccin-(latte|frappe|macchiato|mocha)"' "name = \"catppuccin-$flavor\""
__windows_theme_rewrite_line ~/.config/btop/btop.conf '^color_theme = "catppuccin_(latte|frappe|macchiato|mocha)"' "color_theme = \"catppuccin_$flavor\""
functions -e __windows_theme_rewrite_line

# Recheck after a theme switch or a settings edit. An unchanged login does
# not need to start PowerShell to parse the same JSON again.
set -l muse_settings ~/.config/muse/settings.json
set -l muse_theme_stamp ~/.config/muse/.windows-theme
set -l muse_theme "catppuccin-$flavor"
if test -f "$muse_settings"; and begin
        not test -f "$muse_theme_stamp"
        or test "$muse_settings" -nt "$muse_theme_stamp"
        or not string match --quiet -- "$muse_theme" <"$muse_theme_stamp"
    end
    pwsh.exe -NoLogo -NoProfile -File (/usr/bin/cygpath -w ~/.local/share/agent-bin/sync-muse-theme.ps1) "catppuccin-$flavor"
    or return 1
    printf '%s\n' "$muse_theme" >"$muse_theme_stamp"
    or return 1
end

set -l ov_dir ~/.config/ov
if test -d $ov_dir
    # MSYS ln copies the target, and it rewrites /c arguments passed to cmd.
    # //c survives that rewrite. PowerShell New-Item asks for elevation.
    set -l ov_target "config-$flavor.yaml"
    set -l current ""
    if test -L $ov_dir/config.yaml
        set current (/usr/bin/readlink $ov_dir/config.yaml)
    end
    if not string match --quiet -- "*$ov_target" $current
        set -l link_win (/usr/bin/cygpath -w $ov_dir/config.yaml)
        set -l target_win (/usr/bin/cygpath -w $ov_dir/$ov_target)
        /usr/bin/rm -f $ov_dir/config.yaml
        cmd.exe //c mklink $link_win $target_win >/dev/null
        or begin
            echo "01-theme: failed to link ov config" >&2
            return 1
        end
    end
end

if test $mode = light
    set -gx FZF_DEFAULT_OPTS "--color=bg+:ccd0da,bg:eff1f5,spinner:dc8a78,hl:d20f39,fg:4c4f69,header:d20f39,info:8839ef,pointer:dc8a78,marker:7287fd,fg+:4c4f69,prompt:8839ef,hl+:d20f39,selected-bg:bcc0cc"
    set -gx DFT_BACKGROUND light
    set -gx JQ_COLORS "0;90:0;31:0;32:0;33:0;32:0;34:0;34:1;35"
else
    set -gx FZF_DEFAULT_OPTS "--color=bg+:313244,bg:1e1e2e,spinner:f5e0dc,hl:f38ba8,fg:cdd6f4,header:f38ba8,info:cba6f7,pointer:f5e0dc,marker:b4befe,fg+:cdd6f4,prompt:cba6f7,hl+:f38ba8,selected-bg:45475a"
    set -gx DFT_BACKGROUND dark
    set -gx JQ_COLORS "2;37:0;31:0;32:0;33:0;32:0;34:0;34:1;35"
end

if not command -q vivid
    echo "01-theme: vivid is not on PATH" >&2
    return 1
end
set -gx LS_COLORS (vivid generate catppuccin-$flavor)
or begin
    echo "01-theme: vivid generate failed" >&2
    return 1
end
