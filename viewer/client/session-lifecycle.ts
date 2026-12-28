import type { DocumentSession } from './document-session.ts';

export function bindSessionLifecycle(session: DocumentSession): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') session.resume();
  });
  window.addEventListener('focus', () => {
    session.resume();
  });
  window.addEventListener('pagehide', () => {
    session.pause();
  });
  window.addEventListener('pageshow', () => {
    session.resume();
  });
}
