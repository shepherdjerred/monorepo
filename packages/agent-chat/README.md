# Agent Chat

Agent Chat is a Rust desktop client with AppKit controls on macOS and native controls on Windows. The Windows installer supports a Win32 client and a WinUI 3 client. A Mac or Windows PC runs the agents, keeps the project files, and stores the transcript. Each live chat has its own worker. It owns the provider connection, answers, tool activity, and queue. Quitting the GUI or restarting the coordinator leaves that worker running. Another paired device can open the chat and answer a pending approval while the coordinator is available.

## Start a conversation

1. Install and sign in to at least one supported agent on the computer that owns your project. Each agent enforces its own subscription, quota, and project permissions.
2. Open Agent Chat on that computer, choose **Open project**, and select a folder. A Mac installation made with the update command connects to its per-user LaunchAgent. A standalone development bundle starts its bundled host. In **New chat**, choose the project and agent.
3. **New Git worktree** gives the chat a detached checkout of the project's current commit. For uncommitted local changes or a folder without a Git commit, select **Existing project folder**. A chat stays attached to its original working directory.
4. Send a message. Tool activity and requests for a decision appear in the conversation. Choose one of the offered actions for an approval or type an answer when the provider asks an open question. **Stop** asks the provider to cancel its turn. After a host interruption, inspect the last recorded outcome before submitting further work.

To connect from another Mac, choose **Manage hosts → Allow device pairing** on the Mac running the host. On the other Mac, choose **Connect a host** and enter the displayed HTTPS address, certificate fingerprint, and single-use code. Both computers must be able to reach the host. The host initially listens on loopback. Enabling sharing opens a second listener and preserves its port across restarts. The client pins the host certificate and stores paired credentials in Keychain.

To remove a saved connection from a client, select it in **Manage hosts** and choose **Forget this host**. The host keeps its projects and conversations. Pair again to reconnect from that client.

If macOS requires Keychain approval for a previously saved connection, **Manage hosts → Unlock saved hosts** requests access. You can open a local project while those connections are locked.

Use ⌘O to open a project, ⌘N to start a chat, and ⌘1 to focus the conversation list. In the message editor, Return sends and Shift-Return inserts a line break. Select and copy transcript text while the agent is working. Scrolling back keeps your place as new output arrives.

## Chat controls

On Windows, install **AgentChat-Setup.exe** under the account you use for your providers. Open **Agent Chat** from Start. The coordinator and each chat worker run as separate per-user scheduled tasks. While you are signed in and the PC is awake, closing the window leaves the queue and tools running. After a sign-out or reboot, review any unresolved action in **Needs You** (Ctrl+2). Windows uses Credential Manager for paired hosts. Projects and provider executables use native Windows paths.

In the WinUI window, start typing in **Message** and choose an available agent. Use **Add project** to attach a checkout. If you send without a project on a compatible host, the host creates a private working folder for that chat using the provider's configured permission defaults. The conversation header shows the reported model and permission mode when the agent provides them.

Use Ctrl+N for a new chat, Ctrl+O for a project, Ctrl+K to search history, Ctrl+F to find text in the conversation, and Ctrl+I to open the inspector. In the composer, Enter sends and Shift+Enter starts another line. Ctrl+V pastes a copied image as an attachment when one is available.

