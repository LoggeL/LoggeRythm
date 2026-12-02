import { describe, expect, it, vi } from 'vitest';
import { byTestId, elements } from '../../test/render';
import { PromptMixEntryCard } from './PromptMixEntryCard';

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../ui', () => ({ AppText: 'AppText', Card: 'Card' }));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));

describe('PromptMixEntryCard', () => {
  it('is one labelled button that opens „Mix beschreiben“', () => {
    const onPress = vi.fn();
    const tree = PromptMixEntryCard({ onPress });
    const card = byTestId(tree, 'search-prompt-mix-card');
    expect(card.props.accessibilityLabel).toBe('Mix beschreiben: Playlist aus einer Beschreibung erstellen');
    (card.props.onPress as () => void)();
    expect(onPress).toHaveBeenCalledTimes(1);
    const copy = elements(tree)
      .filter((element) => element.type === 'AppText')
      .map((element) => element.props.children);
    expect(copy[0]).toBe('Mix beschreiben');
  });
});
