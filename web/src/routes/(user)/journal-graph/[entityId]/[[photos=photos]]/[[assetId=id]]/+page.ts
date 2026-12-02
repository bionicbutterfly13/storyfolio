import { journalGraphManager } from '$lib/managers/journal-graph-manager.svelte';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import { loadEntityView } from '$lib/utils/journal-graph';
import type { PageLoad } from './$types';

// fork: journal graph - the entity view. Its load reads only the entity id and `?with=`, so opening a page in the
// viewer (/photos/<assetId>) keeps the entity and the list; when the user has no graph (GET journal-graph/status,
// asked once) nothing else is asked.
export const load = (async ({ params, url }) => {
  await authenticate(url);
  const $t = await getFormatter();

  const enabled = await journalGraphManager.ensure();
  const { entity, withEntity, withMissing } = await loadEntityView(
    { entityId: params.entityId, withId: url.searchParams.get('with'), enabled },
    $t('errors.something_went_wrong'),
  );

  return {
    entity,
    withEntity,
    withMissing,
    meta: {
      // a neutral title: the browser history must not keep a private name after a sign-out
      title: $t('journal_graph'),
    },
  };
}) satisfies PageLoad;
