import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { SEARCH_SORTS, SEARCH_TABS } from '../../screens/searchModel';
import { byTestId, byType, flatStyle, queryByTestId } from '../../test/render';
import { SearchBar } from './SearchBar';
import { SearchSortView, SearchTabs, searchSortLabel } from './SearchFilters';
import { SpotifyImportToggle } from './SpotifyImportToggle';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
}));
vi.mock('../AppIcon', () => ({ default: 'AppIcon' }));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  BottomSheet: 'BottomSheet',
}));

describe('SearchBar', () => {
  it('is a labelled pill input that submits as a search', () => {
    const onChangeText = vi.fn();
    const onSubmit = vi.fn();
    const rendered = SearchBar({ value: '', onChangeText, onSubmit });
    const input = byTestId(rendered, 'search-input');

    expect(input.props).toMatchObject({
      accessibilityLabel: strings.search.inputLabel,
      placeholder: strings.search.placeholder,
      returnKeyType: 'search',
      autoCapitalize: 'none',
      autoCorrect: false,
      onChangeText,
      onSubmitEditing: onSubmit,
    });
    expect(flatStyle(input.props.style).minHeight).toBe(48);
    expect(flatStyle(byType(rendered, 'View')[0]?.props.style).borderRadius).toBe(999);
    expect(queryByTestId(rendered, 'search-clear')).toBeNull();
  });

  it('offers a 48dp clear control only while there is text', () => {
    const onChangeText = vi.fn();
    const rendered = SearchBar({ value: 'kraft', onChangeText, onSubmit: vi.fn() });
    const clear = byTestId(rendered, 'search-clear');

    expect(clear.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: strings.common.clearInput,
    });
    expect(flatStyle(clear.props.style)).toMatchObject({ width: 48, height: 48 });
    (clear.props.onPress as () => void)();
    expect(onChangeText).toHaveBeenCalledWith('');
  });
});

describe('search filters', () => {
  it('exposes every result type as a tab with exactly one selected', () => {
    const onSelect = vi.fn();
    const rendered = SearchTabs({ tab: 'album', onSelect });

    expect(rendered.props.accessibilityRole).toBe('tablist');
    for (const tab of SEARCH_TABS) {
      expect(byTestId(rendered, `search-tab-${tab}`).props).toMatchObject({
        accessibilityRole: 'tab',
        accessibilityLabel: strings.search.tabs[tab],
        accessibilityState: { selected: tab === 'album', disabled: false },
      });
    }
    (byTestId(rendered, 'search-tab-artist').props.onPress as () => void)();
    expect(onSelect).toHaveBeenCalledWith('artist');
  });

  it('shows one chip for the active sort and offers every sort in a sheet', () => {
    const onSelect = vi.fn();
    const onCloseSheet = vi.fn();
    const onOpenSheet = vi.fn();
    const rendered = SearchSortView({
      sort: 'dur-asc',
      onSelect,
      sheetOpen: true,
      onOpenSheet,
      onCloseSheet,
    });

    expect(rendered.props.testID).toBe('search-sort-controls');
    const chip = byTestId(rendered, 'search-sort-open');
    expect(chip.props.accessibilityState).toEqual({ selected: true, disabled: false });
    expect(chip.props.accessibilityLabel).toBe(`${strings.search.sortLabel}: ${searchSortLabel('dur-asc')}`);
    (chip.props.onPress as () => void)();
    expect(onOpenSheet).toHaveBeenCalledOnce();

    expect(byTestId(rendered, 'search-sort-sheet').props.visible).toBe(true);
    for (const sort of SEARCH_SORTS) {
      expect(byTestId(rendered, `search-sort-${sort}`).props).toMatchObject({
        accessibilityRole: 'radio',
        accessibilityLabel: searchSortLabel(sort),
        accessibilityState: { checked: sort === 'dur-asc', disabled: false },
      });
    }

    (byTestId(rendered, 'search-sort-title').props.onPress as () => void)();
    expect(onSelect).toHaveBeenCalledWith('title');
    expect(onCloseSheet).toHaveBeenCalledOnce();
    expect(searchSortLabel('dur-desc')).toBe(strings.search.sorts.durationDescending);
  });
});

describe('SpotifyImportToggle', () => {
  it.each([
    [false, () => strings.search.importOpen],
    [true, () => strings.search.importClose],
  ])('reports expanded=%s with the matching label', (expanded, label) => {
    const onToggle = vi.fn();
    const rendered = SpotifyImportToggle({ expanded, onToggle });
    const toggle = byTestId(rendered, 'spotify-import-toggle');

    expect(toggle.props).toMatchObject({
      accessibilityRole: 'button',
      accessibilityLabel: label(),
      accessibilityState: { expanded },
    });
    expect(flatStyle(toggle.props.style).minHeight).toBe(48);
    expect(flatStyle(toggle.props.style, { pressed: true }).opacity).toBe(0.72);
    (toggle.props.onPress as () => void)();
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
