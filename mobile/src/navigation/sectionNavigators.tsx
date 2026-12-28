import React, { useMemo } from 'react';
import {
  createNativeStackNavigator,
  type NativeStackNavigationOptions,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { useReducedMotion } from '../hooks/useReducedMotion';
import { strings } from '../localization';
import { useLocaleRevision } from '../localization/LocaleProvider';
import { promptMixStrings } from '../localization/promptMixStrings';
import {
  TabRootFrame,
  buildSectionScreenOptions,
  tabRootOptions,
} from './headerChrome';
import {
  AlbumRoute,
  ArtistRoute,
  DiscoverRoute,
  GenreRoute,
  HomeRoute,
  LibraryRoute,
  MixRoute,
  RadioStationRoute,
  PlaylistFolderRoute,
  PlaylistRoute,
  PromptMixRoute,
  RadarRoute,
  SearchRoute,
  UserProfileRoute,
} from './routes';
import type { SectionStackParams } from './types';

type SectionRootProps<Name extends keyof SectionStackParams> = NativeStackScreenProps<SectionStackParams, Name>;

const SectionStack = createNativeStackNavigator<SectionStackParams>();

type SectionRootName = 'Home' | 'Search' | 'Discover' | 'Library';

/** Detail screens show back + title only; Profile lives on the tab roots. */
function createDetailOptionBuilders() {
  return {
    mix: ({ route }: { route: { params: SectionStackParams['Mix'] } }): NativeStackNavigationOptions => ({
      title: route.params.title || strings.home.mixes,
    }),
    radioStation: { title: strings.radio.title },
    radar: {
      title: strings.home.releaseRadar,
    } satisfies NativeStackNavigationOptions,
    promptMix: {
      title: promptMixStrings.title,
    } satisfies NativeStackNavigationOptions,
    album: ({ route }: { route: { params: SectionStackParams['Album'] } }): NativeStackNavigationOptions => ({
      title: route.params.title || strings.navigation.album,
    }),
    genre: ({ route }: { route: { params: SectionStackParams['Genre'] } }): NativeStackNavigationOptions => ({
      title: route.params.name || strings.navigation.genre,
    }),
    artist: ({ route }: { route: { params: SectionStackParams['Artist'] } }): NativeStackNavigationOptions => ({
      title: route.params.name || strings.navigation.artist,
    }),
    playlist: ({ route }: { route: { params?: SectionStackParams['Playlist'] } }): NativeStackNavigationOptions => ({
      title: route.params?.name || strings.navigation.playlists,
    }),
    playlistFolder: ({ route }: { route: { params?: SectionStackParams['PlaylistFolder'] } }): NativeStackNavigationOptions => ({
      title: route.params?.name || strings.navigation.playlists,
    }),
    userProfile: ({ route }: { route: { params?: SectionStackParams['UserProfile'] } }): NativeStackNavigationOptions => ({
      title: route.params?.name || strings.profile.publicProfileTitle,
    }),
  };
}

/**
 * One factory for the four tab stacks: the tab's root screen without a native
 * header (its in-content title row is the only one), followed by the shared
 * detail routes. Detail options are memoized per locale and reduced-motion so
 * detail screens avoid unnecessary option-object churn on re-renders.
 */
function createSectionNavigator<Name extends SectionRootName>(
  initialRouteName: Name,
  RootComponent: React.ComponentType<SectionRootProps<Name>>,
) {
  function FramedRoot(props: SectionRootProps<Name>) {
    return (
      <TabRootFrame>
        <RootComponent {...props} />
      </TabRootFrame>
    );
  }
  FramedRoot.displayName = `${initialRouteName}Root`;

  function SectionNavigator() {
    const localeRevision = useLocaleRevision();
    const reducedMotion = useReducedMotion();
    const screenOptions = useMemo(
      () => buildSectionScreenOptions(reducedMotion),
      [reducedMotion],
    );
    const detailOptions = useMemo(
      () => createDetailOptionBuilders(),
      // eslint-disable-next-line react-hooks/exhaustive-deps -- localized fallback titles track localeRevision
      [localeRevision],
    );

    return (
      <SectionStack.Navigator
        initialRouteName={initialRouteName}
        screenOptions={screenOptions}
      >
        <SectionStack.Screen
          name={initialRouteName}
          component={FramedRoot as React.ComponentType<object>}
          options={tabRootOptions}
        />
        <SectionStack.Screen
          name="RadioStation"
          component={RadioStationRoute}
          options={detailOptions.radioStation}
        />
        <SectionStack.Screen
          name="Mix"
          component={MixRoute}
          options={detailOptions.mix}
        />
        <SectionStack.Screen
          name="Radar"
          component={RadarRoute}
          options={detailOptions.radar}
        />
        <SectionStack.Screen
          name="PromptMix"
          component={PromptMixRoute}
          options={detailOptions.promptMix}
        />
        <SectionStack.Screen
          name="Album"
          component={AlbumRoute}
          options={detailOptions.album}
        />
        <SectionStack.Screen
          name="Genre"
          component={GenreRoute}
          options={detailOptions.genre}
        />
        <SectionStack.Screen
          name="Artist"
          component={ArtistRoute}
          options={detailOptions.artist}
        />
        <SectionStack.Screen
          name="Playlist"
          component={PlaylistRoute}
          options={detailOptions.playlist}
        />
        <SectionStack.Screen
          name="PlaylistFolder"
          component={PlaylistFolderRoute}
          options={detailOptions.playlistFolder}
        />
        <SectionStack.Screen
          name="UserProfile"
          component={UserProfileRoute}
          options={detailOptions.userProfile}
        />
      </SectionStack.Navigator>
    );
  }
  SectionNavigator.displayName = `${initialRouteName}Navigator`;
  return SectionNavigator;
}

export const HomeNavigator = createSectionNavigator('Home', HomeRoute);
export const SearchNavigator = createSectionNavigator('Search', SearchRoute);
export const DiscoverNavigator = createSectionNavigator('Discover', DiscoverRoute);
export const LibraryNavigator = createSectionNavigator('Library', LibraryRoute);
