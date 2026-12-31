import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  ToastAndroid,
  View,
} from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PartyMember } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { KeyboardSpacer } from '../components/KeyboardSpacer';
import {
  ConnectedPartyNowPlayingCard,
  ConnectedPartyQueueRow,
  ConnectedPartySearchResultRow,
} from '../components/party/ConnectedPartyParts';
import { KaraokeRoom } from '../components/party/KaraokeRoom';
import { PartyHeader } from '../components/party/PartyHeader';
import { PartyMembers } from '../components/party/PartyMembers';
import {
  PartyNotice,
  PartyNoticeStack,
  type PartyNoticeEntry,
} from '../components/party/PartyNotices';
import { PartyTrackActionsSheet } from '../components/party/PartyTrackActionsSheet';
import { QueueHistoryToggle } from '../components/player/QueueHistoryToggle';
import {
  PartyInteractionBar,
  PartySavePlaylistSheet,
} from '../components/party/PartyJam2Controls';
import { PartyKioskModal } from '../components/party/PartyKioskModal';
import {
  ActionButton,
  AppText,
  EmptyState,
  ErrorState,
  SearchField,
  SectionHeader,
} from '../components/ui';
import { getApiBase, getCurrentApiBase } from '../config';
import { musicCacheScope } from '../data';
import { musicRepository } from '../data/repositories';
import { useBackHandler } from '../hooks/useBackHandler';
import { useBottomInset } from '../hooks/useBottomInset';
import { strings } from '../localization';
import { wave2Strings } from '../localization/wave2Strings';
import { partyErrorDetail } from '../party/partyErrors';
import { isPartySearchableQuery, usePartySearch } from '../party/usePartySearch';
import {
  canControlPartyPlayback,
  movedPartyIds,
  partyDisplayName,
  partyInviteUrl,
} from '../party/partyModel';
import { partySession, usePartySession } from '../party/partyRuntime';
import { PlaybackState, usePlaybackState } from '../player/player';
import { colors, layout, spacing } from '../theme';
import { TvFocusScope, useTvEnvironment, useTvFocusReturn } from '../tv';

interface PartyScreenProps {
  /** Already validated with normalizePartyCode. */
  code: string;
  onClose: () => void;
}

/** Confirms where the user is looking: the notices at the top are out of view while searching. */
function confirmAction(message: string): void {
  AccessibilityInfo.announceForAccessibility(message);
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.SHORT);
}

function PartyBottomSafeSpacer() {
  const insets = useSafeAreaInsets();
  if (insets.bottom <= 0) return null;
  return <View pointerEvents="none" style={{ height: insets.bottom, backgroundColor: colors.background }} />;
}

