import { describe, expect, it, vi } from 'vitest';
import { strings } from '../../localization';
import { byTestId, elements, queryByTestId, textContent } from '../../test/render';
import {
  GenreStationsSection,
  MoodStationsSection,
  PersonalStationsSection,
} from './RadioStationSections';
import type { RadioShelf, RadioStations } from './useRadioStations';

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: <T,>(styles: T): T => styles },
  Text: 'Text',
  View: 'View',
}));
vi.mock('../ui', async (original) => ({
  ...(await original<typeof import('../ui')>()),
  IconButton: 'IconButton',
  PressableScale: 'PressableScale',
  Skeleton: 'Skeleton',
}));
vi.mock('./RadioStationCard', () => ({ RadioStationCard: 'RadioStationCard' }));
const onAirMock = vi.hoisted(() => ({ useOnAirStation: vi.fn(() => null as unknown) }));
vi.mock('./useOnAirStation', () => onAirMock);
const contentState = { body: 'content', notice: null } as unknown as RadioStations['genreState'];

function radioState(navigationError: RadioStations['navigationError']): RadioStations {
  return {
    navigationError,
    dismissNavigationError: vi.fn(),
    refreshing: false,
    refresh: vi.fn(),
    personal: [],
    personalState: contentState,
    personalBusy: false,
    retryPersonal: vi.fn(),
    moods: [],
    genres: [{ id: '132', name: 'Pop', picture: '' }],
    genreState: contentState,
    genresBusy: false,
    retryGenres: vi.fn(),
    openPersonal: vi.fn(),
    openMood: vi.fn(),
    openGenre: vi.fn(),
  } as unknown as RadioStations;
}

const shelves: Record<RadioShelf, typeof GenreStationsSection> = {
  personal: PersonalStationsSection,
  mood: MoodStationsSection,
  genre: GenreStationsSection,
};

describe('radio shelves on Entdecken', () => {
  it.each(Object.keys(shelves) as RadioShelf[])(
    'shows a navigation failure of the %s shelf on that shelf only, under its rail',
    (failedShelf) => {
      const message = strings.radio.openFailed;
      const radio = radioState(failedShelf);

      for (const [shelf, Section] of Object.entries(shelves) as [RadioShelf, typeof GenreStationsSection][]) {
        const tree = Section({ radio, railStyle: null, gutterStyle: null });
        const banner = queryByTestId(tree, 'radio-error');
        if (shelf !== failedShelf) {
          expect(banner).toBeNull();
          continue;
        }
        expect(banner).not.toBeNull();
        expect(banner?.props.accessibilityRole).toBe('alert');
        expect(textContent(banner)).toContain(message);
        const ids = elements(tree).map((element) => element.props.testID);
        expect(ids.indexOf('radio-error')).toBeGreaterThan(ids.indexOf(`radio-${shelf}-list`));
      }
    },
  );

  it('dismisses the failure from its banner and renders no banner without a failure', () => {
    const radio = radioState('genre');
    const tree = GenreStationsSection({ radio, railStyle: null, gutterStyle: null });
    (byTestId(tree, 'radio-error-dismiss').props.onPress as () => void)();
    expect(radio.dismissNavigationError).toHaveBeenCalledTimes(1);

    const quiet = GenreStationsSection({
      radio: radioState(null),
      railStyle: null,
      gutterStyle: null,
    });
    expect(queryByTestId(quiet, 'radio-error')).toBeNull();
  });

  it('reads the on-air station inside each shelf and marks the matching tile', () => {
    onAirMock.useOnAirStation.mockReturnValue({ id: 'genre:132', label: 'Pop-Radio', playing: true });
    const radio = radioState(null);
    const tree = GenreStationsSection({ radio, railStyle: null, gutterStyle: null });
    const card = elements(tree).find((element) => element.props.testID === 'radio-genre-132');
    expect(card?.props.onAir).toBe(true);
    expect(card?.props.onAirPlaying).toBe(true);
    expect(onAirMock.useOnAirStation).toHaveBeenCalled();
    onAirMock.useOnAirStation.mockReturnValue(null);
  });

  it('hands the TV entry focus and card width to the first mood radio only', () => {
    const radio = {
      ...radioState(null),
      moods: [{ tag: 'chill' }, { tag: 'focus' }],
    } as unknown as RadioStations;
    const entryFocus = { hasTVPreferredFocus: true, onFocus: vi.fn() };
    const tree = MoodStationsSection({
      radio,
      railStyle: null,
      gutterStyle: null,
      entryFocus,
      compactWidth: 154,
    });
    const card = (testID: string) =>
      elements(tree).find((element) => element.props.testID === testID)!.props;

    expect(card('radio-mood-chill').hasTVPreferredFocus).toBe(true);
    expect(card('radio-mood-chill').compactWidth).toBe(154);
    expect(card('radio-mood-focus').hasTVPreferredFocus).toBeUndefined();
    expect(card('radio-mood-focus').compactWidth).toBe(154);
  });
});
