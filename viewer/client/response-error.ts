export async function responseError(response: Response): Promise<Error> {
  let message = `El servidor respondió con ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string' &&
      body.error.length > 0
    ) {
      message = body.error;
    }
  } catch {
    return new Error(message);
  }
  return new Error(message);
}
