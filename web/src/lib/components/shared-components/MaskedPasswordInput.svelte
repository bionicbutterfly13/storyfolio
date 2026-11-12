<script lang="ts">
  import { Input, type PasswordInputProps } from '@immich/ui';

  // fork: drop-in for @immich/ui PasswordInput that is always masked. No show-password eye toggle, and the
  // type cannot be overridden, so a typed password never renders as plain text (the screen may be shared or recorded).
  // `isVisible` and `translations` are accepted and ignored so call sites stay identical to upstream.

  let {
    value = $bindable<string>(),
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    isVisible: _isVisible,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    translations: _translations,
    color = 'secondary',
    ...props
  }: PasswordInputProps = $props();
</script>

<Input bind:value {color} {...props} type="password" />
