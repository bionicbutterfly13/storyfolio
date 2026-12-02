// fork: journal graph - whether the web shows the journal graph (the search's connected group, "On this page" in the
// viewer, the entity view): the signed-in user's pages hold some of it. The server says so on GET
// journal-graph/status (not in the public server features); it is asked once, and again after a sign-out, a
// sign-in or a failed answer (logged to the console only). Until it answers, and without it, nothing of the graph
// is shown or asked.
import { getJournalGraphStatus } from '@immich/sdk';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';

export class JournalGraphManager {
  #available = $state(false);
  #status: Promise<boolean> | undefined;
  /** the signed-in session an answer belongs to: an answer from before a sign-out or sign-in is dropped */
  #session = 0;

  constructor() {
    eventManager.on({ AuthLogout: () => this.#forget(), AuthLogin: () => this.#forget() });
  }

  /** The user's pages hold part of the graph (false until the server said so). */
  get available() {
    return this.#available;
  }

  /** Ask the server once; a visitor who is not signed in has no graph. */
  ensure(): Promise<boolean> {
    if (!authManager.authenticated) {
      return Promise.resolve(false);
    }
    const session = this.#session;
    this.#status ??= getJournalGraphStatus()
      .then(({ available }) => {
        if (session !== this.#session) {
          return false;
        }
        this.#available = available;
        return available;
      })
      .catch((error: unknown) => {
        if (session === this.#session) {
          console.error('Journal graph status could not be loaded', error);
          this.#status = undefined;
        }
        return false;
      });
    return this.#status;
  }

  #forget() {
    this.#session++;
    this.#status = undefined;
    this.#available = false;
  }
}

export const journalGraphManager = new JournalGraphManager();
