import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { GuestKaraokeAction } from '../../api/guestParty';
import type { PartyKaraoke, PartyState } from '../../api/types';
import { useKaraokeCopy } from '../../party/karaokeCopy';
import { spacing } from '../../theme';
import { ActionButton, AppText, SearchField } from '../ui';

export function KaraokeSingers({ room, tv = false }: { room: PartyKaraoke; tv?: boolean }) {
  const s = useKaraokeCopy();
  const { current } = room;
  const next = room.queue[0];
  return (
    <>
      <View accessibilityLiveRegion="polite">
        <AppText color="accent" variant="label">{s.current}</AppText>
        <AppText variant={tv ? 'display' : 'hero'} testID="karaoke-now">{current?.singer ?? s.noOne}</AppText>
        {current ? <AppText variant="bodyStrong">{current.song.title} · {current.song.artist}</AppText> : null}
      </View>
      <View accessibilityLiveRegion="polite">
        <AppText color="accent" variant="label">{s.next}</AppText>
        <AppText variant={tv ? 'hero' : 'section'} testID="karaoke-next">{next?.singer ?? s.noNext}</AppText>
        {next ? <AppText color="secondary">{next.song.title} · {next.song.artist}</AppText> : null}
      </View>
      <AppText variant="callout" color="secondary">{s.wait}</AppText>
    </>
  );
}

interface Props {
  party: PartyState;
  blocked: boolean;
  act: (action: GuestKaraokeAction, target: string) => void;
}

/** The same restricted song picker for signed-in listeners, hosts and nickname-only guests. */
export function KaraokeRequests({ party, blocked, act }: Props) {
  const s = useKaraokeCopy();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  if (!party.karaoke) throw new Error(s.notSupported);
  const { current, queue, songs } = party.karaoke;
  const host = party.is_host;
  const firstOwn = queue.findIndex(turn => turn.singer_key === party.viewer_key);
  const collapsible = queue.length > 4;
  const mine = new Set([current, ...queue].filter(t => t?.singer_key === party.viewer_key).map(t => t!.song.track_id));
  const term = query.trim().toLowerCase();
  const results = songs.filter(t => (t.title + ' ' + t.artist).toLowerCase().includes(term));
  return (
    <>
      {queue.length > 0 ? (
        <View style={styles.details}>
          <AppText variant="section">{s.line} · {queue.length}</AppText>
          {queue.map((turn, i) => collapsible && !expanded && i >= 3 && i !== firstOwn ? null : (
            <View style={styles.header} key={turn.id} testID={'karaoke-turn-' + turn.id}>
              <AppText variant="label" color="accent">{i + 1}</AppText>
              <View style={styles.flex}>
                <AppText variant="bodyStrong">{turn.singer}</AppText>
                <AppText variant="callout" color="secondary">{turn.song.title} · {turn.song.artist}</AppText>
              </View>
              {host || turn.singer_key === party.viewer_key ? (
                <ActionButton variant="ghost" label={turn.singer_key === party.viewer_key ? s.withdraw : s.remove}
                  disabled={blocked} onPress={() => void act('remove', turn.id)} />
              ) : null}
            </View>
          ))}
          {collapsible ? (
            <ActionButton variant="ghost" testID="karaoke-queue-toggle" label={expanded ? s.lessRequests : s.allRequests}
              onPress={() => setExpanded(value => !value)} />
          ) : null}
        </View>
      ) : null}
      <View style={styles.details}>
        <AppText variant="section">{s.ready} · {songs.length}</AppText>
        <SearchField testID="karaoke-filter" value={query} onChangeText={setQuery} label={s.filter} placeholder={s.filter} />
        {!results.length ? <AppText color="secondary">{s.noMatches}</AppText> : null}
        {results.map(song => (
          <View style={styles.header} key={song.track_id}>
            <View style={styles.flex}>
              <AppText variant="bodyStrong">{song.title}</AppText>
              <AppText variant="caption" color="secondary">{song.artist}</AppText>
            </View>
            <ActionButton variant="secondary" label={mine.has(song.track_id) ? s.added : s.wish}
              accessibilityLabel={(mine.has(song.track_id) ? s.added : s.wish) + ' ' + song.title}
              testID={'karaoke-request-' + song.track_id} disabled={blocked || mine.has(song.track_id)}
              onPress={() => void act('request', song.track_id)} />
          </View>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  flex: { flex: 1 },
  details: { gap: spacing.sm },
});
