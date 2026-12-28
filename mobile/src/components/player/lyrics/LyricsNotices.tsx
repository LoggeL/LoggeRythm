import React from 'react';
import { StyleSheet, View } from 'react-native';
import { strings } from '../../../localization';
import { wave2Strings } from '../../../localization/wave2Strings';
import type { LyricsTranslationView, LyricsVisualState } from '../../../screens/lyricsModel';
import { spacing } from '../../../theme';
import { InlineNotice } from '../../library/InlineNotice';
import { AppText, errorDetail } from '../../ui';

/** One centred line of background state; `busy` announces it as progress. */
function StatusLine({ testID, busy = false, children }: {
  testID?: string;
  busy?: boolean;
  children: string;
}) {
  return (
    <AppText
      testID={testID}
      accessibilityRole={busy ? 'progressbar' : undefined}
      accessibilityLabel={busy ? children : undefined}
      accessibilityLiveRegion="polite"
      variant="caption"
      color="secondary"
      align="center"
      style={styles.status}
    >
      {children}
    </AppText>
  );
}

export interface LyricsNoticesProps {
  recognition?: string | null;
  notice: LyricsVisualState['notice'];
  /** The failed refresh behind `cached-refresh-error`. */
  error: unknown;
  isFetching: boolean;
  onRetry: () => void;
  showingStandardForAi: boolean;
  /** The AI request finished without text, so the standard text stays. */
  aiUnavailable: boolean;
  wordsPending: boolean;
  /** Technical cause of a failed word timing. */
  wordsError: string | null;
  onRetryWords?: () => void;
  translation: LyricsTranslationView;
  translationError: unknown;
  onRetryTranslation?: () => void;
  /** Technical cause of a failed lyrics card. */
  shareError: string | null;
}

/** Everything that is still going on, or went wrong, around a visible text. */
export function LyricsNotices({
  recognition,
  notice,
  error,
  isFetching,
  onRetry,
  showingStandardForAi,
  aiUnavailable,
  wordsPending,
  wordsError,
  onRetryWords,
  translation,
  translationError,
  onRetryTranslation,
  shareError,
}: LyricsNoticesProps) {
  const copy = strings.player.lyrics;
  const retry = (action: () => void, busy = false) => ({
    testID: 'lyrics-retry',
    accessibilityLabel: copy.retry,
    busy,
    onRetry: action,
  });
  return (
    <View style={styles.notices}>
      {recognition ? (
        <StatusLine testID="lyrics-recognition" busy>{recognition}</StatusLine>
      ) : notice === 'refreshing' ? (
        <StatusLine testID="lyrics-refreshing" busy>
          {showingStandardForAi ? copy.aiPending : copy.refreshing}
        </StatusLine>
      ) : null}

      {notice === 'cached-refresh-error' ? (
        <InlineNotice
          compact
          testID="lyrics-cached-error"
          message={showingStandardForAi ? copy.aiFailed : copy.cachedRefreshFailed}
          detail={errorDetail(error)}
          retry={retry(onRetry, isFetching)}
        />
      ) : null}

      {notice === 'cached-offline' ? (
        <InlineNotice
          compact
          testID="lyrics-cached-offline"
          message={copy.cachedOffline}
          retry={retry(onRetry, isFetching)}
        />
      ) : null}

      {wordsPending && !recognition ? (
        <StatusLine testID="lyrics-words-pending" busy>{wave2Strings.lyrics.wordsPending}</StatusLine>
      ) : null}

      {wordsError !== null && onRetryWords !== undefined ? (
        <InlineNotice
          compact
          testID="lyrics-words-error"
          message={wave2Strings.lyrics.wordsFailed}
          detail={wordsError}
          retry={retry(onRetryWords)}
        />
      ) : null}

      {translation.status === 'loading' ? (
        <StatusLine testID="lyrics-translating" busy>{copy.translating}</StatusLine>
      ) : null}

      {(translation.status === 'failed' || translation.status === 'mismatch')
        && onRetryTranslation !== undefined ? (
        <InlineNotice
          compact
          testID="lyrics-translation-error"
          message={translation.status === 'mismatch' ? copy.translationMismatch : copy.translationFailed}
          detail={translation.status === 'failed' ? errorDetail(translationError) : undefined}
          retry={retry(onRetryTranslation)}
        />
      ) : null}

      {translation.status === 'unavailable' || translation.status === 'already-in-language' ? (
        <StatusLine testID="lyrics-translation-info">
          {translation.status === 'unavailable'
            ? copy.translationUnavailable
            : copy.translationAlreadyInLanguage}
        </StatusLine>
      ) : null}

      {shareError !== null ? (
        <InlineNotice
          compact
          testID="lyrics-share-error"
          tone="danger"
          live="assertive"
          message={copy.shareCardFailed}
          detail={shareError}
        />
      ) : null}

      {aiUnavailable ? <StatusLine testID="lyrics-ai-unavailable">{copy.aiUnavailable}</StatusLine> : null}

      {notice === 'stale' && !showingStandardForAi ? (
        <StatusLine testID="lyrics-stale">{copy.stale}</StatusLine>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notices: { gap: spacing.xs },
  status: { paddingVertical: spacing.xxs },
});
