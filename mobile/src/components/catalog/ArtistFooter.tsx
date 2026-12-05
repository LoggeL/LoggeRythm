import React from 'react';
import { StyleSheet, View } from 'react-native';
import type {
  AlbumSummary,
  ArtistAbout as ArtistAboutData,
  ArtistSummary,
} from '../../api/types';
import { catalogTestIdSegment, type AlbumRouteParams, type ArtistRouteParams } from '../../screens/catalogModel';
import { catalogStrings } from '../../screens/catalogStrings';
import { layout } from '../../theme';
import { ArtistAbout, artistAboutHasContent } from './ArtistAbout';
import { CatalogAlbumCard, CatalogArtistCard, HorizontalCatalogRail } from './CatalogCards';
import { CatalogSection } from './CatalogStates';
import {
  catalogQueryFlags,
  settledCatalogQueryFlags,
  type CatalogQueryFlags,
} from './catalogQueryState';

type ShelfQuery<T> = CatalogQueryFlags & { data: readonly T[] | undefined; refetch: () => unknown };

export interface ArtistFooterProps {
  albums: ShelfQuery<AlbumSummary>;
  related: ShelfQuery<ArtistSummary>;
  /**
   * The about query. It only runs once the artist name is known (`aboutEnabled`).
   * null leaves the biography section off the page (TV).
   */
  about: (CatalogQueryFlags & { data: ArtistAboutData | undefined; refetch: () => unknown }) | null;
  aboutEnabled: boolean;
  onOpenAlbum: (params: AlbumRouteParams) => void;
  onOpenArtist: (params: ArtistRouteParams) => void;
  /** Optional interactive genre tag handler (launches mood radio). */
  onTagPress?: (tag: string) => void;
  busyTag?: string | null;
  /** Optional 10-foot card size for Android TV. */
  cardSize?: number;
}

/** Everything below the Artist page's track rows: discography, related artists, about. */
export function ArtistFooter({
  albums,
  related,
  about,
  aboutEnabled,
  onOpenAlbum,
  onOpenArtist,
  onTagPress,
  busyTag = null,
  cardSize,
}: ArtistFooterProps) {
  return (
    <View style={styles.footer}>
      {(albums.data?.length !== 0 || albums.error) ? (
        <CatalogSection id="artist-albums" title={catalogStrings.artist.albums} hasData={albums.data !== undefined}
          empty={albums.data?.length === 0} {...catalogQueryFlags(albums)} onRetry={() => void albums.refetch()}>
          <HorizontalCatalogRail
            id="artist-albums"
            data={albums.data ?? []}
            keyExtractor={(album) => album.id}
            renderItem={(album) => (
              <CatalogAlbumCard
                album={album}
                cardSize={cardSize}
                testID={`artist-album-${catalogTestIdSegment(album.id)}`}
                onPress={() => onOpenAlbum({ albumId: album.id, title: album.title })}
              />
            )}
          />
        </CatalogSection>
      ) : null}

      {(related.data?.length !== 0 || related.error) ? (
        <CatalogSection id="artist-related" title={catalogStrings.artist.relatedArtists} hasData={related.data !== undefined}
          empty={related.data?.length === 0} {...catalogQueryFlags(related)} onRetry={() => void related.refetch()}>
          <HorizontalCatalogRail
            id="artist-related"
            data={related.data ?? []}
            keyExtractor={(artist) => artist.id}
            renderItem={(artist) => (
              <CatalogArtistCard
                artist={artist}
                cardSize={cardSize}
                testID={`artist-related-${catalogTestIdSegment(artist.id)}`}
                onPress={() => onOpenArtist({ artistId: artist.id, name: artist.name })}
              />
            )}
          />
        </CatalogSection>
      ) : null}

      {about === null ? null : (
        <CatalogSection
          id="artist-about"
          title={catalogStrings.artist.about}
          hasData={!aboutEnabled || about.data !== undefined}
          empty={!aboutEnabled || !artistAboutHasContent(about.data)}
          emptyLabel={catalogStrings.artist.aboutUnavailable}
          emptyIcon="text-box-outline"
          {...(aboutEnabled ? catalogQueryFlags(about) : settledCatalogQueryFlags)}
          onRetry={() => void about.refetch()}
          skeleton="text"
        >
          {about.data !== undefined ? (
            <ArtistAbout about={about.data} onTagPress={onTagPress} busyTag={busyTag} />
          ) : null}
        </CatalogSection>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  footer: { gap: layout.sectionGap, paddingTop: layout.sectionGap },
});
