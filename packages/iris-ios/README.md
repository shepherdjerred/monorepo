# Iris for iPhone

Iris opens the deployed tailnet client in a persistent WebKit view on iOS 18 and
newer. Connect Tailscale before opening the app or using Share to Iris. Only
the main Iris page can use the versioned native bridge for haptics and push.
External links, including Vault on port 8445, open outside the web view.

## Development

Open `Iris.xcodeproj` in Xcode and select the shared `Iris` scheme. The project
and plists are generated from `project.yml`. Run `bun run ios:generate` from
this package after changing sources or project settings and commit the generated
files with the spec.

- `bun run ios:build` builds the app, extension and tests without signing.
- `bun run lint` and `bun run format:swift:check` run the Swift checks.
- Use Product → Test on an iPhone simulator for the Swift Testing and UI tests.
  The UI tests load synthetic content without Tailscale. Debug simulator builds
  also accept `--iris-fixture-port <port>` for a loopback Iris daemon.

## Sharing and push

Share to Iris reads selected text, a web link or files, then sends a multipart
request directly to the daemon. Choose a new chat, Home or a topic. When the
chat is active, **Steer now** confirms delivery into its current reply. The
picker refreshes if the active stream changed. The extension accepts 50 MiB
per file, 100 MiB total and 1 MiB of text. Keep the sheet open while sending.
Retries of the same content reuse the request ID.

Enable notifications in Iris settings. iOS requests permission on opt-in.
The app registers the device token with the daemon using a per-installation
UUID. The signing key stays on the server. Debug builds use the APNs sandbox.
Release and TestFlight builds use production APNs. Verify a test notification,
approval tap and share from Photos on a signed phone connected to the tailnet.

## Voice, Live Activities, and Apple Watch

**Send to Iris** exposes a voice draft to Siri AI and Shortcuts. Dictation opens
an editable draft and only sends on explicit confirmation. In Shortcuts, pass
the result of **Dictate Text** to **Review Iris Draft**. Assign that
shortcut to Vocal Shortcuts or the Action Button. For Siri AI custom commands,
use iOS 27.3 or later with a development-signed or internal TestFlight build.

In a chat, choose **Follow on Lock Screen** while a run is active. The daemon
sends ActivityKit updates when the app is in the background. The Lock Screen,
Dynamic Island, and paired Watch Smart Stack receive status without chat text.
The attachment menu offers document scanning on devices that support it.

The companion Watch app uses the paired iPhone’s Tailscale connection for
**Ask Iris**, **Check Status**, and **Continue on iPhone**. It shows the result
for the submitted request. A disconnected Watch keeps the draft for manual
retry. Approval review opens on the phone.

## Xcode Cloud

Use the project at `packages/iris-ios/Iris.xcodeproj` with the shared `Iris`
scheme and automatic signing for the app, Share extension, Live Activity
extension, and Watch companion. Use Xcode 27.3 or later for the Siri tool. The
post-clone script regenerates the project using the repository's pinned XcodeGen
version. The pre-build script writes the workflow build number for the app and
embedded targets through `Version.xcconfig`. The workflow tests on iPhone Simulator, archives Release
and distributes only to the designated internal TestFlight group. Configure
manual runs and changes to this package on `main` as start conditions.
