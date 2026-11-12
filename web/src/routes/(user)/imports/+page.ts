import { getImportRuns } from '@immich/sdk';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import type { PageLoad } from './$types';

// fork: imports view
export const load = (async ({ url }) => {
  await authenticate(url);
  const [runs, $t] = await Promise.all([getImportRuns(), getFormatter()]);

  return {
    runs,
    meta: {
      title: $t('imports'),
    },
  };
}) satisfies PageLoad;
