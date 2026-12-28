import { ViewerApiError } from './api.ts';

export function needElement(id: string): ViewerElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Falta el elemento ${id} en la interfaz`);
  return element;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function messageOf(error: unknown): string {
  if (error instanceof ViewerApiError) return error.message;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return 'No se pudo completar la operación';
}
