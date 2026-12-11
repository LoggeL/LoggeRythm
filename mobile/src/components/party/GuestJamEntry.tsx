import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import {
  getGuestPartyState,
  guestAddPartyTrack,
  guestLeaveParty,
  guestSearchTracks,
  joinPartyAsGuest,
  type GuestPartySession,
} from '../../api/guestParty';
import { guestSearchCache } from '../../api/guestSearchCache';
import { trackArtistLabel } from '../../api/trackArtists';
import type { PartyState, Track } from '../../api/types';
import { normalizeSignInApiBase } from '../../config';
import { strings } from '../../localization';
import { normalizePartyCode } from '../../party/partyCode';
import { partyAccessNotice, partyErrorDetail } from '../../party/partyErrors';
import { isViewerKickedFromParty } from '../../party/partyModel';
import { colors, layout, metrics, radii, spacing, typography } from '../../theme';
import { ActionButton, AppText, Artwork, IconButton } from '../ui';

export interface GuestJamEntryProps {
  serverUrl: string;
  disabled?: boolean;
}

const SEARCH_DEBOUNCE_MS = 280;
type GuestAction = 'refresh' | 'leave' | { add: Track };

/**
 * Signed-out Guest Jam entry & lightweight remote queue controller for mobile
 * and Android TV. Guests join with a 6-character code and nickname, inspect
 * the live Jam queue, and search + add tracks without creating an account.
 */
