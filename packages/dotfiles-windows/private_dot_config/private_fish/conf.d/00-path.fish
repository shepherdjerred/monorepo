# Runs before plugin conf.d files. Non-login shells started from Windows
# (`fish -i`) inherit only the Windows PATH, so put the MSYS2 tools first and
# keep ~/.local/share/agent-bin ahead of ~/.local/bin for child processes.
fish_add_path /usr/bin ~/.local/share/agent-bin ~/.local/bin ~/.local/share/toolkit/shims (/usr/bin/cygpath -u "$LOCALAPPDATA/mise/shims")
