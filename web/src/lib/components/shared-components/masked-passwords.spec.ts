import { render } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import AppLockScreen from '$lib/components/app-lock/AppLockScreen.svelte';
import MaskedPasswordInput from '$lib/components/shared-components/MaskedPasswordInput.svelte';
import PinCodeCreateForm from '$lib/components/user-settings-page/PinCodeCreateForm.svelte';
import { authManager } from '$lib/managers/auth-manager.svelte';
import { renderWithTooltips } from '$tests/helpers';
import ChangePasswordSettings from '../../../routes/(user)/user-settings/ChangePasswordSettings.svelte';
import PinCodeChangeForm from '../../../routes/(user)/user-settings/PinCodeChangeForm.svelte';
import ChangePasswordPage from '../../../routes/auth/change-password/+page.svelte';
import LoginPage from '../../../routes/auth/login/+page.svelte';
import PinPromptPage from '../../../routes/auth/pin-prompt/+page.svelte';
import RegisterPage from '../../../routes/auth/register/+page.svelte';

// fork: screens may be shared or recorded, so no password or PIN may ever render as plain text.
// Every entry screen must be type=password with no show-password eye toggle.

vi.mock('$app/navigation', () => ({ goto: vi.fn(), invalidateAll: vi.fn(), onNavigate: vi.fn() }));

const SECRET = 'Zq7#notreal';
const DIGITS = '135792';

const assertNoRevealToggle = (container: HTMLElement) => {
  const toggles = [...container.querySelectorAll('button, [role="button"]')].filter((element) =>
    /show[ _]password|hide[ _]password/i.test(
      `${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('title') ?? ''} ${element.textContent ?? ''}`,
    ),
  );
  expect(toggles).toHaveLength(0);
};

const assertPasswordFieldsMasked = async (container: HTMLElement, expected: number, autocomplete?: string[]) => {
  const user = userEvent.setup();
  const fields = [...container.querySelectorAll<HTMLInputElement>('input[type="password"]')];
  expect(fields).toHaveLength(expected);
  if (autocomplete) {
    expect(fields.map((field) => field.autocomplete)).toEqual(autocomplete);
  }
  for (const field of fields) {
    await user.type(field, SECRET);
    expect(field.value).toBe(SECRET);
    expect(field.type).toBe('password');
  }
  assertNoRevealToggle(container);
  expect(container.textContent).not.toContain(SECRET);
  expect(container.querySelector('input[type="text"][autocomplete*="password"]')).toBeNull();
};

const assertPinFieldsMasked = async (container: HTMLElement, expected: number, typed = DIGITS) => {
  const user = userEvent.setup();
  const fields = [...container.querySelectorAll<HTMLInputElement>('input[data-pin-input-input]')];
  expect(fields).toHaveLength(expected);
  for (const field of fields) {
    expect(field.type).toBe('password');
    await user.click(field);
    await user.keyboard(typed);
    expect(field.type).toBe('password');
  }
  const cells = [...container.querySelectorAll('[data-pin-input-cell]')];
  expect(cells.length).toBeGreaterThan(0);
  for (const cell of cells) {
    expect(cell.textContent ?? '').not.toMatch(/\d/);
  }
  expect(container.textContent ?? '').not.toContain(typed);
  assertNoRevealToggle(container);
};

describe('MaskedPasswordInput', () => {
  it('stays type=password with no eye toggle even when asked to show the value', () => {
    const { container } = render(MaskedPasswordInput, {
      value: SECRET,
      isVisible: true,
      type: 'text',
      autocomplete: 'current-password',
    } as never);
    const field = container.querySelector('input')!;
    expect(field.type).toBe('password');
    expect(field.autocomplete).toBe('current-password');
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.textContent).not.toContain(SECRET);
  });
});

