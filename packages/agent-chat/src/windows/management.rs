use super::{
    dialog::{self, Field, Form},
    id::*,
    native, *,
};
impl App {
    pub(super) fn confirm(&self, title: &str, body: &str) -> bool {
        native::alert(
            self.w.hwnd,
            title,
            body,
            MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2,
        ) == IDYES
    }
    pub(super) fn display(&self, title: &str, value: &str) {
        Form::new(
            title,
            "Done",
            vec![("Details", Field::Display(value.into()))],
        )
        .show(self.w.hwnd);
    }
    pub(super) fn open_project(&mut self) -> Result<(), String> {
        if let Some(p) = dialog::pick(self.w.hwnd, true)? {
            self.dispatch(Intent::Register(p.to_string_lossy().into_owned()));
        }
        Ok(())
    }
    pub(super) fn new_chat(&mut self) -> Result<(), String> {
        let Some(host) = self.state.host.as_ref() else {
            return self.open_project();
        };
        if host.projects.is_empty() {
            if self.state.local {
                return self.open_project();
            }
            return Err("Open a project on the connected host first.".into());
        }
        let providers: Vec<_> = host.providers.iter().filter(|p| p.available).collect();
        if providers.is_empty() {
            return Err("No agent executable is available on this host.".into());
        }
        let fields = vec![
            (
                "Project",
                Field::Choice(host.projects.iter().map(|p| p.name.clone()).collect(), 0),
            ),
            (
                "Agent",
                Field::Choice(providers.iter().map(|p| p.name.clone()).collect(), 0),
            ),
            ("Title", Field::Text(String::new())),
            (
                "Workspace",
                Field::Choice(
                    vec![
                        "New Git worktree".into(),
                        "Existing project directory".into(),
                    ],
                    0,
                ),
            ),
            (
                "Model",
                Field::DependentChoice {
                    source: 1,
                    options: providers.iter().map(|p| p.models.clone()).collect(),
                },
            ),
            (
                "Mode",
                Field::DependentChoice {
                    source: 1,
                    options: providers.iter().map(|p| p.modes.clone()).collect(),
                },
            ),
        ];
        if let Some(v) = Form::new("New Chat", "Create", fields).show(self.w.hwnd) {
            let project = &host.projects[v.index[0].unwrap_or(0)];
            let agent = providers[v.index[1].unwrap_or(0)];
            let title = if v.text[2].trim().is_empty() {
                format!("{} · {}", project.name, agent.name)
            } else {
                v.text[2].trim().into()
            };
            self.inbox = false;
            self.dispatch(Intent::Create(CreateChat {
                command_id: CommandId::new(),
                project_id: project.id.clone(),
                provider_id: agent.id.clone(),
                title,
                workspace: if v.index[3] == Some(1) {
                    WorkspaceMode::Existing
                } else {
                    WorkspaceMode::Worktree
                },
                model: v.index[4]
                    .and_then(|i| i.checked_sub(1))
                    .and_then(|i| agent.models.get(i))
                    .cloned(),
                mode: v.index[5]
                    .and_then(|i| i.checked_sub(1))
                    .and_then(|i| agent.modes.get(i))
                    .cloned(),
            }));
        }
        Ok(())
    }
    pub(super) fn manage_hosts(&mut self) {
        let mut choices = vec![
            ("Connect to a host…", 0),
            ("Open project on this PC…", 1),
            ("Reconnect", 2),
        ];
        if self.state.hosts_locked {
            choices.push(("Unlock saved hosts…", 3));
        }
        if self.state.online && self.state.local {
            choices.extend([
                ("Pair a device with this PC…", 4),
                ("Link or unlink agent hosts…", 5),
            ]);
        }
        if self.state.index.is_some() && !self.state.local {
            choices.push(("Forget this host…", 6));
        }
        let labels = choices
            .iter()
            .map(|(s, _)| (*s).to_owned())
            .collect::<Vec<_>>();
        if let Some(i) = native::palette(&self.w, HOSTS, &labels) {
            match choices[i].1 {
                0 => self.pair(),
                1 => {
                    if let Err(e) = self.open_project() {
                        self.state.notice = e;
                    }
                }
                2 => self.dispatch(Intent::Reconnect),
                3 => self.dispatch(Intent::UnlockHosts),
                4 => self.dispatch(Intent::Share),
                5 => self.dispatch(Intent::LinkedHosts),
                6 => {
                    if let Some(index) = self.state.index
                        && self.confirm("Forget Host", "Remove this saved device connection?")
                    {
                        self.dispatch(Intent::Forget(index));
                    }
                }
                _ => {}
            }
        }
    }
    pub(super) fn pair(&mut self) {
        if let Some(v) = Form::new(
            "Connect to a Host",
            "Pair Device",
            vec![
                ("HTTPS address", Field::Text(String::new())),
                (
                    "SHA-256 certificate fingerprint",
                    Field::Text(String::new()),
                ),
                ("One-time device code", Field::Secret),
            ],
        )
        .show(self.w.hwnd)
        {
            self.dispatch(Intent::Pair {
                addr: v.text[0].trim().into(),
                pin: v.text[1].trim().into(),
                code: v.text[2].trim().into(),
            });
        }
    }
    pub(super) fn links(&mut self, peers: &[LinkedHost]) {
        let mut actions = vec![
            "Invite another host…".into(),
            "Accept a host invitation…".into(),
        ];
        actions.extend(
            peers
                .iter()
                .map(|p| format!("Unlink {} ({})…", p.name, p.url)),
        );
        if let Some(v) = Form::new(
            "Linked Agent Hosts",
            "Continue",
            vec![("Host-to-host messaging", Field::Choice(actions, 0))],
        )
        .show(self.w.hwnd)
        {
            match v.index[0] {
                Some(0) => self.dispatch(Intent::InviteHost),
                Some(1) => self.dispatch(Intent::PrepareLink),
                Some(i) => {
                    let p = &peers[i - 2];
                    if self.confirm(
                        "Unlink Host",
                        &format!("Remove the agent messaging link with {}?", p.name),
                    ) {
                        self.dispatch(Intent::UnlinkHost(p.id.clone()));
                    }
                }
                None => {}
            }
        }
    }
    pub(super) fn invite(&self, invite: &LinkInvite, url: &str) {
        self.display("Invite an Agent Host",&format!("HTTPS address\r\n{url}\r\n\r\nSHA-256 certificate fingerprint\r\n{}\r\n\r\nOne-time host invitation code\r\n{}",invite.certificate_sha256,invite.code));
    }
    pub(super) fn accept_invite(&mut self, url: &str) {
        if let Some(v) = Form::new(
            "Link an Agent Host",
            "Link Hosts",
            vec![
                ("Inviting host HTTPS address", Field::Text(String::new())),
                (
                    "Inviting host SHA-256 fingerprint",
                    Field::Text(String::new()),
                ),
                ("One-time host invitation code", Field::Secret),
                ("This PC’s reachable HTTPS address", Field::Text(url.into())),
            ],
        )
        .show(self.w.hwnd)
        {
            self.dispatch(Intent::LinkHost(LinkPeer {
                url: v.text[0].trim().into(),
                certificate_sha256: v.text[1].trim().into(),
                code: v.text[2].trim().into(),
                return_url: v.text[3].trim().into(),
            }));
        }
    }
    pub(super) fn preview(&mut self, file: &AttachmentRef, bytes: &[u8]) -> Result<(), String> {
        use std::io::Write;
        if file.mime == "text/plain" {
            self.display(
                &file.name,
                std::str::from_utf8(bytes).map_err(|e| e.to_string())?,
            );
            return Ok(());
        }
        let ext = match file.mime.as_str() {
            "image/png" => ".png",
            "image/jpeg" => ".jpg",
            "image/gif" => ".gif",
            "image/webp" => ".webp",
            "application/pdf" => ".pdf",
            _ => return Err("No preview is available for this file type.".into()),
        };
        if self.preview.is_none() {
            self.preview = Some(tempfile::tempdir().map_err(|e| e.to_string())?);
        }
        let dir = self
            .preview
            .as_ref()
            .ok_or("Preview directory unavailable.")?;
        let mut f = tempfile::Builder::new()
            .prefix("attachment-")
            .suffix(ext)
            .tempfile_in(dir.path())
            .map_err(|e| e.to_string())?;
        f.write_all(bytes).map_err(|e| e.to_string())?;
        let (_, path) = f.keep().map_err(|e| e.to_string())?;
        native::open_preview(self.w.hwnd, &path)
    }
}
