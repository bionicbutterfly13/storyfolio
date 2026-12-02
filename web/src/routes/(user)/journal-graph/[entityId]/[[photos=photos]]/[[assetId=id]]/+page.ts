import { journalGraphManager } from '$lib/managers/journal-graph-manager.svelte';
import { authenticate } from '$lib/utils/auth';
import { getFormatter } from '$lib/utils/i18n';
import { entityLabel, loadEntityView } from '$lib/utils/journal-graph';
import type { PageLoad } from './$types';

// fork: journal graph - the entity view. Its load reads only the entity id and `?with=`, so opening a page in the
// viewer (/photos/<assetId>) keeps the entity and the list; when the user has no graph (GET journal-graph/status,
// asked once) nothing else is asked.
export const load = (async ({ params, url }) => {
  await authenticate(url);
  const $t = await getFormatter();

  const enabled = await journalGraphManager.ensure();
  const { entity, withEntity } = await loadEntityView(
    { entityId: params.entityId, withId: url.searchParams.get('with'), enabled },
    $t('errors.something_went_wrong'),
  );

  return {
    entity,
    withEntity,
    meta: {
      title: entity ? entityLabel(entity, $t) : $t('journal_graph_entity_not_found'),
    },
  };
}) satisfies PageLoad;
