const RENDER_DELAY_MS = 10_500;

const originalPostMessage = self.postMessage.bind(self);

self.postMessage = (message: unknown) => {
  const isRender =
    typeof message === 'object' &&
    message !== null &&
    'ok' in message &&
    message.ok === true &&
    'result' in message &&
    typeof message.result === 'object' &&
    message.result !== null &&
    'pixels' in message.result;
  if (!isRender) {
    originalPostMessage(message);
    return;
  }
  setTimeout(() => originalPostMessage(message), RENDER_DELAY_MS);
};

export {};
