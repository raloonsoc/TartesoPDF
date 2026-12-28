const channel = new BroadcastChannel('tarteso-render-test');

self.onmessage = (event: { readonly data: unknown }) => {
  const request = event.data;
  if (typeof request !== 'object' || request === null) return;
  if (!('id' in request) || typeof request.id !== 'number') return;
  if (!('op' in request) || typeof request.op !== 'string') return;
  if (request.op === 'close') return;
  if (request.op === 'open') {
    self.postMessage({ id: request.id, ok: true, result: { pageCount: 1 } });
    return;
  }
  if (request.op === 'render') {
    channel.postMessage({ type: 'render-start', id: request.id });
  }
};

export {};
