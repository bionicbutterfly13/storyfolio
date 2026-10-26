import { persisted } from 'svelte-persisted-store';

// Fork: filtered upload switch (off by default). Off = upstream duplicate handling.
export const filteredUploadEnabled = persisted<boolean>('filtered-upload', false);
