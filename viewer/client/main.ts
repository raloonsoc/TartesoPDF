/// <reference path="./dom.d.ts" />
import { readSessionToken, ViewerApi } from './api.ts';
import { startApp } from './app.ts';
import { needElement } from './dom.ts';

export function boot(): void {
  const token = readSessionToken(location.hash);
  if (token === undefined) {
    needElement('welcome-status').textContent = 'Falta el token de la sesión';
    needElement('alert-text').textContent =
      'Abre la dirección completa que imprimió el servidor local para iniciar una sesión.';
    needElement('alert').hidden = false;
    return;
  }
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  startApp(new ViewerApi(token));
}

boot();
