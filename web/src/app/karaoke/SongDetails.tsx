"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { KaraokeLibraryEntry } from "@/types";
import { formatTime } from "@/lib/format";
import { formatDate } from "@/lib/i18n";
import { formatKaraokeStorageBytes, KARAOKE_LIBRARY_QUERY_KEY, vocalRange } from "@/lib/karaoke/library";
import { midiToNoteName } from "@/lib/karaoke/scoring";
import { trackArtistLabel } from "@/lib/trackArtists";
import { userMessage } from "@/lib/userMessage";
import { useStrings } from "@/hooks/useStrings";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import Modal from "@/components/Modal";
import { RefreshIcon, TrashIcon } from "@/components/icons";
import { songbookStrings } from "./songbookStrings";

export default function SongDetails({ entry, onClose }: {
  entry: KaraokeLibraryEntry;
  onClose: () => void;
}) {
  const strings = useStrings(songbookStrings);
  const s = strings.details;
  const { track, prepared_at, storage_bytes, word_alignment, lyrics_source, pitch_summary } = entry;
  const pitch = vocalRange(entry);
  const queryClient = useQueryClient();
  const deletePrepared = useKaraokeQueueStore((s) => s.deletePrepared);
  const reprepareTrack = useKaraokeQueueStore((s) => s.reprepareTrack);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      if (confirmDelete) await deletePrepared(String(track.id), track.title);
      else await reprepareTrack(track);
      void queryClient.invalidateQueries({ queryKey: KARAOKE_LIBRARY_QUERY_KEY });
      onClose();
    } catch (cause) {
      setError(userMessage(cause));
      setBusy(false);
    }
  }

  return (
    <Modal
      key={confirmDelete ? "confirm" : "details"}
      open
      title={confirmDelete ? s.deleteTitle : track.title}
      description={confirmDelete ? (
        <>{s.deleteBefore}<strong>{s.deleteQuoted(track.title)}</strong>{s.deleteAfter}</>
      ) : trackArtistLabel(track)}
      onClose={() => { if (!busy) onClose(); }}
      footer={confirmDelete ? (
        <>
          <button type="button" className="action-secondary" data-dialog-autofocus disabled={busy} onClick={() => setConfirmDelete(false)}>
            {s.cancel}
          </button>
          <button type="button" className="action-secondary action-danger" disabled={busy} onClick={() => void submit()}>
            {busy ? s.deleting : s.deleteForever}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="action-secondary action-danger"
            aria-label={s.deleteLabel(track.title)}
            disabled={busy}
            onClick={() => {
              setError(null);
              setConfirmDelete(true);
            }}
          >
            <TrashIcon width={15} height={15} /> {s.delete}
          </button>
          <button
            type="button"
            className="action-secondary"
            aria-label={s.recomputeLabel(track.title)}
            disabled={busy}
            onClick={() => void submit()}
          >
            <RefreshIcon width={15} height={15} /> {busy ? s.starting : s.recompute}
          </button>
        </>
      )}
    >
      {error && <p role="alert" className="error-panel mb-3 break-words">{error}</p>}
      {!confirmDelete && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm text-muted [&>dd]:text-right [&>dd]:text-foreground [&>dd]:[overflow-wrap:anywhere]">
          {track.album && <><dt>{s.album}</dt><dd>{track.album}</dd></>}
          {track.duration_sec > 0 && <><dt>{s.duration}</dt><dd>{formatTime(track.duration_sec)}</dd></>}
          {pitch && <><dt>{strings.range}</dt><dd>{strings.noteRange(midiToNoteName(pitch.min_midi), midiToNoteName(pitch.max_midi))}</dd></>}
          {pitch_summary && (
            <>
              <dt>{s.notes}</dt>
              <dd>{s.noteCount(pitch_summary.note_count, pitch_summary.golden_count)}</dd>
            </>
          )}
          {lyrics_source && (
            <>
              <dt>{s.lyricsSource}</dt>
              <dd>
                {lyrics_source === "karaoke-ref-aligned"
                  ? s.referenceAligned
                  : lyrics_source === "karaoke-vocal-asr" ? s.fromVocals : lyrics_source}
              </dd>
            </>
          )}
          {word_alignment && word_alignment.text_lines > 0 && (
            <>
              <dt>{s.wordTimed}</dt>
              <dd>{s.alignedLines(word_alignment.aligned_lines, word_alignment.text_lines)}</dd>
            </>
          )}
          {prepared_at && <><dt>{s.preparedAt}</dt><dd>{formatDate(prepared_at, { dateStyle: "medium" })}</dd></>}
          {storage_bytes != null && <><dt>{s.storage}</dt><dd>{formatKaraokeStorageBytes(storage_bytes)}</dd></>}
        </dl>
      )}
    </Modal>
  );
}