export function GuestJamEntry({ serverUrl, disabled = false }: GuestJamEntryProps) {
  const [open, setOpen] = useState(false);
  const [boundServerUrl, setBoundServerUrl] = useState(serverUrl);
  const [code, setCode] = useState('');
  const [nickname, setNickname] = useState('');
  const [pending, setPending] = useState<'join' | GuestAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<GuestPartySession | null>(null);
  const [party, setParty] = useState<PartyState | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [results, setResults] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [canDisconnect, setCanDisconnect] = useState(false);
  const generation = useRef(0);
  const busy = pending !== null;
  const joining = pending === 'join';
  const leaving = pending === 'leave';

  useEffect(() => () => {
    // Requests bound to an old server must never repopulate its guest queue.
    generation.current += 1;
  }, [serverUrl]);

  if (boundServerUrl !== serverUrl) {
    setBoundServerUrl(serverUrl);
    guestSearchCache.clear();
    setCanDisconnect(false);
    setPending(null);
    setSearching(false);
    setError(null);
    if (session !== null || party !== null) {
      setSession(null);
      setParty(null);
      setSearchQuery('');
      setResults([]);
    }
  }

  const clearGuest = (activeSession: GuestPartySession, notice: string | null) => {
    generation.current += 1;
    guestSearchCache.clear(activeSession.origin);
    setSession(null);
    setParty(null);
    setCode('');
    setSearchQuery('');
    setResults([]);
    setSearching(false);
    setCanDisconnect(false);
    setPending(null);
    setError(notice);
  };

  const applyPartyState = (latest: PartyState, activeSession: GuestPartySession) => {
    if (latest.ended || isViewerKickedFromParty(latest)) {
      clearGuest(activeSession, latest.ended ? strings.party.endedNotice : strings.party.kickedNotice);
      return;
    }
    setCanDisconnect(false);
    setSession(activeSession);
    setParty(latest);
  };

  const trimmedSearchQuery = searchQuery.trim();
  const searchableQuery = Array.from(trimmedSearchQuery).length >= 2;

  const handleSearchQueryChange = (value: string) => {
    setSearchQuery(value);
    setError(null);
    if (Array.from(value.trim()).length < 2) {
      setResults([]);
      setSearching(false);
    }
  };

  useEffect(() => {
    if (!open || session === null || !searchableQuery) return undefined;
    const request = generation.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      if (request !== generation.current) return;
      setSearching(true);
      setError(null);
      void guestSearchCache
        .search(session.origin, trimmedSearchQuery, guestSearchTracks, controller.signal)
        .then((tracks) => {
          if (!controller.signal.aborted && request === generation.current) setResults(tracks.slice(0, 12));
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted || request !== generation.current) return;
          setError(strings.party.searchFailed(partyErrorDetail(cause)));
        })
        .finally(() => {
          if (!controller.signal.aborted && request === generation.current) setSearching(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, searchableQuery, session, trimmedSearchQuery]);

  const handleJoin = async () => {
    if (joining) return;
    setError(null);
    const normalizedCode = normalizePartyCode(code);
    if (normalizedCode === null) {
      setError(strings.party.joinInvalidCode);
      return;
    }
    const trimmedNickname = nickname.trim();
    if (trimmedNickname.length === 0) {
      setError(strings.party.guestNicknameRequired);
      return;
    }
    let normalizedServer: string;
    try {
      normalizedServer = normalizeSignInApiBase(serverUrl);
    } catch {
      setError(strings.auth.serverInvalid);
      return;
    }
    setPending('join');
    const request = generation.current;
    try {
      const joined = await joinPartyAsGuest(normalizedCode, trimmedNickname, normalizedServer);
      if (request !== generation.current) return;
      setSearchQuery('');
      setResults([]);
      applyPartyState(joined.state, joined.session);
    } catch (cause) {
      if (request === generation.current) setError(strings.party.joinFailed(partyErrorDetail(cause)));
    } finally {
      if (request === generation.current) setPending(null);
    }
  };

  // All room requests share the same access check. Catalog search is separate:
  // a failed search does not tell us anything about the guest's membership.
  const runGuestAction = async (action: GuestAction) => {
    if (session === null || busy) return;
    const request = generation.current;
    setPending(action);
    setError(null);
    let describeError = strings.party.loadFailed;
    try {
      if (action === 'leave') {
        describeError = strings.party.leaveFailed;
        await guestLeaveParty(session);
        if (request !== generation.current) return;
        clearGuest(session, null);
        setOpen(false);
        return;
      }
      if (action !== 'refresh') {
        describeError = (detail) => strings.party.addFailed(action.add.title, detail);
        await guestAddPartyTrack(session, action.add);
        if (request !== generation.current) return;
        AccessibilityInfo.announceForAccessibility(strings.party.added(action.add.title));
        describeError = strings.party.loadFailed;
      }
      const latest = await getGuestPartyState(session);
      if (request === generation.current) applyPartyState(latest, session);
    } catch (cause) {
      if (request !== generation.current) return;
      const notice = partyAccessNotice(cause, 'guest');
      if (notice !== null) {
        clearGuest(session, notice);
      } else {
        setError(describeError(partyErrorDetail(cause)));
        setCanDisconnect(true);
      }
    } finally {
      if (request === generation.current) setPending(null);
    }
  };

  const closeModal = () => {
    if (joining || leaving) return;
    setOpen(false);
  };

  return (
    <>
      <ActionButton
        testID="login-guest-jam"
        label={strings.party.guestJoinButton}
        icon="account-group-outline"
        variant="secondary"
        fullWidth
        disabled={disabled}
        onPress={() => {
          setError(null);
          setOpen(true);
        }}
      />

      <Modal
        testID="guest-jam-modal"
        visible={open}
        animationType="slide"
        transparent
        onRequestClose={closeModal}
      >
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <View style={styles.header}>
              <View style={styles.headerCopy}>
                <AppText accessibilityRole="header" variant="section" numberOfLines={1}>
                  {party !== null
                    ? (party.name || strings.party.defaultName)
                    : strings.party.guestJoinTitle}
                </AppText>
                <AppText variant="caption" color="secondary" numberOfLines={1}>
                  {party !== null
                    ? `${party.code} · ${strings.party.memberCount(party.members.length)}`
                    : strings.party.guestJoinSubtitle}
                </AppText>
              </View>
              {party !== null ? (
                <IconButton
                  testID="guest-jam-refresh"
                  icon="refresh"
                  variant="tonal"
                  busy={pending === 'refresh'}
                  disabled={busy}
                  accessibilityLabel={strings.party.reload}
                  onPress={() => runGuestAction('refresh')}
                />
              ) : null}
              <IconButton
                testID="guest-jam-close"
                icon="close"
                variant="tonal"
                disabled={joining || leaving}
                accessibilityLabel={strings.common.dismiss}
                onPress={closeModal}
              />
            </View>

            {error !== null ? (
              <AppText
                testID="guest-jam-error"
                accessibilityRole="alert"
                accessibilityLiveRegion="assertive"
                variant="callout"
                color="danger"
              >
                {error}
              </AppText>
            ) : null}

            {session === null || party === null ? (
              <View style={styles.form}>
                <View style={styles.field}>
                  <AppText variant="label" color="secondary">
                    {strings.party.joinCodeLabel}
                  </AppText>
                  <TextInput
                    testID="guest-jam-code-input"
                    accessibilityLabel={strings.party.joinCodeLabel}
                    placeholder={strings.party.joinCodePlaceholder}
                    placeholderTextColor={colors.textMuted}
                    selectionColor={colors.accent}
                    value={code}
                    onChangeText={(value) => setCode(value.toUpperCase())}
                    autoCapitalize="characters"
                    autoCorrect={false}
                    maxLength={6}
                    editable={!joining}
                    returnKeyType="next"
                    style={styles.input}
                  />
                </View>

                <View style={styles.field}>
                  <AppText variant="label" color="secondary">
                    {strings.party.guestNicknameLabel}
                  </AppText>
                  <TextInput
                    testID="guest-jam-nickname-input"
                    accessibilityLabel={strings.party.guestNicknameLabel}
                    placeholder={strings.party.guestNicknamePlaceholder}
                    placeholderTextColor={colors.textMuted}
                    selectionColor={colors.accent}
                    value={nickname}
                    onChangeText={setNickname}
                    maxLength={40}
                    editable={!joining}
                    returnKeyType="done"
                    onSubmitEditing={() => void handleJoin()}
                    style={styles.input}
                  />
                </View>

                <ActionButton
                  testID="guest-jam-submit"
                  label={joining ? strings.party.guestJoining : strings.party.joinSubmit}
                  icon="login"
                  variant="primary"
                  fullWidth
                  busy={joining}
                  disabled={joining}
                  onPress={handleJoin}
                />
              </View>
            ) : (
              <ScrollView
                testID="guest-jam-body"
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                style={styles.scroll}
                contentContainerStyle={styles.body}
              >
                <TextInput
                  testID="guest-jam-search-input"
                  accessibilityLabel={strings.party.searchLabel}
                  placeholder={strings.party.searchPlaceholder}
                  placeholderTextColor={colors.textMuted}
                  selectionColor={colors.accent}
                  value={searchQuery}
                  onChangeText={handleSearchQueryChange}
                  returnKeyType="search"
                  style={styles.input}
                />

                {searching ? (
                  <View style={styles.loading}>
                    <ActivityIndicator color={colors.accent} size="small" />
                  </View>
                ) : null}

                {results.length > 0 ? (
                  <View testID="guest-jam-search-results" style={styles.section}>
                    {results.map((track) => (
                      <View
                        key={track.id}
                        testID={`guest-jam-result-${track.id}`}
                        style={styles.trackRow}
                      >
                        <Artwork uri={track.cover} size={layout.artwork.sm} icon="music-note" />
                        <View style={styles.trackCopy}>
                          <AppText variant="bodyStrong" numberOfLines={1}>{track.title}</AppText>
                          <AppText variant="caption" color="secondary" numberOfLines={1}>
                            {trackArtistLabel(track)}
                          </AppText>
                        </View>
                        <IconButton
                          testID={`guest-jam-add-${track.id}`}
                          icon="plus"
                          variant="tonal"
                          busy={pending !== null && typeof pending === 'object' && pending.add.id === track.id}
                          disabled={busy}
                          accessibilityLabel={strings.party.add(track.title)}
                          onPress={() => runGuestAction({ add: track })}
                        />
                      </View>
                    ))}
                  </View>
                ) : null}

                <View testID="guest-jam-queue" style={styles.section}>
                  <AppText variant="overline" color="muted">
                    {strings.party.queueTitle}
                  </AppText>
                  {party.tracks.length === 0 ? (
                    <AppText variant="callout" color="secondary">
                      {strings.party.queueEmpty}
                    </AppText>
                  ) : (
                    party.tracks.map((item, index) => (
                      <View
                        key={item.id}
                        testID={`guest-jam-queue-${item.id}`}
                        style={styles.trackRow}
                      >
                        <Artwork uri={item.cover} size={layout.artwork.xs} icon="music-note" />
                        <View style={styles.trackCopy}>
                          <AppText
                            variant="bodyStrong"
                            color={index === party.current_index ? 'accent' : 'primary'}
                            numberOfLines={1}
                          >
                            {item.title}
                          </AppText>
                          <AppText variant="caption" color="secondary" numberOfLines={1}>
                            {`${trackArtistLabel(item)} · ${strings.party.addedBy(item.added_by)}`}
                          </AppText>
                        </View>
                      </View>
                    ))
                  )}
                </View>

                <ActionButton
                  testID="guest-jam-leave"
                  label={leaving ? strings.party.leaving : strings.party.guestLeave}
                  icon="logout"
                  variant="danger"
                  fullWidth
                  busy={leaving}
                  disabled={busy}
                  onPress={() => runGuestAction('leave')}
                />
                {canDisconnect ? (
                  <View style={styles.field}>
                    <AppText variant="caption" color="secondary">{strings.party.disconnectHint}</AppText>
                    <ActionButton
                      testID="guest-jam-disconnect"
                      label={strings.party.disconnectHere}
                      variant="secondary"
                      fullWidth
                      disabled={busy}
                      onPress={() => clearGuest(session, strings.party.disconnectedNotice)}
                    />
                  </View>
                ) : null}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: colors.scrim,
  },
  sheet: {
    maxHeight: '85%',
    backgroundColor: colors.surface,
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    borderTopWidth: 1,
    borderColor: colors.hairline,
    padding: spacing.lg,
    gap: spacing.md,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  headerCopy: { flex: 1, minWidth: 0, gap: spacing.xxs / 2 },
  form: { gap: spacing.md },
  field: { gap: spacing.xs },
  input: {
    ...typography.body,
    minHeight: metrics.minimumTouchTarget,
    color: colors.textPrimary,
    paddingHorizontal: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  scroll: { flexGrow: 0 },
  body: { gap: spacing.md, paddingBottom: spacing.md },
  loading: { paddingVertical: spacing.xs, alignItems: 'center' },
  section: { gap: spacing.xs },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: metrics.minimumTouchTarget,
  },
  trackCopy: { flex: 1, minWidth: 0 },
});
