import { getImportRun } from '@immich/sdk';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import type { PageLoad } from './$types';

// fork: imports view - one run; the asset viewer opens on top of it (/imports/<id>/photos/<assetId>)
export const load = (async ({ url, params }) => {
  await authenticate(url);
  const [run, $t] = await Promise.all([getImportRun({ id: params.runId }), getFormatter()]);

  return {
    run,
    meta: {
      title: run.title ?? run.name ?? $t('imports'),
    },
  };
}) satisfies PageLoad;
