declare namespace chrome.events {
  interface Event<T extends (...args: never[]) => unknown> {
    addListener: (
      callback: T extends (
        message: infer M,
        sender: chrome.runtime.MessageSender,
        sendResponse: (response?: infer R) => void,
      ) => void
        ? (
            message: M,
            sender: chrome.runtime.MessageSender,
            sendResponse: (response?: R) => void,
          ) => boolean | undefined
        : T,
    ) => void;
  }
}
