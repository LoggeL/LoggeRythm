import { describe, expect, it, vi } from 'vitest';
import { byTestId, flatStyle } from '../test/render';
import { KeyboardSpacer } from './KeyboardSpacer';

const mocks = vi.hoisted(() => ({ inset: 0 }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('./library/useKeyboardInset', () => ({ useKeyboardInset: () => mocks.inset }));

describe('KeyboardSpacer', () => {
  it('takes exactly the keyboard height and nothing while the keyboard is hidden', () => {
    mocks.inset = 0;
    expect(KeyboardSpacer()).toBeNull();
    mocks.inset = 312;
    expect(flatStyle(byTestId(KeyboardSpacer(), 'keyboard-spacer').props.style).height).toBe(312);
  });
});
