<script lang="ts">
  import UserPageLayout from '$lib/components/layouts/UserPageLayout.svelte';
  import { t } from 'svelte-i18n';
  import HiddenGalleries from '$lib/components/vault/HiddenGalleries.svelte';
</script>

<UserPageLayout title={$t('vault.title')}>
  <HiddenGalleries />
</UserPageLayout>
