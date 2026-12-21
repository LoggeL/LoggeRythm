import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/error';
import type { User } from '../../api/types';
import { activateLocale } from '../../localization';
import { mount } from '../../test/mount';
import { byTestId, queryByTestId, textContent } from '../../test/render';
import { ProfileEditForm } from './ProfileEditForm';

vi.mock('react-native', async () => (await import('../../test/app')).reactNative());

const user = { id: 7, email: 'ada@example.test', display_name: 'Ada', has_password: true } as unknown as User;
const onSave = vi.fn(async () => undefined as void);

function open(account: User = user) {
  const screen = mount(<ProfileEditForm user={account} onSave={onSave} onClose={() => {}} />);
  return {
    screen,
    type: (testID: string, value: string) =>
      (byTestId(screen.tree, testID).props.onChangeText as (text: string) => void)(value),
    save: async () => {
      (byTestId(screen.tree, 'profile-save').props.onPress as () => void)();
      await screen.settle();
    },
    asksForPassword: () => queryByTestId(screen.tree, 'profile-current-password') !== null,
    error: () => textContent(byTestId(screen.tree, 'profile-save-error')).join(''),
  };
}

beforeEach(() => {
  activateLocale('de');
  onSave.mockReset();
  onSave.mockResolvedValue(undefined);
});
afterEach(() => activateLocale('de'));

describe('ProfileEditForm', () => {
  it('saves a new name without asking for the password', async () => {
    const form = open();
    form.type('profile-display-name', 'Ada Byron');
    expect(form.asksForPassword()).toBe(false);
    await form.save();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ display_name: 'Ada Byron' });
  });

  it('asks for the current password before it sends a new email', async () => {
    const form = open();
    form.type('profile-email', 'new@example.test');
    expect(form.asksForPassword()).toBe(true);
    await form.save();
    expect(form.error()).toBe('Bitte gib dein aktuelles Passwort ein.');
    expect(onSave).not.toHaveBeenCalled();

    form.type('profile-current-password', 'old-password');
    await form.save();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({
      email: 'new@example.test',
      current_password: 'old-password',
    });
    expect(byTestId(form.screen.tree, 'profile-current-password').props.value).toBe('');
  });

  it('says so when the server refuses the current password, and keeps the input', async () => {
    onSave.mockRejectedValueOnce(new ApiError(403, '{}', 'PATCH /api/me -> 403'));
    const form = open();
    form.type('profile-password', 'new-password');
    form.type('profile-password-confirm', 'new-password');
    form.type('profile-current-password', 'guess');
    await form.save();
    expect(form.error()).toBe('Das aktuelle Passwort stimmt nicht.');
    expect(byTestId(form.screen.tree, 'profile-password').props.value).toBe('new-password');
  });

  it('lets an account without a password set its first one', async () => {
    const form = open({ ...user, has_password: false } as User);
    form.type('profile-password', 'new-password');
    form.type('profile-password-confirm', 'new-password');
    expect(form.asksForPassword()).toBe(false);
    await form.save();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({ password: 'new-password' });
  });
});
