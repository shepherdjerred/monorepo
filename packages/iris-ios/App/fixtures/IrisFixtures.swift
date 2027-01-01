#if DEBUG && targetEnvironment(simulator)
    import Foundation

    @MainActor
    enum IrisFixtures {
        static let shareEditor: ShareEditor = {
            let editor = ShareEditor { _ in
                ShareDraft()
            } finish: {
            }
            editor.loading = false
            editor.draft.destination = "topic-example"
            editor.draft.text = "Can you compare this route to the one we picked yesterday?"
            editor.draft.files = [
                SharedFile(
                    url: URL(filePath: "/guide.pdf"), name: "Trail guide.pdf",
                    mediaType: "application/pdf", bytes: 527812)
            ]
            editor.sessions = [
                Destination(id: "home", title: "Home", activeStreamId: nil),
                Destination(id: "topic-example", title: "Weekend hike", activeStreamId: "stream"),
            ]
            return editor
        }()

        static let browserHTML = """
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <style>body{font:17px system-ui;padding:80px 16px}button{font:inherit}</style>
            <h1>Iris</h1><button>Connecting</button>
            <script>
              const iris = window.webkit.messageHandlers.iris;
              iris.postMessage({version:1, type:'ready'}).then(() => {
                document.querySelector('button').textContent = 'Send sample';
              });
              document.querySelector('button').onclick = async function () {
                await iris.postMessage({version:1, type:'haptic', kind:'light'});
                this.textContent = 'Sent';
              };
            </script>
            """
    }
#endif
