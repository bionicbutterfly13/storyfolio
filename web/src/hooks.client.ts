import { isHttpError, type ApiHttpError } from '@immich/sdk';
import type { ClientInit, HandleClientError } from '@sveltejs/kit';
import { initializeAppLockDocument } from '$lib/services/app-lock';
import { initializeVaultDocument } from '$lib/services/vault.service';

const DEFAULT_MESSAGE = 'Hmm, not sure about that. Check the logs or open a ticket?';

const parseHTTPError = (httpError: ApiHttpError) => {
  const statusCode = httpError?.status || httpError?.data?.statusCode || 500;
  const message = httpError?.data?.message || (httpError?.data && String(httpError.data)) || httpError?.message;

  console.log({
    status: statusCode,
    response: httpError?.data || 'No data',
  });

  return {
    message: message || DEFAULT_MESSAGE,
    code: statusCode,
    stack: httpError?.stack,
  };
};

const parseError = (error: unknown, status: number, message: string) => {
  if (isHttpError(error)) {
    return parseHTTPError(error);
  }

  return {
    message: (error as Error)?.message || message || DEFAULT_MESSAGE,
    code: status,
  };
};

export const handleError: HandleClientError = ({ error, status, message }) => {
  const result = parseError(error, status, message);
  console.error(`[hooks.client.ts]:handleError ${result.message}`, error);
  return result;
};

// Complete the reload lock before SvelteKit starts any media/album route loader.
// fork: app lock first, so its fetch gate is in place before the vault and any route loader.
export const init: ClientInit = async () => {
  await initializeAppLockDocument();
  await initializeVaultDocument();
};
