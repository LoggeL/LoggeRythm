"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { KaraokeLibraryEntry } from "@/types";
import { formatTime } from "@/lib/format";
import { formatKaraokeStorageBytes, KARAOKE_LIBRARY_QUERY_KEY, vocalRange } from "@/lib/karaoke/library";
import { midiToNoteName } from "@/lib/karaoke/scoring";
import { trackArtistLabel } from "@/lib/trackArtists";
import { userMessage } from "@/lib/userMessage";
import { useKaraokeQueueStore } from "@/store/karaokeQueue";
import Modal from "@/components/Modal";
import { RefreshIcon, TrashIcon } from "@/components/icons";

const dateFormat = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });

export default function SongDetails({ entry, onClose }: {
  entry: KaraokeLibraryEntry;
  onClose: () => void;
}) {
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
      title={confirmDelete ? "Karaoke-Daten löschen?" : track.title}
      description={confirmDelete ? (
        <>Die getrennten Tonspuren, Noten und synchronisierten Songtexte für <strong>„{track.title}“</strong> werden für alle auf diesem Server gelöscht. Der Titel bleibt in der Musikbibliothek.</>
      ) : trackArtistLabel(track)}
      onClose={() => { if (!busy) onClose(); }}
      footer={confirmDelete ? (
        <>
          <button type="button" className="action-secondary" data-dialog-autofocus disabled={busy} onClick={() => setConfirmDelete(false)}>
            Abbrechen
          </button>
          <button type="button" className="action-secondary action-danger" disabled={busy} onClick={() => void submit()}>
            {busy ? "Wird gelöscht…" : "Endgültig löschen"}
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            className="action-secondary action-danger"
            aria-label={`Karaoke-Daten für ${track.title} löschen`}
            disabled={busy}
            onClick={() => {
              setError(null);
              setConfirmDelete(true);
            }}
          >
            <TrashIcon width={15} height={15} /> Löschen
          </button>
          <button
            type="button"
            className="action-secondary"
            aria-label={`${track.title} für Karaoke neu berechnen`}
            disabled={busy}
            onClick={() => void submit()}
          >
            <RefreshIcon width={15} height={15} /> {busy ? "Wird gestartet…" : "Neu berechnen"}
          </button>
        </>
      )}
    >
      {error && <p role="alert" className="error-panel mb-3 break-words">{error}</p>}
      {!confirmDelete && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-3 text-sm text-muted [&>dd]:text-right [&>dd]:text-foreground [&>dd]:[overflow-wrap:anywhere]">
          {track.album && <><dt>Album</dt><dd>{track.album}</dd></>}
          {track.duration_sec > 0 && <><dt>Dauer</dt><dd>{formatTime(track.duration_sec)}</dd></>}
          {pitch && <><dt>Tonumfang</dt><dd>{midiToNoteName(pitch.min_midi)} bis {midiToNoteName(pitch.max_midi)}</dd></>}
          {pitch_summary && (
            <>
              <dt>Noten</dt>
              <dd>{pitch_summary.note_count} · {pitch_summary.golden_count} Gold</dd>
            </>
          )}
          {lyrics_source && (
            <>
              <dt>Textquelle</dt>
              <dd>
                {lyrics_source === "karaoke-ref-aligned"
                  ? "Referenztext mit Gesang abgeglichen"
                  : lyrics_source === "karaoke-vocal-asr" ? "Aus Gesang erkannt" : lyrics_source}
              </dd>
            </>
          )}
          {word_alignment && word_alignment.text_lines > 0 && (
            <>
              <dt>Wortgenau</dt>
              <dd>{word_alignment.aligned_lines} von {word_alignment.text_lines} Zeilen</dd>
            </>
          )}
          {prepared_at && <><dt>Vorbereitet am</dt><dd>{dateFormat.format(new Date(prepared_at))}</dd></>}
          {storage_bytes != null && <><dt>Speicherplatz</dt><dd>{formatKaraokeStorageBytes(storage_bytes)}</dd></>}
        </dl>
      )}
    </Modal>
  );
}
