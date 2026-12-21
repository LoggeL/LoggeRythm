import React from 'react';
import { StyleSheet, View } from 'react-native';
import { catalogStrings } from '../../screens/catalogStrings';
import { layout } from '../../theme';
import { SearchField, SectionHeader } from '../ui';
import { CatalogQueryBoundary } from './CatalogStates';
import { catalogQueryFlags, type CatalogQueryFlags } from './catalogQueryState';

export interface ArtistSongSearchHeaderProps {
  artistName: string;
  input: string;
  onChangeInput: (value: string) => void;
  onSubmit?: () => void;
  /** The debounced query the results belong to. */
  query: string;
  search: CatalogQueryFlags & { data: unknown; refetch: () => unknown };
  resultCount: number;
}

/**
 * Heading, field and remote state of the Artist page's song search. The
 * result rows themselves are list items of the page's SectionList; this
 * header only reports loading, failure and "no songs for <query>".
 */
export function ArtistSongSearchHeader({
  artistName,
  input,
  onChangeInput,
  onSubmit,
  query,
  search,
  resultCount,
}: ArtistSongSearchHeaderProps) {
  return (
    <View testID="artist-song-search" style={styles.section}>
      <SectionHeader title={catalogStrings.artist.searchSongs} />
      <SearchField
        testID="artist-song-search-input"
        clearTestID="artist-song-search-clear"
        label={catalogStrings.artist.searchSongsLabel(artistName)}
        placeholder={catalogStrings.artist.searchSongsPlaceholder(artistName)}
        value={input}
        onChangeText={onChangeInput}
        onSubmitEditing={onSubmit}
        style={styles.field}
      />
      {query.length === 0 ? null : (
        <CatalogQueryBoundary
          id="artist-song-search-state"
          hasData={search.data !== undefined}
          empty={search.data !== undefined && resultCount === 0}
          {...catalogQueryFlags(search)}
          loadingLabel={catalogStrings.artist.searchSongsLoading}
          emptyLabel={catalogStrings.artist.searchSongsEmpty(query)}
          emptyIcon="text-search"
          errorLabel={catalogStrings.artist.searchSongsFailed}
          retryLabel={catalogStrings.common.retry}
          onRetry={() => void search.refetch()}
          skeleton="rows"
          refreshIndicator={false}
        >
          <View testID="artist-song-search-results" />
        </CatalogQueryBoundary>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: layout.headerGap },
  field: { marginHorizontal: layout.pagePadding },
});
