import React, { useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../../auth/AuthContext';
import { getCurrentApiBase } from '../../config';
import { musicCacheScope } from '../../data';
import { musicRepository } from '../../data/repositories';
import { useKaraokeCopy } from '../../party/karaokeCopy';
import { partyErrorDetail } from '../../party/partyErrors';
import { partySession } from '../../party/partyRuntime';
import { colors, layout, radii, spacing } from '../../theme';
import { ActionButton, AppText, Artwork, PressableScale, SearchField } from '../ui';

interface Props {
  onCancel: () => void;
  onCreated: (code: string) => void;
}

export function KaraokeSetup({ onCancel, onCreated }: Props) {
  const s = useKaraokeCopy();
  const { user } = useAuth();
  if (!user) throw new Error(s.signIn);
  const userId = user.id;
  const scope = musicCacheScope(getCurrentApiBase(), userId);
  const active = useRef<string | null>(null);
  useEffect(() => {
    active.current = scope;
    return () => { active.current = null; };
  }, [scope]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const [error, setError] = useState('');
  const library = useQuery({
    queryKey: ['music', 'karaoke', scope, 'songs'],
    queryFn: ({ signal }) => musicRepository.getKaraokeSongs(signal),
    staleTime: 0,
    gcTime: 0,
  });
  const songs = library.data ?? [];
  const selected = songs.filter(t => picked.has(t.id)).map(t => t.id);
  const all = selected.length === songs.length || selected.length === 200;
  const results = songs.filter(t => (t.title + ' ' + t.artist).toLowerCase().includes(query.trim().toLowerCase()));

  async function create() {
    if (!selected.length || guard.current) return;
    guard.current = true;
    setBusy(true);
    setError('');
    try {
      const room = await musicRepository.createKaraokeJam(selected);
      if (active.current !== scope || musicCacheScope(getCurrentApiBase(), userId) !== scope) return;
      if (!room.karaoke || !room.is_host || room.viewer_key !== 'u:' + userId || room.tracks.length) {
        throw new Error(s.notSupported);
      }
      partySession().enter(room.code, room);
      onCreated(room.code);
    } catch (cause) {
      setError(partyErrorDetail(cause));
      setBusy(false);
      guard.current = false;
    }
  }

  return (
    <View testID="karaoke-setup" style={styles.container}>
      <View style={styles.row}>
        <AppText accessibilityRole="header" variant="title" style={styles.fill}>{s.title}</AppText>
        <ActionButton variant="ghost" label={s.cancel} onPress={onCancel} disabled={busy} />
      </View>
      <AppText color="secondary" variant="callout">{s.intro}</AppText>
      {library.isPending ? <AppText>{s.loading}</AppText> : null}
      {library.isSuccess && !songs.length ? <AppText>{s.empty}</AppText> : null}
      {error || library.isError ? (
        <View style={styles.row}>
          <AppText accessibilityRole="alert" color="danger" style={styles.fill}>
            {error || partyErrorDetail(library.error)}
          </AppText>
          <ActionButton label={s.refresh} variant="secondary" onPress={() => void library.refetch()} />
        </View>
      ) : null}
      {songs.length ? (
        <>
          <View style={styles.row}>
            <AppText variant="label" style={styles.fill}>{s.choose} · {selected.length}/{songs.length}</AppText>
            <ActionButton label={all ? s.none : s.selectAll} testID="karaoke-select-all" variant="ghost" disabled={busy}
              onPress={() => setPicked(new Set(all ? [] : songs.slice(0, 200).map(t => t.id)))} />
          </View>
          {songs.length > 200 ? <AppText variant="caption" color="secondary">{s.limit}</AppText> : null}
          <SearchField label={s.filter} placeholder={s.filter} value={query} onChangeText={setQuery} />
          <ScrollView keyboardShouldPersistTaps="handled" style={styles.list}>
            {!results.length ? <AppText color="secondary">{s.noMatches}</AppText> : null}
            {results.map(track => (
              <PressableScale
                key={track.id}
                testID={'karaoke-share-' + track.id}
                accessibilityLabel={track.title + ', ' + track.artist}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: picked.has(track.id) }}
                style={[styles.row, styles.song]}
                disabled={busy || (!picked.has(track.id) && selected.length >= 200)}
                onPress={() => {
                  const next = new Set(picked);
                  if (next.has(track.id)) next.delete(track.id);
                  else next.add(track.id);
                  setPicked(next);
                }}
              >
                <Artwork uri={track.cover} size={layout.artwork.xs} />
                <View style={styles.fill}>
                  <AppText numberOfLines={1} variant="bodyStrong">{track.title}</AppText>
                  <AppText numberOfLines={1} variant="caption" color="secondary">{track.artist}</AppText>
                </View>
                <View style={[styles.box, picked.has(track.id) && styles.selected]} />
              </PressableScale>
            ))}
          </ScrollView>
          <ActionButton label={s.create} testID="karaoke-create" fullWidth disabled={!selected.length || library.isFetching}
            variant="accent" busy={busy} onPress={() => void create()} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { padding: layout.pagePadding, gap: spacing.sm, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fill: { flex: 1 },
  list: { flexShrink: 1, minHeight: 88 },
  song: { paddingVertical: spacing.xs, paddingHorizontal: spacing.xxs },
  box: { width: 21, height: 21, borderRadius: radii.sm, borderWidth: 2, borderColor: colors.textMuted },
  selected: { backgroundColor: colors.accent, borderColor: colors.accentSoft },
});
