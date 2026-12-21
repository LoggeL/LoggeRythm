import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionCredential } from '../api/client';
import { strings } from '../localization';
import { keepPlayerSessionCredentialCurrent } from './sessionCredential';

const mocks = vi.hoisted(() => ({
  current: vi.fn(),
  listeners: new Set<(credential: SessionCredential) => void>(),
  rotate: vi.fn(),
  record: vi.fn(),
}));

vi.mock('../api/client', () => ({
  currentSessionCredential: mocks.current,
  onSessionCredentialReplaced: (listener: (credential: SessionCredential) => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
}));
vi.mock('./player', () => ({ default: { rotateSessionCookie: mocks.rotate } }));
vi.mock('./nativeAudioCraft', () => ({ recordBackgroundDiagnostic: mocks.record }));

const binding = { accountScope: 'user:7', origin: 'https://music.test' };
const credential = (token: string): SessionCredential => ({
  origin: binding.origin,
  headers: { Cookie: `sf_session=${token}` },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('player session credential', () => {
  let logged: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.listeners.clear();
    mocks.current.mockReset().mockResolvedValue(credential('stored'));
    mocks.rotate.mockReset().mockResolvedValue(undefined);
    mocks.record.mockReset().mockResolvedValue(true);
  });

  it('hands over the stored cookie at start, which repairs an older native state', async () => {
    await keepPlayerSessionCredentialCurrent(binding).firstHandOver;

    expect(mocks.rotate).toHaveBeenCalledExactlyOnceWith({ ...binding, ...credential('stored') });
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('hands over every replacement until it is stopped', async () => {
    const kept = keepPlayerSessionCredentialCurrent(binding);
    await kept.firstHandOver;
    mocks.listeners.forEach((listener) => listener(credential('new')));
    await settle();
    expect(mocks.rotate).toHaveBeenLastCalledWith({ ...binding, ...credential('new') });

    kept.stop();
    expect(mocks.listeners.size).toBe(0);
  });

  it('shows and records a refused hand-over without rejecting and without the cookie', async () => {
    mocks.rotate.mockRejectedValue(new Error('persisted-state-write-failed'));

    await keepPlayerSessionCredentialCurrent(binding).firstHandOver;

    await settle();

    expect(mocks.record).toHaveBeenCalledWith('player-session-credential-failed', {
      message: 'Error: persisted-state-write-failed',
    });
    // The banner's own record: the listener saw it.
    expect(mocks.record).toHaveBeenCalledWith('player-error-shown', expect.objectContaining({
      headline: strings.player.sessionRenewalFailedTitle,
    }));
    expect(JSON.stringify([mocks.record.mock.calls, logged.mock.calls])).not.toContain('sf_session');
  });

  it('stays quiet when the account left during the hand-over', async () => {
    let refuse!: (error: Error) => void;
    mocks.rotate.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
    const kept = keepPlayerSessionCredentialCurrent(binding);
    await vi.waitFor(() => expect(mocks.rotate).toHaveBeenCalled());
    kept.stop();
    refuse(new Error('player-cleanup-active'));
    await kept.firstHandOver;

    await settle();

    expect(mocks.record).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
  });
});