- On Mac, click the **model and effort** under the message field to choose a model or adjust its reasoning effort. Click the **current mode** to change it in the open chat. Claude Code offers permission modes such as Plan and Auto. Codex has separate collaboration and permission settings. ACP agents supply their own choices. Additional session options and **Compact Context** appear in the footer menu when available. Windows groups these controls under **Session**.
- The Mac footer shows the most-used subscription window that applies to the current model. Click its percentage to see individual limits, local reset times, and when they were checked. The host running the chat reads the allowance from its signed-in Codex, Claude Code, or Muse CLI. If a refresh fails, a known reading for the same account can appear as stale. Muse does not identify the account in its allowance response, so a failed Muse read shows usage as unavailable. The conversation's context-token count is available separately in its details.
- Expand a reasoning summary or tool result at its place in the transcript. Open the toolbar inspector for **Activity**, **Agents**, or **Plan**. It sits beside the conversation in a wide window and opens as a popover in a compact window. **Show in Conversation** returns to the event that produced an item.
- While reading an earlier message, use **Jump to Latest** to follow incoming output again. **Review Request** takes you to an outstanding approval when its controls are offscreen.
- In WinUI, you can select across messages and into the visible part of a streaming reply. Incoming text appears below the selection. Open **Code and links** to copy a code block or inspect and copy a link address.
- **Queue** holds a follow-up until the current turn finishes. You can edit or remove it before delivery. **Steer** sends input to the identified running turn when the provider supports it.
- Attach a file from the Mac, drop it on the composer, or paste an image. Uploads travel over the pinned host connection and have a 16 MiB limit per file. A workspace reference instead names a file relative to the chat's checkout on the host. Preview an attachment from the composer or the conversation.
- Use ⌘K to search the host's Agent Chat history by title or transcript text, then open a result at its matching entry. Use ⌘F to find text in the open transcript. The conversation menu provides rename, pin, archive, restore, and delete. Read positions belong to each device. Draft text and attachments belong to the chat and load when it reopens.
- A branch starts at a completed checkpoint the provider can reproduce. **Edit and Resend** and **Regenerate** branch before the selected prompt when a preceding checkpoint is available. Branches share the source checkout, so both conversations see changes to its files.

Codex and Muse support durable branching at a confirmed checkpoint. Claude Code's CLI persists a new branch after the child receives a turn, so its conversation menu omits checkpoint branching.

## Working with several agents

**Needs You** (⌘2) collects outstanding decisions and recovery requests across connected hosts. Select a request to open its chat. Writing a plan and running a command are ongoing work. A request to approve that plan or command appears in the inbox. Background commands and delegated agents can remain active after a foreground turn finishes. Expand provider-reported patches in the conversation or inspector to see what changed.

Device pairing lets a client operate a host. Linking two hosts lets managed conversations on either host discover and message active conversations on the other, across projects. In **Manage Hosts → Link Hosts**, choose **Create Invitation** on one host and **Accept Invitation** on the other. Enter the inviting address, fingerprint, and code. Check that the inviting host can reach the return address, then choose **Link Hosts**. Use **Unlink Selected Host** to revoke the link.

### Messaging from a managed session

The host provides its newly launched agents with `agent-chatctl` on PATH and a chat-scoped messaging credential. Use the address returned by the directory to contact another chat:

```sh
agent-chatctl chats list --json
agent-chatctl chat status HOST/CHAT
agent-chatctl message send HOST/CHAT 'The parser fixture is ready.' --queue --idempotency-key parser-ready-1
agent-chatctl message status MESSAGE_ID
agent-chatctl message send HOST/CHAT 'Use the updated fixture for this run.' --steer
```

Queue is the default. The first queued agent message to an idle recipient opens a one-second batching window. During a busy turn, messages can accumulate until the recipient can accept its next input. The batch preserves each sender and message, and occupies one position among human follow-ups. Reuse the same key and payload when retrying a send. An outbox receipt records acceptance by the sender's host. Check message status for recipient delivery. An explicit steer targets the observed running turn and reports a refusal when the target cannot accept it.

The scoped credential authorizes directory and messaging operations. Each provider's own filesystem and shell permission settings still govern its tools. Direct host links use pinned TLS and work independently of the GUI. Workers already running an older release acquire the CLI environment when upgraded while idle.

## Providers

