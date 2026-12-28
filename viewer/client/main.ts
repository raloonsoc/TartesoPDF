/// <reference path="./dom.d.ts" />
import { readSessionToken, ViewerApi } from './api.ts';
import { startApp } from './app.ts';

export function boot(): void {
  const token = readSessionToken(location.hash);
  if (token === undefined) {
    const status = document.getElementById('status');
    const alert = document.getElementById('alert');
    if (status !== null) {
      status.textContent = 'Falta el token de la sesión';
    }
    if (alert !== null) {
      alert.textContent =
        'Abre la dirección completa que imprimió el servidor local para iniciar una sesión.';
      alert.hidden = false;
    }
    return;
  }
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  startApp(new ViewerApi(token));
}

boot();
