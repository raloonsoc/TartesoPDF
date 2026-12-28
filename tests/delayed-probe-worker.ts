function delayOf(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) return 0;
  if (!('delayMs' in payload) || typeof payload.delayMs !== 'number') return 0;
  if (!Number.isFinite(payload.delayMs) || payload.delayMs < 0) return 0;
  return payload.delayMs;
}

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
    setTimeout(() => {
      self.postMessage({
        id: request.id,
        ok: true,
        result: {
          width: 1,
          height: 1,
          widthPoints: 1,
          heightPoints: 1,
          cropBox: { left: 0, bottom: 0, right: 1, top: 1 },
          rotation: 0,
          userUnit: 1,
          pixels: new Uint8ClampedArray(4),
          renderMs: 1,
          partial: false,
          problemCount: 0,
        },
      });
    }, 150);
    return;
  }
  const delayMs = delayOf('payload' in request ? request.payload : undefined);
  const respond = (): void => {
    self.postMessage({ id: request.id, ok: true, result: { delayMs } });
  };
  if (delayMs > 0) setTimeout(respond, delayMs);
  else respond();
};

export {};