| Provider           | Local program and wire protocol            |
| ------------------ | ------------------------------------------ |
| Codex              | `codex app-server`, JSON-RPC               |
| Claude Code        | `claude`, streaming JSON over standard I/O |
| Meta Muse Code     | `muse serve`, Muse session protocol        |
| Google Antigravity | `agy acp`, Agent Client Protocol           |
| Cursor             | `cursor-agent acp`, Agent Client Protocol  |
| Grok Build         | `grok agent stdio`, ACP and xAI extensions |
| Kimi Code          | `kimi acp`, Agent Client Protocol          |

The host discovers installed executables. An available executable can still require sign-in or return a plan or quota error. The provider owns sign-in. An adapter translates native events and decisions into the shared chat protocol. New chats begin with the CLI defaults or the choices made in **New Chat**. On opening a chat, the host negotiates its controls and records provider choices and confirmation events for replay. ACP clients use the configuration choices advertised by the agent. [ACP session configuration](https://agentclientprotocol.com/protocol/v1/session-config-options)

An authenticated client reads `GET /v1/usage/{provider}` on the selected host. Add `?refresh=true` to request a new observation. New workers recognize native Codex and Claude usage notifications. Clients can include `usage_revision` on the chat events request and follow the `x-agent-chat-usage-revision` response header to detect changes even while the transcript is idle. Workers retained from earlier releases support on-demand reads through the updated coordinator.

To register another local ACP agent, start the host with `--providers /absolute/path/providers.json`. Each entry specifies an executable and a literal argument vector. This example registers an ACP implementation named `my-agent`.

```json
[
  {
    "id": "my-agent",
    "name": "My agent",
    "command": "my-agent",
    "args": ["acp"]
  }
]
```

An external plugin can be written in Rust, TypeScript, or any language that can speak ACP over standard I/O. A plugin can translate another provider's protocol to ACP and ship independently of Agent Chat. The built-in Rust adapters for Codex, Claude Code, and Muse live in `crates/providers`.

## Build and run

From the repository root, install the tool versions in mise and run `bun install --frozen-lockfile`. The workspace pins Rust through the repository toolchain, declares its minimum supported version in Cargo, and commits its dependency lockfile. Run the following commands from this directory.

```sh
cargo build --locked --workspace
cargo run --locked -p agent-chat --bin agent-chat
```

For a development host with explicit project folders, run `cargo run --locked -p agent-chat-host -- --project /absolute/path/to/project`. Multiple `--project` arguments register multiple folders. On first use the host creates a private local application data directory under `agent-chat/host`. Its SQLite database, TLS identity, and worktrees survive app restarts. One coordinator owns each state directory. Each Mac worker holds a separate lock for its chat and commits directly to SQLite.

### Update while chats run

Run this from the Agent Chat workspace in the worktree you want to use.

```sh
cargo run --locked -p agent-chat-package -- update
```

The updater stages a signed app and versioned executables, checks their compatibility with installed workers, switches the per-user LaunchAgent, and opens the updated GUI. Existing workers keep their original executable, provider connection, and queued work. While the Mac is awake and the user is logged in, a chat can finish several turns with the coordinator offline. A request that needs human approval waits for a client to reconnect. The GUI reads the missing events as it reconnects. Newly started workers use the installed build.

Use the chat inspector to see its worker build and upgrade an individual eligible chat. The worker must be idle, with a resumable provider session and no outstanding queue, approval, operation, or active background task. **Stop** targets the visible turn and pauses the follow-up queue. Use **Resume queue** to continue when you are ready. A lost worker or machine restart can leave a provider action unconfirmed. Review the transcript and workspace before resending it.

On a normal quit or update, the Mac client saves the selected host and conversation, an unsaved draft, and your place in the transcript. Reopening the window returns you to the same passage while newer events remain available below. Selecting **Jump to Latest** resumes following the conversation.

The first update from an older host checks for live legacy provider processes. If the updater reports attached processes, leave the old host running until you can end those sessions safely. Their live provider pipes belong to that host. Later coordinator updates can reattach directly to independent workers.

Use `cargo run --locked -p agent-chat-package -- update --profile-root /absolute/path/to/test-profile` to exercise a separate installation. This uses its own database, LaunchAgent and release directory. Add `--project` and `--providers` to select a test workspace and provider configuration. Use `stop --profile-root /absolute/path/to/test-profile --coordinator-only` to take only its coordinator offline. Running `update` again reconnects to the workers. Use `rollback` with the same profile to return to the previous compatible installed release.

On macOS with Xcode Command Line Tools, package the GUI and host into a Finder-launchable bundle. Choose a fresh output directory.

```sh
cargo run --locked -p agent-chat-package -- macos --out artifacts/mac
open "artifacts/mac/Agent Chat.app"
```

The Mac packager targets macOS 14 or newer and signs and verifies the complete bundle. It uses ad hoc signing by default. Supply `--sign` with an Apple signing identity for a signed distribution build.

### Build and update on Windows

From this directory on a Windows x64 machine with the MSVC Rust toolchain, run the following commands in PowerShell. Use a fresh output directory for each build.

```powershell
cargo run --locked -p agent-chat-package -- windows --out artifacts\win-x64 --sign
Get-AuthenticodeSignature .\artifacts\win-x64\AgentChat-Setup.exe
Get-FileHash .\artifacts\win-x64\AgentChat-Setup.exe -Algorithm SHA256
& .\artifacts\win-x64\AgentChat-Setup.exe
```

Signing uses the repository's Windows Artifact Signing configuration. Omit `--sign` for an unsigned local development build. The packager writes the SHA-256 next to the installer. Running the new installer updates a previous install and retains the releases used by live workers. The per-user launcher for `agent-chatctl` is available on PATH in newly opened terminals. Sending as a chat uses the chat-scoped credential supplied to that agent's process.

Add `--winui` to build the Rust WinUI client and include its private Windows App Runtime in the installer. Use an isolated profile to evaluate that build. The launcher can open the Win32 client in the same release with `AgentChat.exe --classic`. Supply the same `--profile-root` when opening an isolated profile.

For clean-machine qualification, follow the fixture setup in `tests/windows/winui.ps1` on a dedicated Windows x64 test session. The harness checks the packaged XAML runtime, initial focus, scratch chat, approval, selection, and reopening the chat with its unsent draft and reading position. The script also lists the manual checks for Narrator, IME, live copy, text size, contrast, and mixed DPI.

The WinUI transcript uses a checked-in Rust projection of the native text and layout interfaces. When upgrading the Windows App SDK used by Reactor, update the metadata version and hashes in `scripts/generate-winui-text.ps1`, then run it with PowerShell 7 to regenerate the projection. Normal builds use the checked-in source.

For an isolated test installation, pass `--profile-root` with an absolute directory. Add `--project` and `--providers` to register a fixture workspace and provider configuration, and `--launch` to open its GUI. The installed `agent-chat-package.exe rollback` command restores the preceding release. Supply the same profile argument when operating on a test installation.

## Rust contributor checks

| Scope                                     | Command from this directory                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Formatting                                | `cargo fmt --all -- --check`                                                                |
| Target and test code                      | `cargo check --workspace --all-targets --locked`                                            |
| Lints                                     | `cargo clippy --workspace --all-targets --locked -- -D warnings`                            |
| Unit, integration and documentation tests | `cargo test --workspace --locked`                                                           |
| Public documentation                      | `bun run docs`                                                                              |
| Dependency policy                         | `mise exec github:EmbarkStudios/cargo-deny -- cargo-deny check advisories licenses sources` |

The workspace uses edition 2024, resolver 3, and inherited lints. The core and protocol crates require public documentation. Keep typed errors at the protocol boundary, attach context to process and filesystem errors, and keep platform I/O outside the replay reducer. An approval must preserve the provider's offered choices. A retried command must retain its original ID. Add a transcript fixture when changing an adapter's framing or event mapping. These conventions make cross-device replay and provider changes independently testable. [Cargo workspaces](https://doc.rust-lang.org/cargo/reference/workspaces.html) · [Clippy configuration](https://doc.rust-lang.org/clippy/configuration.html) · [Rust API Guidelines](https://rust-lang.github.io/api-guidelines/checklist.html).

The ordinary test suite uses scripted peers. For an explicit live check, set `AGENT_CHAT_TEST_PROVIDER` to a provider ID and run `cargo test --locked -p agent-chat-providers --test live -- --ignored --exact signed_in_conversation`. This submits a short prompt using the host's existing provider login.

On a Mac, `cargo test --workspace --locked` also runs the window, conversation editor, and form tests on the process main thread with real AppKit controls. Their host data is local to the test. To save light and dark window images for inspection, run `mkdir -p artifacts/screenshots` and `cargo test --locked --test macos_native -- --screenshots artifacts/screenshots`.

The host integration tests kill isolated processes to check that the queue advances with the coordinator offline and that losing one worker preserves other conversations. To exercise the installed update and rollback path in the logged-in Mac user's launchd domain, build a bundle as above and run the following commands. Each test creates its own profile and registers a scripted local ACP provider.

```sh
cargo build --locked -p agent-chat-package -p agent-chatctl
AGENT_CHAT_TEST_CTL="$PWD/target/debug/agent-chatctl" \
  cargo test --locked -p agent-chat-host --test https two_linked_hosts -- --ignored
AGENT_CHAT_TEST_PACKAGE="$PWD/target/debug/agent-chat-package" \
AGENT_CHAT_TEST_BUNDLE="$PWD/artifacts/mac/Agent Chat.app" \
  cargo test --locked -p agent-chat-host --test https two_packaged_updates -- --ignored
AGENT_CHAT_UPDATE_TEST_BUNDLE="$PWD/artifacts/mac/Agent Chat.app" \
  cargo test --locked -p agent-chat-package -- --ignored
```

On Windows, run the corresponding packaged tests in the signed-in desktop session. Use an unsigned QA installer for these tests so the fixture can assign distinct release IDs. Both tests use their own temporary profiles.

```powershell
cargo run --locked -p agent-chat-package -- windows --out artifacts\win-qa
cargo build --locked -p agent-chat-package -p agent-chatctl
$env:AGENT_CHAT_TEST_BUNDLE = (Resolve-Path .\artifacts\win-qa\AgentChat-Setup.exe).Path
$env:AGENT_CHAT_TEST_PACKAGE = (Resolve-Path .\target\debug\agent-chat-package.exe).Path
$env:AGENT_CHAT_TEST_CTL = (Resolve-Path .\target\debug\agent-chatctl.exe).Path
cargo test --locked -p agent-chat-host --test https -- --include-ignored
cargo test --locked -p agent-chat-package windows_failed_update -- --ignored
```

## Source map

- `src/macos` implements AppKit controllers, menus, sheets, and text views. Rust calls the system frameworks through objc2.
- `src/windows` implements the Win32 window, Rich Edit transcript and composer, common dialogs, clipboard integration, and native accessibility labels.
- `src/winui` implements the WinUI 3 window, reading and composer controls, and Windows interaction. It uses the same Rust client library.
- `crates/client` owns the connection worker, typed intents and updates, pinned TLS transport, and platform credential storage. A separate cursor reader follows the selected chat while the worker delivers commands. Other native frontends can consume this crate directly.
- `crates/ctl` builds the agent-facing `agent-chatctl` directory and messaging commands.
- `crates/core` defines chat events, identifiers, and deterministic transcript replay.
- `crates/protocol` defines the versioned client/host request, receipt, event, and error types.
- `crates/host` owns HTTPS pairing, project registration, Git worktrees, SQLite transactions, and session supervision. The event log, FTS5 search index, queue, draft, and chat-scoped file bindings live on the project host.
- `crates/providers` owns subprocesses, protocol handshakes, streamed messages, approvals, and cancellation.
- `crates/package` builds native artifacts and bundles the desktop host.
