// fork: journal graph - what one page names (people, places, events, groups, things) and the relations it is
// evidence for, for the "On this page" section of the viewer's detail panel. One request per page; an answer for a
// page the viewer has left is dropped; a failure shows nothing and is only logged.
import { getJournalGraphAsset, type JournalGraphAssetResponseDto } from '@immich/sdk';
import { capList, groupEntitiesByType, RELATIONS_SHOWN } from '$lib/utils/journal-graph';

export class JournalGraphPageManager {
  #graph = $state<JournalGraphAssetResponseDto>();
  #assetId: string | undefined;
  #request = 0;
  /** all relations instead of the first RELATIONS_SHOWN */
  showAllRelations = $state(false);

  /** The page names an entity or is evidence for a relation: the section shows. */
  get hasContent() {
    return (this.#graph?.entities.length ?? 0) > 0 || (this.#graph?.relations.length ?? 0) > 0;
  }

  /** The page's entities under People, Places, Events, Groups, Things. */
  get groups() {
    return this.#graph ? groupEntitiesByType(this.#graph.entities) : [];
  }

  get relations() {
    return capList(this.#graph?.relations ?? [], RELATIONS_SHOWN, this.showAllRelations);
  }

  /** The graph of a page, asked once per page; `enabled` false (the user has no graph) asks and shows nothing. */
  async load(assetId: string, enabled: boolean) {
    if (!enabled) {
      this.#reset(undefined);
      return;
    }
    if (assetId === this.#assetId) {
      return;
    }
    const request = this.#reset(assetId);
    try {
      const graph = await getJournalGraphAsset({ id: assetId });
      if (request === this.#request) {
        this.#graph = graph;
      }
    } catch (error) {
      if (request === this.#request) {
        console.error(`Journal graph of asset ${assetId} could not be loaded`, error);
      }
    }
  }

  #reset(assetId: string | undefined) {
    this.#assetId = assetId;
    this.#graph = undefined;
    this.showAllRelations = false;
    return ++this.#request;
  }
}
