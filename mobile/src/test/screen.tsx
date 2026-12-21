import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import type { Track } from '../api/types';
import { mount, type MountedScreen } from './mount';
import { byTestId, queryByTestId } from './render';

export interface OpenScreen extends MountedScreen {
  shows(testID: string): boolean;
  props(testID: string): Record<string, unknown>;
  /** Taps it like a finger would and waits for what follows. Fails on a disabled control. */
  press(testID: string): Promise<void>;
}

/** A query client as in the app, without the retries that only make a test slow. */
export function queryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Mounts a screen with its query cache. Nothing has been answered yet: `settle()` waits for the server. */
export function openScreen(element: React.ReactElement, client = queryClient()): OpenScreen {
  const screen = mount(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  const props = (testID: string) => byTestId(screen.tree, testID).props;
  return {
    get tree() { return screen.tree; },
    settle: screen.settle,
    rerender: (next) => screen.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>),
    unmount() {
      screen.unmount();
      client.clear();
    },
    shows: (testID) => queryByTestId(screen.tree, testID) !== null,
    props,
    async press(testID) {
      const { disabled, onPress } = props(testID);
      if (disabled === true) throw new Error(`${testID} is disabled`);
      if (typeof onPress !== 'function') throw new Error(`${testID} cannot be pressed`);
      onPress();
      await screen.settle();
    },
  };
}

export function song(id: string, title: string): Track {
  return {
    id, title, artist: `Band ${id}`, artist_id: id, artists: [{ id, name: `Band ${id}` }],
    album: `Album ${id}`, album_id: id, cover: '', duration_sec: 180, preview_url: null, rank: 0, release_date: '',
  };
}

/** The answer of `getStats` for a listener who heard `recent`, newest first. */
export function history(recent: Track[]) {
  const top = recent.map(({ id, title }) => ({ key: id, label: title, sublabel: '', cover: '', count: 1 }));
  return {
    total_plays: recent.length, top_tracks: top, top_artists: top,
    total_plays_month: recent.length, top_tracks_month: top, top_artists_month: top, recent,
  };
}
