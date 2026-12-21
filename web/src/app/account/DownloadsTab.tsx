"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { toast } from "@/store/toast";
import { DownloadIcon, EditIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { DOWNLOAD_TEMPLATES_KEY, useDownloadTemplates } from "@/hooks/useDownloadTemplates";
import { JELLYFIN_PRESET, previewFilename } from "@/lib/downloadTemplates";
import type { DownloadPlaceholder, DownloadTemplate, DownloadTemplateInput, DownloadTemplateList } from "@/types";
import { userMessage } from "@/lib/userMessage";
import Switch from "@/components/ui/Switch";
import { Badge, RowsSkeleton, SectionError, SettingsCard } from "./presentation";

type Field = "track_pattern" | "playlist_pattern";

const EMPTY: DownloadTemplateInput = { name: "", track_pattern: "", playlist_pattern: "", is_default: false };

function PatternField({
  label,
  value,
  onChange,
  onFocus,
  inputRef,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onFocus: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  hint: string;
}) {
  const id = useId();
  const preview = previewFilename(value);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <input
        id={id}
        ref={inputRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        required
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
        className="field-input font-mono text-sm"
      />
      <p className="text-xs text-muted [overflow-wrap:anywhere]">
        {preview ? (
          <>
            Vorschau: <span className="font-mono text-foreground">{preview}</span>
          </>
        ) : (
          hint
        )}
      </p>
    </div>
  );
}

function TemplateForm({
  initial,
  placeholders,
  submitLabel,
  pending,
  onSubmit,
  onCancel,
}: {
  initial: DownloadTemplateInput;
  placeholders: DownloadPlaceholder[];
  submitLabel: string;
  pending: boolean;
  onSubmit: (value: DownloadTemplateInput) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [focused, setFocused] = useState<Field>("track_pattern");
  const trackRef = useRef<HTMLInputElement>(null);
  const playlistRef = useRef<HTMLInputElement>(null);
  const nameId = useId();

  function insert(name: string) {
    const input = (focused === "track_pattern" ? trackRef : playlistRef).current;
    const token = `{${name}}`;
    const current = draft[focused];
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + token + current.slice(end);
    setDraft({ ...draft, [focused]: next });
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit({
      name: draft.name,
      track_pattern: draft.track_pattern,
      playlist_pattern: draft.playlist_pattern,
      is_default: draft.is_default,
    });
  }

  const available = placeholders.filter((item) => focused === "playlist_pattern" || !item.playlist_only);

  function applyJellyfinPreset() {
    setDraft({
      ...draft,
      name: draft.name.trim() ? draft.name : JELLYFIN_PRESET.name,
      track_pattern: JELLYFIN_PRESET.track_pattern,
      playlist_pattern: JELLYFIN_PRESET.playlist_pattern,
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-hairline bg-white/[0.03] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <span>Für Jellyfin, Plex oder Navidrome: Künstler/Album-Ordner mit Cover und Tags.</span>
        <button type="button" onClick={applyJellyfinPreset} className="action-secondary min-h-9 px-4 text-xs">
          Jellyfin-Vorlage
        </button>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={nameId} className="text-sm font-semibold">
          Name
        </label>
        <input
          id={nameId}
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          required
          maxLength={60}
          placeholder="z. B. DJ-Set"
          autoComplete="off"
          className="field-input"
        />
      </div>
      <PatternField
        label="Einzelner Song"
        value={draft.track_pattern}
        onChange={(track_pattern) => setDraft({ ...draft, track_pattern })}
        onFocus={() => setFocused("track_pattern")}
        inputRef={trackRef}
        hint="Dateiname beim Herunterladen eines Songs, z. B. {artist} - {title}"
      />
      <PatternField
        label="Songs im Playlist-ZIP"
        value={draft.playlist_pattern}
        onChange={(playlist_pattern) => setDraft({ ...draft, playlist_pattern })}
        onFocus={() => setFocused("playlist_pattern")}
        inputRef={playlistRef}
        hint="Pfad jedes Songs im ZIP; „/“ legt Ordner an, z. B. {album_artist}/{album}/{track_number} {title}. Mit {index} bleiben gleiche Songs unterscheidbar."
      />
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted">
          Platzhalter einfügen in „{focused === "track_pattern" ? "Einzelner Song" : "Songs im Playlist-ZIP"}“:
        </p>
        <div className="flex flex-wrap gap-2">
          {available.map((item) => (
            <button
              key={item.name}
              type="button"
              title={item.description}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insert(item.name)}
              className="filter-chip min-h-9 font-mono text-xs"
            >
              {`{${item.name}}`}
            </button>
          ))}
        </div>
      </div>
      <Switch label="Als Standard verwenden" checked={draft.is_default} onChange={(is_default) => setDraft({ ...draft, is_default })} />
      <div className="flex flex-wrap justify-end gap-2 border-t border-hairline pt-4">
        <button type="button" onClick={onCancel} disabled={pending} className="action-secondary">
          Abbrechen
        </button>
        <button type="submit" disabled={pending} className="action-primary">
          {pending ? "Speichert…" : submitLabel}
        </button>
      </div>
    </form>
  );
}

function TemplateRow({
  template,
  onEdit,
  busy,
  onMakeDefault,
  onDelete,
}: {
  template: DownloadTemplate;
  onEdit: () => void;
  busy: boolean;
  onMakeDefault: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="flex flex-col gap-3 border-t border-hairline py-4 first:border-t-0 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {template.name}
          {template.is_default && <Badge tone="accent">Standard</Badge>}
        </p>
        <dl className="mt-1.5 grid gap-1 text-xs text-muted">
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0">Song:</dt>
            <dd className="font-mono text-foreground [overflow-wrap:anywhere]">{previewFilename(template.track_pattern)}</dd>
          </div>
          <div className="flex min-w-0 gap-2">
            <dt className="shrink-0">Playlist:</dt>
            <dd className="font-mono text-foreground [overflow-wrap:anywhere]">{previewFilename(template.playlist_pattern)}</dd>
          </div>
        </dl>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {!template.is_default && (
          <button type="button" onClick={onMakeDefault} disabled={busy} className="action-secondary min-h-9 px-4 text-xs">
            Als Standard
          </button>
        )}
        <button type="button" onClick={onEdit} disabled={busy} aria-label={`${template.name} bearbeiten`} title="Bearbeiten" className="action-icon h-9 w-9">
          <EditIcon width={17} height={17} />
        </button>
        {confirming ? (
          <>
            <button type="button" onClick={onDelete} disabled={busy} className="action-secondary min-h-9 px-4 text-xs text-danger">
              Wirklich löschen
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="action-secondary min-h-9 px-4 text-xs">
              Behalten
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={busy}
            aria-label={`${template.name} löschen`}
            title="Löschen"
            className="action-icon h-9 w-9"
          >
            <TrashIcon width={17} height={17} />
          </button>
        )}
      </div>
    </li>
  );
}

function TemplateEditor({ data }: { data: DownloadTemplateList }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<number | "new" | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: DOWNLOAD_TEMPLATES_KEY });

  const save = useMutation({
    mutationFn: ({ id, value }: { id: number | "new"; value: DownloadTemplateInput }) =>
      id === "new" ? api.createDownloadTemplate(value) : api.updateDownloadTemplate(id, value),
    onSuccess: async (saved) => {
      await refresh();
      setEditing(null);
      toast.success(`Vorlage „${saved.name}“ gespeichert.`);
    },
    onError: (err) => toast.error(`Vorlage konnte nicht gespeichert werden: ${userMessage(err)}`),
  });

  const makeDefault = useMutation({
    mutationFn: (template: DownloadTemplate) => api.updateDownloadTemplate(template.id, { is_default: true }),
    onSuccess: async (saved) => {
      await refresh();
      toast.success(`„${saved.name}“ ist jetzt die Standard-Vorlage.`);
    },
    onError: (err) => toast.error(`Standard konnte nicht gesetzt werden: ${userMessage(err)}`),
  });

  const remove = useMutation({
    mutationFn: (template: DownloadTemplate) => api.deleteDownloadTemplate(template.id),
    onSuccess: async (_result, template) => {
      await refresh();
      toast.success(`Vorlage „${template.name}“ gelöscht.`);
    },
    onError: (err) => toast.error(`Vorlage konnte nicht gelöscht werden: ${userMessage(err)}`),
  });

  const busy = save.isPending || makeDefault.isPending || remove.isPending;
  const hasDefault = data.templates.some((template) => template.is_default);

  return (
    <div className="flex flex-col gap-4">
      {!hasDefault && (
        <p className="text-sm text-muted">
          Ohne Standard-Vorlage heißen Downloads{" "}
          <span className="font-mono text-foreground">{previewFilename(data.builtin_track_pattern)}</span> bzw. im ZIP{" "}
          <span className="font-mono text-foreground">{previewFilename(data.builtin_playlist_pattern)}</span>.
        </p>
      )}
      {data.templates.length > 0 && (
        <ul aria-label="Download-Vorlagen">
          {data.templates.map((template) =>
            editing === template.id ? (
              <li key={template.id} className="py-2">
                <TemplateForm
                  initial={template}
                  placeholders={data.placeholders}
                  submitLabel="Änderungen speichern"
                  pending={save.isPending}
                  onSubmit={(value) => save.mutate({ id: template.id, value })}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <TemplateRow
                key={template.id}
                template={template}
                busy={busy}
                onEdit={() => setEditing(template.id)}
                onMakeDefault={() => makeDefault.mutate(template)}
                onDelete={() => remove.mutate(template)}
              />
            ),
          )}
        </ul>
      )}
      {editing === "new" ? (
        <TemplateForm
          initial={{
            ...EMPTY,
            track_pattern: data.builtin_track_pattern,
            playlist_pattern: data.builtin_playlist_pattern,
            is_default: !hasDefault,
          }}
          placeholders={data.placeholders}
          submitLabel="Vorlage anlegen"
          pending={save.isPending}
          onSubmit={(value) => save.mutate({ id: "new", value })}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div>
          <button type="button" onClick={() => setEditing("new")} disabled={busy} className="action-secondary">
            <PlusIcon width={16} height={16} />
            Neue Vorlage
          </button>
        </div>
      )}
    </div>
  );
}

/** "Downloads" tab: named filename templates for songs and playlist ZIPs. */
export default function DownloadsTab() {
  const { data, isLoading, isFetching, error, refetch } = useDownloadTemplates();
  return (
    <SettingsCard
      title="Download-Vorlagen"
      description="Lege fest, wie heruntergeladene Songs und die Dateien in Playlist-ZIPs heißen. Beim Download wählst du eine Vorlage aus; ohne Auswahl gilt der Standard."
      icon={<DownloadIcon width={18} height={18} />}
    >
      {isLoading && <RowsSkeleton label="Download-Vorlagen werden geladen" rows={2} />}
      {error && <SectionError label="Die Download-Vorlagen" error={error} retrying={isFetching} onRetry={() => void refetch()} />}
      {data && <TemplateEditor data={data} />}
    </SettingsCard>
  );
}
