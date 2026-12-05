import { describe, expect, it, vi } from 'vitest';
import { queryByTestId } from '../../test/render';
import { ForYouHomeSection } from './ForYouHomeSection';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('./HomeRails', () => ({ HomeShelfRail: 'HomeShelfRail' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  CardRailSkeleton: 'CardRailSkeleton',
}));

const source = {
  data: [],
  state: {
    hasData: true,
    pending: false,
    fetching: false,
    fetchStatus: 'idle' as const,
    stale: false,
    error: new Error('refresh failed'),
    onRetry: vi.fn(),
  },
};

function section(tvMode: boolean) {
  return ForYouHomeSection({
    daypartMix: source,
    personalMixes: source,
    mixes: source,
    tvMode,
    onOpenMix: vi.fn(),
    onOpenPromptMix: vi.fn(),
  });
}

describe('ForYouHomeSection', () => {
  it('offers „Mix beschreiben" on the phone but not on TV, where it needs typing', () => {
    // HomeSection is a function component; the render helpers expand it.
    expect(queryByTestId(section(false), 'home-section-mixes-prompt-mix')).not.toBeNull();
    expect(queryByTestId(section(true), 'home-section-mixes-prompt-mix')).toBeNull();
  });
});
