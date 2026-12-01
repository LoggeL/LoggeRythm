import React, { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { strings } from '../../localization';
import {
  SEARCH_SORTS,
  SEARCH_TABS,
  type SearchSort,
  type SearchTab,
} from '../../screens/searchModel';
import { layout, spacing } from '../../theme';
import { BottomSheet, FilterChip } from '../ui';

interface SearchTabsProps {
  tab: SearchTab;
  onSelect: (tab: SearchTab) => void;
  paddingHorizontal?: number;
  onChipFocus?: (focusKey: string) => void;
}

/** Result-type switcher. */
export function SearchTabs({
  tab,
  onSelect,
  paddingHorizontal,
  onChipFocus,
}: SearchTabsProps) {
  const containerStyle =
    paddingHorizontal === undefined
      ? styles.chips
      : [styles.chips, { paddingHorizontal }];
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={containerStyle}
      accessibilityRole="tablist"
    >
      {SEARCH_TABS.map((candidate) => {
        const chipTestId = `search-tab-${candidate}`;
        return (
          <FilterChip
            key={candidate}
            testID={chipTestId}
            accessibilityRole="tab"
            label={strings.search.tabs[candidate]}
            selected={candidate === tab}
            onFocus={onChipFocus ? () => onChipFocus(chipTestId) : undefined}
            onPress={() => onSelect(candidate)}
          />
        );
      })}
    </ScrollView>
  );
}

export function searchSortLabel(sort: SearchSort): string {
  switch (sort) {
    case 'relevance':
      return strings.search.sorts.relevance;
    case 'title':
      return strings.search.sorts.title;
    case 'dur-asc':
      return strings.search.sorts.durationAscending;
    case 'dur-desc':
      return strings.search.sorts.durationDescending;
  }
}

interface SearchSortControlsProps {
  sort: SearchSort;
  onSelect: (sort: SearchSort) => void;
  paddingHorizontal?: number;
  onChipFocus?: (focusKey: string) => void;
}

export interface SearchSortViewProps extends SearchSortControlsProps {
  sheetOpen: boolean;
  onOpenSheet: () => void;
  onCloseSheet: () => void;
}

/**
 * Track ordering as one chip naming the active sort; the four choices live in
 * a sheet, so the search chrome keeps a single control for a rarely used option.
 */
export function SearchSortView({
  sort,
  onSelect,
  paddingHorizontal,
  onChipFocus,
  sheetOpen,
  onOpenSheet,
  onCloseSheet,
}: SearchSortViewProps) {
  const rowStyle =
    paddingHorizontal === undefined
      ? styles.sortRow
      : [styles.sortRow, { paddingHorizontal }];
  return (
    <View testID="search-sort-controls" style={rowStyle}>
      <FilterChip
        testID="search-sort-open"
        icon="sort"
        label={searchSortLabel(sort)}
        selected={sort !== 'relevance'}
        accessibilityLabel={`${strings.search.sortLabel}: ${searchSortLabel(sort)}`}
        onFocus={onChipFocus ? () => onChipFocus('search-sort-open') : undefined}
        onPress={onOpenSheet}
      />
      <BottomSheet
        testID="search-sort-sheet"
        visible={sheetOpen}
        title={strings.search.sortLabel}
        closeLabel={strings.search.sortSheetClose}
        onClose={onCloseSheet}
      >
        <View accessibilityRole="radiogroup" style={styles.sortOptions}>
          {SEARCH_SORTS.map((candidate) => (
            <FilterChip
              key={candidate}
              testID={`search-sort-${candidate}`}
              accessibilityRole="radio"
              label={searchSortLabel(candidate)}
              selected={candidate === sort}
              onPress={() => {
                onSelect(candidate);
                onCloseSheet();
              }}
            />
          ))}
        </View>
      </BottomSheet>
    </View>
  );
}

/** Stateful wrapper owning the sort sheet's visibility. */
export function SearchSortControls(props: SearchSortControlsProps) {
  const [sheetOpen, setSheetOpen] = useState(false);
  return (
    <SearchSortView
      {...props}
      sheetOpen={sheetOpen}
      onOpenSheet={() => setSheetOpen(true)}
      onCloseSheet={() => setSheetOpen(false)}
    />
  );
}

const styles = StyleSheet.create({
  chips: { alignItems: 'center', gap: spacing.xs, paddingHorizontal: layout.pagePadding },
  sortRow: { flexDirection: 'row', paddingHorizontal: layout.pagePadding },
  // The sheet's content inset is spacing.xs (for full-width rows); chips line
  // up with the sheet title, which sits at spacing.lg.
  sortOptions: {
    alignItems: 'flex-start',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg - spacing.xs,
  },
});