describe('every password / PIN screen is masked', () => {
  beforeAll(() => {
    // bits-ui PinInput timers emit Svelte "derived_inert" dev warnings after unmount; they are upstream noise and,
    // left on, arrive after the worker closes ("Closing rpc while onUserConsoleLog was pending").
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.defineProperty(authManager, 'user', {
      get: () => ({ name: 'Test', email: 'test@example.com' }),
      configurable: true,
    });
  });
  afterAll(() => {
    delete (authManager as { user?: unknown }).user;
  });

  it('login page: password masked, autocomplete current-password, no toggle', async () => {
    const { container } = renderWithTooltips(LoginPage, {
      data: {
        meta: { title: 'Login' },
        continueUrl: '/photos',
        publicConfig: {
          oauth: { enabled: false, autoLaunch: false, buttonText: '' },
          passwordLogin: { enabled: true },
          server: { loginPageMessage: '' },
        },
      },
    } as never);
    await vi.waitFor(() => expect(container.querySelector('#password')).not.toBeNull());
    await assertPasswordFieldsMasked(container, 1, ['current-password']);
  });

  it('register (admin sign-up) page', async () => {
    const { container } = renderWithTooltips(RegisterPage, { data: { meta: { title: 'Admin' } } } as never);
    await assertPasswordFieldsMasked(container, 2, ['new-password', 'new-password']);
  });

  it('first-login change-password page', async () => {
    const { container } = renderWithTooltips(ChangePasswordPage, { data: { meta: { title: 'Change' } } } as never);
    await assertPasswordFieldsMasked(container, 2, ['new-password', 'new-password']);
  });

  it('account settings: change password', async () => {
    const { container } = renderWithTooltips(ChangePasswordSettings, {});
    await assertPasswordFieldsMasked(container, 3, ['current-password', 'new-password', 'new-password']);
  });

  it('account settings: create PIN', async () => {
    const { container } = renderWithTooltips(PinCodeCreateForm, {});
    await assertPinFieldsMasked(container, 2);
  });

  it('account settings: change PIN', async () => {
    const { container } = renderWithTooltips(PinCodeChangeForm, {});
    await assertPinFieldsMasked(container, 3);
  });

  it('app lock screen (fork)', async () => {
    const { container } = render(AppLockScreen, {
      id: 'app-lock-test',
      unlock: vi.fn(),
      signOut: vi.fn(),
    });
    // Five digits: the sixth would submit through onComplete.
    await assertPinFieldsMasked(container, 1, DIGITS.slice(0, 5));
  });

  it('locked folder PIN prompt', async () => {
    const { container } = renderWithTooltips(PinPromptPage, {
      data: { meta: { title: 'PIN' }, hasPinCode: true, continueUrl: '/locked' },
    } as never);
    await assertPinFieldsMasked(container, 1, DIGITS.slice(0, 5));
  });
});

describe('source guard: no unmasked password or PIN field anywhere in the web app', () => {
  // vitest runs with web/ as cwd (happy-dom makes import.meta.url non-file).
  const srcRoot = join(process.cwd(), 'src');
  const svelteFiles = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? svelteFiles(path) : path.endsWith('.svelte') ? [path] : [];
    });
  const files = svelteFiles(srcRoot).map((path) => ({
    path: relative(srcRoot, path),
    text: readFileSync(path, 'utf8'),
  }));

  it('scans the real source tree', () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files.some((file) => file.path.endsWith('routes/auth/login/+page.svelte'))).toBe(true);
  });

  it('never imports the @immich/ui PasswordInput (it has a show-password toggle)', () => {
    const offenders = files.filter((file) =>
      /import\s*\{[^}]*\bPasswordInput\b[^}]*\}\s*from\s*'@immich\/ui'/.test(file.text),
    );
    expect(offenders.map((file) => file.path)).toEqual([]);
  });

  it('every PinInput passes password', () => {
    const offenders = files.flatMap((file) =>
      [...file.text.matchAll(/<PinInput\b[^>]*>/g)]
        .filter((match) => !/\spassword[\s/>=]/.test(match[0]))
        .map((match) => `${file.path}: ${match[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it('never toggles a field type between password and text', () => {
    const offenders = files.filter(
      (file) =>
        /type=\{[^}]*'password'[^}]*'text'[^}]*\}|type=\{[^}]*'text'[^}]*'password'[^}]*\}/.test(file.text) &&
        !file.path.endsWith('MaskedPasswordInput.svelte'),
    );
    expect(offenders.map((file) => file.path)).toEqual([]);
  });
});