export default function PartyScreen({ code, onClose }: PartyScreenProps) {
  const { user } = useAuth();
  const session = usePartySession();
  const playbackState = usePlaybackState();
  const isFocused = useIsFocused();
  const bottomInset = useBottomInset({ hasTabBar: false });
  const tv = useTvEnvironment();
  useTvFocusReturn({ scope: 'party', active: isFocused, enabled: tv.isTv });
  const searchScope = user !== null
    ? musicCacheScope(getCurrentApiBase(), user.id)
    : getCurrentApiBase();
  const [search, setQuery, retrySearch] = usePartySearch(searchScope);
  const [pending, setPending] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [ending, setEnding] = useState(false);
  const [exitFailedFor, setExitFailedFor] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const [saveSheetOpen, setSaveSheetOpen] = useState(false);
  const [kioskOpen, setKioskOpen] = useState(false);
  const [historyExpanded, setHistoryExpanded] = useState(false);
  /** The entry whose ⋯ menu is open. */
  const [actionsFor, setActionsFor] = useState<number | null>(null);
  const busy = useRef(false);
  const scrollRef = useRef<ScrollView>(null);
  const searchTop = useRef(0);

  // Android Back clears an active party song search before leaving the party screen.
  useBackHandler(isFocused && search.query.trim() !== '', () => {
    setQuery('');
    return true;
  });

  useEffect(() => {
    // Dismissing an exit notice must not immediately rejoin the room. A new
    // route code, however, should work even if another room ended in the background.
    const active = partySession();
    if (active.getSnapshot().endedCode !== code) active.enter(code);
  }, [code]);

  if (session.endedCode === code && session.endedNotice !== null && session.party === null) {
    return (
      <View testID="party-ended" style={styles.centered}>
        <AppText variant="title" align="center" accessibilityRole="header">
          {strings.party.defaultName}
        </AppText>
        <AppText color="secondary" align="center" accessibilityRole="alert">
          {session.endedNotice}
        </AppText>
        <ActionButton
          testID="party-ended-close"
          label={strings.party.back}
          onPress={() => {
            partySession().dismissEndedNotice();
            onClose();
          }}
        />
      </View>
    );
  }

  if (session.code !== code || session.phase === 'joining' || session.phase === 'idle') {
    return (
      <View testID="party-joining" style={styles.centered}>
        <ActivityIndicator color={colors.accent} />
        <AppText color="secondary">{strings.party.joining}</AppText>
      </View>
    );
  }
  if (session.phase === 'join-failed') {
    if (session.error === null) throw new Error('A failed party join must carry its cause');
    return (
      <ErrorState
        layout="page"
        testID="party-join-failed"
        retryTestID="party-join-retry"
        title={strings.party.joinFailedTitle}
        message={session.error}
        retryLabel={strings.party.retryJoin}
        onRetry={() => partySession().retryJoin()}
      />
    );
  }
  const party = session.party;
  if (party === null) throw new Error(`Party session in phase ${session.phase} has no party state`);
  const locked = pending !== null || leaving || ending;

  /** Party edits run one at a time; the live stream brings the result back. */
  const run = (key: string, failure: (detail: string) => string, operation: () => Promise<void>, success?: string) => {
    if (busy.current) return;
    busy.current = true;
    setPending(key);
    setActionError(null);
    operation().then(
      () => {
        if (success !== undefined) confirmAction(success);
      },
      (error: unknown) => {
        // An open row menu would cover the notice, and it sits at the top of the screen.
        setActionsFor(null);
        setActionError(failure(partyErrorDetail(error)));
        scrollRef.current?.scrollTo({ y: 0, animated: true });
      },
    ).finally(() => {
      busy.current = false;
      setPending(null);
    });
  };

  const share = () => {
    void (async () => {
      const url = partyInviteUrl(await getApiBase(), party.code);
      await Share.share({ message: strings.party.shareMessage(partyDisplayName(party), url) });
    })().catch((error: unknown) => setActionError(strings.party.shareFailed(partyErrorDetail(error))));
  };

  const leave = () => {
    Alert.alert(
      strings.party.leaveConfirmTitle,
      party.is_host ? strings.party.leaveConfirmHost : strings.party.leaveConfirmMember,
      [
        { text: strings.party.leaveStay, style: 'cancel' },
        {
          text: strings.party.leaveConfirm,
          style: 'destructive',
          onPress: () => {
            if (busy.current) return;
            busy.current = true;
            setLeaving(true);
            setActionError(null);
            partySession().leave().then(
              () => {
                busy.current = false;
                onClose();
              },
              (error: unknown) => {
                busy.current = false;
                setLeaving(false);
                setExitFailedFor(code);
                setActionError(strings.party.leaveFailed(partyErrorDetail(error)));
              },
            );
          },
        },
      ],
    );
  };

  const endJam = () => {
    Alert.alert(
      strings.party.endConfirmTitle,
      strings.party.endConfirmBody,
      [
        { text: strings.party.leaveStay, style: 'cancel' },
        {
          text: strings.party.endConfirm,
          style: 'destructive',
          onPress: () => {
            if (busy.current) return;
            busy.current = true;
            setEnding(true);
            setActionError(null);
            partySession().end().then(
              () => {
                busy.current = false;
                onClose();
              },
              (error: unknown) => {
                busy.current = false;
                setEnding(false);
                setExitFailedFor(code);
                setActionError(strings.party.endFailed(partyErrorDetail(error)));
              },
            );
          },
        },
      ],
    );
  };

  const kickMember = (member: PartyMember) => {
    Alert.alert(
      strings.party.kickConfirmTitle,
      strings.party.kickConfirmBody(member.name),
      [
        { text: strings.party.leaveStay, style: 'cancel' },
        {
          text: strings.party.kickConfirm,
          style: 'destructive',
          onPress: () =>
            run(
              `kick:${member.key}`,
              (detail) => strings.party.kickFailed(member.name, detail),
              () => partySession().kickMember(member.key),
            ),
        },
      ],
    );
  };

  const transferHost = (member: PartyMember) => {
    Alert.alert(
      wave2Strings.party2.transferHostTitle,
      wave2Strings.party2.transferHostBody(member.name),
      [
        { text: strings.party.leaveStay, style: 'cancel' },
        {
          text: wave2Strings.party2.transferHostConfirm,
          onPress: () =>
            run(
              `transfer:${member.key}`,
              wave2Strings.party2.transferHostFailed,
              async () => {
                if (!musicRepository.transferPartyHost) {
                  throw new Error('Host transfer endpoint unavailable');
                }
                await musicRepository.transferPartyHost(party.code, member.key);
              },
            ),
        },
      ],
    );
  };

  const handleSaveAsPlaylist = (playlistName: string, collaborative: boolean) => {
    setSaveSheetOpen(false);
    run(
      'save-playlist',
      wave2Strings.party2.savePlaylistFailed,
      async () => {
        if (!musicRepository.savePartyAsPlaylist) {
          throw new Error('Save Jam as Playlist endpoint unavailable');
        }
        await musicRepository.savePartyAsPlaylist(party.code, {
          name: playlistName,
          collaborative,
        });
      },
      wave2Strings.party2.savedPlaylist(playlistName),
    );
  };

  const handleVoteSkip = () => {
    run(
      'vote-skip',
      wave2Strings.party2.voteSkipFailed,
      async () => {
        if (!musicRepository.voteSkipPartyTrack) {
          throw new Error('Vote skip endpoint unavailable');
        }
        const result = await musicRepository.voteSkipPartyTrack(party.code);
        if (result.skipped) {
          confirmAction(wave2Strings.party2.voteSkipTriggered);
        }
      },
    );
  };

  const handleReact = (emoji: string) => {
    void (async () => {
      try {
        if (!musicRepository.reactInParty) {
          throw new Error('Party react endpoint unavailable');
        }
        await musicRepository.reactInParty(party.code, emoji);
      } catch (error: unknown) {
        setActionError(wave2Strings.party2.reactFailed(partyErrorDetail(error)));
      }
    })();
  };

  const reload = () => {
    setReloading(true);
    partySession().reload().catch(() => {
      // The session publishes the failure as the stale notice.
    }).finally(() => setReloading(false));
  };

  if (party.karaoke) {
    if (!user) throw new Error('Karaoke stage requires an account in the Android app');
    return (
      <TvFocusScope scope="party">
        <KaraokeRoom
          key={code}
          party={party}
          accountId={user.id}
          bottomInset={bottomInset}
          focused={isFocused}
          tv={tv.isTv}
          locked={locked || reloading}
          onShare={share}
          onExit={party.is_host ? endJam : leave}
          onKick={kickMember}
          onRetry={reload}
          issue={actionError ?? session.error}
        />
      </TvFocusScope>
    );
  }

  const ids = party.tracks.map((entry) => entry.id);
  const buffering = playbackState === PlaybackState.Buffering && !session.detached && !session.controlOnly;
  const hasCurrent = party.current_index >= 0 && party.tracks[party.current_index] !== undefined;
  const indexedTracks = party.tracks.map((entry, index) => ({ entry, index }));
  const upcomingEntries = hasCurrent
    ? indexedTracks.filter(({ index }) => index > party.current_index)
    : indexedTracks;
  const historyEntries = hasCurrent
    ? indexedTracks.filter(({ index }) => index < party.current_index)
    : [];
  const sharedControl = canControlPartyPlayback(party);

  const moveTrack = (from: number, to: number) => {
    const { id, title } = party.tracks[from];
    run(
      `move:${id}`,
      (detail) => strings.party.moveFailed(title, detail),
      () => musicRepository.partyReorder(party.code, movedPartyIds(ids, from, to)),
    );
  };
  const removeTrack = (index: number) => {
    const { id, title } = party.tracks[index];
    run(
      `remove:${id}`,
      (detail) => strings.party.removeFailed(title, detail),
      () => musicRepository.partyRemoveTrack(party.code, id),
    );
  };

  const renderQueueRow = (entryId: number, index: number, title: string) => (
    <ConnectedPartyQueueRow
      key={entryId}
      tv={tv.isTv}
      party={party}
      index={index}
      buffering={buffering}
      locked={locked}
      onPlay={() =>
        run(
          `play:${entryId}`,
          (detail) => strings.party.playFailed(title, detail),
          () => musicRepository.partySetCurrent(party.code, index),
        )
      }
      onActions={() => setActionsFor(entryId)}
      onRemove={() => removeTrack(index)}
    />
  );

  // Priority order: PartyNoticeStack shows only the first and folds the rest behind "+N".
  const notices: PartyNoticeEntry[] = [];
  if (session.phase === 'stale' && session.error !== null) {
    notices.push({
      testID: 'party-stale',
      tone: 'danger',
      message: session.error,
      actionLabel: strings.party.reload,
      actionBusy: reloading,
      onAction: reload,
    });
  }
  if (session.playbackError !== null) {
    notices.push({ testID: 'party-playback-error', tone: 'danger', message: session.playbackError });
  }
  if (actionError !== null) {
    notices.push({ testID: 'party-action-error', tone: 'danger', message: actionError });
  }
  if (session.autoDj?.error) {
    notices.push({ testID: 'party-auto-dj-status', tone: 'danger', message: `Auto-DJ: ${session.autoDj.error}` });
  }
  if (session.detached) {
    notices.push({
      testID: 'party-detached',
      tone: 'info',
      title: strings.party.detachedTitle,
      message: strings.party.detachedBody,
      actionLabel: strings.party.rejoinPlayback,
      onAction: () => partySession().rejoinPlayback(),
    });
  }
  if (session.autoDj && !session.autoDj.error) {
    notices.push({ testID: 'party-auto-dj-status', tone: 'info', message: wave2Strings.party2.autoDjLoading });
  }
  if (!party.is_host && !session.detached && !session.controlOnly) {
    notices.push({
      testID: 'party-follow-hint',
      tone: 'info',
      message: sharedControl ? strings.party.sharedControlHint : strings.party.followHint,
    });
  }

  const headerAndNotices = (
    <>
      <PartyHeader
        party={party}
        phase={session.phase}
        leaving={leaving}
        ending={ending}
        locked={locked}
        controlOnly={session.controlOnly}
        tv={tv.isTv}
        preferredFocus={!(hasCurrent && sharedControl)}
        onShare={share}
        onLeave={leave}
        onEnd={party.is_host ? endJam : undefined}
        onRename={
          // Renaming needs typing: phone only.
          party.is_host && !tv.isTv
            ? (nextName) =>
                run(
                  'rename',
                  strings.party.renameFailed,
                  async () => {
                    await partySession().updateSettings({ name: nextName });
                  },
                )
            : undefined
        }
        onToggleGuestsCanControl={
          party.is_host
            ? (enabled) =>
                run(
                  'guests-control',
                  strings.party.settingsFailed,
                  async () => {
                    await partySession().updateSettings({ guests_can_control: enabled });
                  },
                )
            : undefined
        }
        onToggleAutoDj={
          party.is_host
            ? (enabled) =>
                run(
                  'auto-dj',
                  strings.party.settingsFailed,
                  async () => {
                    await partySession().updateSettings({ auto_dj: enabled });
                  },
                )
            : undefined
        }
        onFillAutoDj={
          party.is_host
            ? () =>
                run(
                  'fill-auto-dj',
                  wave2Strings.party2.fillAutoDjFailed,
                  async () => {
                    if (!musicRepository.fillPartyAutoDj) {
                      throw new Error('Auto-DJ fill endpoint unavailable');
                    }
                    await musicRepository.fillPartyAutoDj(party.code, 5);
                  },
                )
            : undefined
        }
        fillingAutoDj={pending === 'fill-auto-dj'}
        onSaveAsPlaylist={tv.isTv ? undefined : () => setSaveSheetOpen(true)}
        onOpenKiosk={() => setKioskOpen(true)}
        onToggleControlOnly={
          !party.is_host
            ? (enabled) => partySession().setControlOnly(enabled)
            : undefined
        }
      />
      <PartyNoticeStack notices={notices} />
      {session.phase === 'stale' || exitFailedFor === code ? (
        <ActionButton
          testID="party-disconnect"
          label={strings.party.disconnectHere}
          variant="secondary"
          disabled={locked}
          onPress={() => Alert.alert(strings.party.disconnectHere, strings.party.disconnectHint, [
            { text: strings.party.leaveStay, style: 'cancel' },
            {
              text: strings.party.disconnectHere,
              onPress: () => {
                const active = partySession();
                if (!busy.current && active.activePartyCode() === code) active.disconnectHere();
              },
            },
          ])}
        />
      ) : null}
    </>
  );

  const nowPlayingSection = hasCurrent ? (
    <ConnectedPartyNowPlayingCard
      tv={tv.isTv}
      party={party}
      buffering={buffering}
      locked={locked}
      onPrev={() =>
        run(
          'control:prev',
          strings.party.playbackControlFailed,
          () => partySession().controlPrev(),
        )
      }
      onTogglePlay={() =>
        run(
          'control:toggle',
          strings.party.playbackControlFailed,
          () => partySession().controlTogglePlay(),
        )
      }
      onNext={() =>
        run(
          'control:next',
          strings.party.playbackControlFailed,
          () => partySession().controlNext(),
        )
      }
    />
  ) : null;

  const playbackSection = (
    <View style={styles.section}>
      {nowPlayingSection}
      <PartyInteractionBar
        party={party}
        locked={locked}
        votingSkip={pending === 'vote-skip'}
        onVoteSkip={handleVoteSkip}
        onReact={handleReact}
        tv={tv.isTv}
      />
    </View>
  );

  const historyRows = historyEntries.map(({ entry, index }) => renderQueueRow(entry.id, index, entry.title));
  const queueSection = (
    <View style={tv.isTv ? styles.upNext : styles.section}>
      <View style={styles.sectionHeader}>
        <SectionHeader
          title={hasCurrent ? strings.party.upNextTitle : strings.party.queueTitle}
          padded={false}
        />
      </View>
      {party.tracks.length === 0 ? (
        <EmptyState
          testID="party-queue-empty"
          layout="inline"
          icon="playlist-music"
          title={strings.party.queueEmpty}
        />
      ) : (
        <>
          {upcomingEntries.map(({ entry, index }) => renderQueueRow(entry.id, index, entry.title))}
          {historyEntries.length > 0 && tv.isTv ? (
            <View style={styles.historyBlock}>
              <View style={styles.sectionHeader}>
                <SectionHeader title={strings.party.playedEarlierTitle} padded={false} />
              </View>
              {historyRows}
            </View>
          ) : null}
          {historyEntries.length > 0 && !tv.isTv ? (
            <View style={styles.historyBlock}>
              <View style={styles.historyToggle}>
                <QueueHistoryToggle
                  testID="party-history-toggle"
                  title={strings.party.playedEarlierTitle}
                  count={historyEntries.length}
                  expanded={historyExpanded}
                  onToggle={() => setHistoryExpanded(!historyExpanded)}
                />
              </View>
              {historyExpanded ? historyRows : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );

  const searchSection = (
    <View
      testID="party-search-section"
      style={styles.section}
      onLayout={(event) => {
        searchTop.current = event.nativeEvent.layout.y;
      }}
    >
      <View style={styles.sectionHeader}>
        <SectionHeader title={strings.party.searchLabel} padded={false} />
      </View>
      <SearchField
        testID="party-search-input"
        label={strings.party.searchLabel}
        placeholder={strings.party.searchPlaceholder}
        value={search.query}
        onChangeText={setQuery}
        // The results open below the field: move it to the top, clear of the keyboard.
        onFocus={() => scrollRef.current?.scrollTo({ y: searchTop.current, animated: true })}
        maxLength={200}
        style={styles.searchInput}
      />
      {search.loading ? (
        <View testID="party-search-loading" style={styles.inlineStatus}>
          <ActivityIndicator color={colors.accent} />
          <AppText variant="callout" color="secondary">{strings.party.searching}</AppText>
        </View>
      ) : null}
      {search.error !== null ? (
        <PartyNotice
          testID="party-search-error"
          tone="danger"
          message={strings.party.searchFailed(search.error)}
          actionLabel={strings.party.reload}
          onAction={retrySearch}
        />
      ) : null}
      {!search.loading
        && search.error === null
        && search.query.trim() !== ''
        && !isPartySearchableQuery(search.query) ? (
          <AppText testID="party-search-minimum-hint" variant="callout" color="secondary" style={styles.inlineStatus}>
            {strings.search.minimumQueryHint}
          </AppText>
        ) : null}
      {!search.loading
        && search.error === null
        && isPartySearchableQuery(search.query)
        && search.results.length === 0 ? (
          <AppText testID="party-search-empty" variant="callout" color="secondary" style={styles.inlineStatus}>
            {strings.party.searchEmpty(search.query.trim())}
          </AppText>
        ) : null}
      {search.results.map((track) => (
        <ConnectedPartySearchResultRow
          key={track.id}
          track={track}
          locked={locked}
          adding={pending === `add:${track.id}`}
          addingNext={pending === `next:${track.id}`}
          onPlayNext={() =>
            run(
              `next:${track.id}`,
              (detail) => strings.party.playNextFailed(track.title, detail),
              () => musicRepository.partyAddTrack(party.code, track, 'next'),
              strings.party.playNextAdded(track.title),
            )
          }
          onAdd={() =>
            run(
              `add:${track.id}`,
              (detail) => strings.party.addFailed(track.title, detail),
              () => musicRepository.partyAddTrack(party.code, track, 'end'),
              strings.party.added(track.title),
            )
          }
        />
      ))}
    </View>
  );

  const membersSection = (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <SectionHeader title={strings.party.membersTitle} padded={false} />
      </View>
      <PartyMembers
        members={party.members}
        isHost={party.is_host}
        locked={locked}
        onKick={party.is_host && !tv.isTv ? kickMember : undefined}
        onTransferHost={party.is_host && !tv.isTv ? transferHost : undefined}
      />
    </View>
  );

  const modals = (
    <>
      <PartySavePlaylistSheet
        visible={saveSheetOpen}
        party={party}
        saving={pending === 'save-playlist'}
        onClose={() => setSaveSheetOpen(false)}
        onSave={handleSaveAsPlaylist}
      />
      {tv.isTv ? null : (
        <PartyTrackActionsSheet
          party={party}
          entryId={actionsFor}
          locked={locked}
          onClose={() => setActionsFor(null)}
          onMove={moveTrack}
          onRemove={removeTrack}
        />
      )}
      <PartyKioskModal
        visible={kioskOpen}
        party={party}
        joinUrl={partyInviteUrl(getCurrentApiBase(), party.code)}
        onClose={() => setKioskOpen(false)}
      />
    </>
  );

  if (tv.isTv) {
    // One column for the remote: playback first. Adding songs needs typing, so
    // the search section stays on the phone.
    return (
      <TvFocusScope scope="party">
        <ScrollView
          testID="party-screen"
          style={styles.screen}
          contentContainerStyle={{ paddingBottom: bottomInset }}
        >
          {headerAndNotices}
          {playbackSection}
          {queueSection}
          {membersSection}
        </ScrollView>
        {modals}
      </TvFocusScope>
    );
  }

  return (
    <View style={styles.screen}>
      <ScrollView
        ref={scrollRef}
        testID="party-screen"
        style={styles.screen}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        keyboardShouldPersistTaps="handled"
      >
        {headerAndNotices}
        {playbackSection}
        {searchSection}
        {queueSection}
        {membersSection}
      </ScrollView>
      <KeyboardSpacer />
      <PartyBottomSafeSpacer />
      {modals}
    </View>
  );
}

/** A party link whose code cannot be valid. */
export function InvalidPartyLink({ onClose }: { onClose: () => void }) {
  return (
    <View testID="party-invalid-link" style={styles.centered}>
      <AppText variant="title" align="center" accessibilityRole="header">
        {strings.party.invalidCodeTitle}
      </AppText>
      <AppText color="secondary" align="center" accessibilityRole="alert">
        {strings.party.invalidCodeBody}
      </AppText>
      <ActionButton testID="party-invalid-link-back" label={strings.party.back} onPress={onClose} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
    padding: spacing.xl,
    backgroundColor: colors.background,
  },
  section: { paddingTop: layout.sectionGap },
  upNext: { paddingTop: layout.stackGap },
  historyBlock: { paddingTop: layout.stackGap },
  historyToggle: { paddingHorizontal: layout.pagePadding - spacing.xs },
  sectionHeader: { paddingHorizontal: layout.pagePadding, paddingBottom: layout.headerGap },
  searchInput: { marginHorizontal: layout.pagePadding },
  inlineStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: layout.pagePadding,
    paddingTop: spacing.md,
  },
});
