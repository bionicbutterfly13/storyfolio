// fork: messages toggle - the journal filter specs written before the Messages toggle assert the old wire values. Their
// "Journals only" is (Journals only, messages off) = 'only'; All and Photos only keep messages on (default), which
// sends exactly the old values (nothing / 'exclude').
import { JournalFilter, journalFilterManager } from '$lib/managers/journal-filter-manager.svelte';

export const setLegacyJournalFilter = (value: JournalFilter) => {
  journalFilterManager.showMessages = value !== JournalFilter.Only;
  journalFilterManager.filter = value;
};
