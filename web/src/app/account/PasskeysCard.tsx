"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import { EditIcon, PasskeyIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { useAuthProviders } from "@/hooks/useAuth";
import { usePasskeySupport } from "@/hooks/usePasskeySupport";
import { api } from "@/lib/api";
import { addPasskey, passkeyErrorMessage, suggestPasskeyName } from "@/lib/passkeys";
import { toast } from "@/store/toast";
import type { Passkey } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { Badge, RowsSkeleton, SectionError, SettingsCard, SettingsRow } from "./presentation";

const NAME_FORM_ID = "passkey-name-form";
const DATE_FORMAT = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium" });

function formatDate(iso: string): string {
  // The API stores naive UTC timestamps; mark them as UTC before formatting.
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) throw new Error(`Ungültiges Datum vom Server: ${iso}`);
  return DATE_FORMAT.format(date);
}

/** Name dialog shared by "add" (runs the WebAuthn ceremony) and "rename". */
function PasskeyNameDialog({
  title,
  description,
  initialName,
  submitLabel,
  busyLabel,
  onSubmit,
  onClose,
}: {
  title: string;
  description?: string;
  initialName: string;
  submitLabel: string;
  busyLabel: string;
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const submit = useMutation({ mutationFn: () => onSubmit(trimmed), onSuccess: onClose });

  return (
    <Modal
      open
      onClose={submit.isPending ? () => undefined : onClose}
      title={title}
      description={description}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={submit.isPending} className="action-secondary">
            Abbrechen
          </button>
          <button type="submit" form={NAME_FORM_ID} disabled={submit.isPending || !trimmed} className="action-primary">
            {submit.isPending ? busyLabel : submitLabel}
          </button>
        </>
      }
    >
      <form
        id={NAME_FORM_ID}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (trimmed) submit.mutate();
        }}
        className="flex flex-col gap-4 pt-1"
      >
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Name
          <input
            data-dialog-autofocus
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="field-input font-normal"
          />
          <span className="text-xs font-normal text-muted">Damit du den Passkey später wiedererkennst.</span>
        </label>
        {submit.error && (
          <p role="alert" className="error-panel">
            {passkeyErrorMessage(submit.error)}
          </p>
        )}
      </form>
    </Modal>
  );
}

function PasskeyRow({ passkey, onRename, onDelete }: { passkey: Passkey; onRename: () => void; onDelete: () => void }) {
  const created = formatDate(passkey.created_at);
  const used = passkey.last_used_at ? formatDate(passkey.last_used_at) : null;
  return (
    <SettingsRow
      label={
        <span className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          {passkey.name}
          {passkey.backed_up && <Badge tone="neutral">Synchronisiert</Badge>}
        </span>
      }
      description={`Erstellt am ${created} · ${used ? `zuletzt benutzt am ${used}` : "noch nicht zum Anmelden benutzt"}`}
    >
      <button type="button" onClick={onRename} className="action-secondary" aria-label={`${passkey.name} umbenennen`}>
        <EditIcon width={16} height={16} /> Umbenennen
      </button>
      <button type="button" onClick={onDelete} className="action-secondary action-danger" aria-label={`${passkey.name} entfernen`}>
        <TrashIcon width={16} height={16} /> Entfernen
      </button>
    </SettingsRow>
  );
}

/** Passkeys of the signed-in account: list, add, rename, remove. */
export default function PasskeysCard() {
  const qc = useQueryClient();
  const providers = useAuthProviders();
  const supported = usePasskeySupport();
  const passkeys = useQuery({ queryKey: ["passkeys"], queryFn: api.passkeys, enabled: providers.data?.passkey === true });
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Passkey | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);

  const remove = useMutation({
    mutationFn: (passkey: Passkey) => api.deletePasskey(passkey.id),
    onSuccess: (_, passkey) => {
      toast.success(`Passkey „${passkey.name}“ entfernt.`);
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: ["passkeys"] });
    },
  });

  if (providers.isError) {
    return (
      <SettingsCard title="Passkeys" icon={<PasskeyIcon width={18} height={18} />}>
        <SectionError
          label="Die Anmeldeoptionen"
          error={providers.error}
          retrying={providers.isFetching}
          onRetry={() => void providers.refetch()}
        />
      </SettingsCard>
    );
  }
  if (providers.data?.passkey !== true) return null;

  return (
    <SettingsCard
      title="Passkeys"
      description="Melde dich ohne Passwort mit Fingerabdruck, Gesicht oder Geräte-PIN an."
      icon={<PasskeyIcon width={18} height={18} />}
      action={
        <button type="button" onClick={() => setAdding(true)} disabled={!supported} className="action-secondary">
          <PlusIcon width={16} height={16} /> Passkey hinzufügen
        </button>
      }
    >
      {adding && (
        <PasskeyNameDialog
          title="Passkey hinzufügen"
          description="Danach fragt dein Browser, wo der Passkey gespeichert werden soll."
          initialName={suggestPasskeyName()}
          submitLabel="Weiter"
          busyLabel="Warte auf Passkey…"
          onSubmit={async (name) => {
            const created = await addPasskey(name);
            toast.success(`Passkey „${created.name}“ hinzugefügt.`);
            await qc.invalidateQueries({ queryKey: ["passkeys"] });
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {renaming && (
        <PasskeyNameDialog
          title="Passkey umbenennen"
          initialName={renaming.name}
          submitLabel="Speichern"
          busyLabel="Speichert…"
          onSubmit={async (name) => {
            await api.renamePasskey(renaming.id, name);
            await qc.invalidateQueries({ queryKey: ["passkeys"] });
          }}
          onClose={() => setRenaming(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title="Passkey entfernen?"
        confirmLabel="Entfernen"
        destructive
        busy={remove.isPending}
        onCancel={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => removing && remove.mutate(removing)}
      >
        {removing && <>Mit „{removing.name}“ kannst du dich danach nicht mehr anmelden. Lösche ihn zusätzlich in deinem Passwortmanager, damit er dort nicht mehr angeboten wird.</>}
        {remove.error && (
          <span role="alert" className="error-panel mt-3 block">
            Entfernen fehlgeschlagen: {userMessage(remove.error)}
          </span>
        )}
      </ConfirmDialog>

      {!supported && (
        <p role="status" className="mb-3 text-sm text-muted">
          Dieser Browser unterstützt keine Passkeys. Verwalte sie in einem anderen Browser oder in der App.
        </p>
      )}
      {passkeys.isPending && <RowsSkeleton rows={1} label="Passkeys werden geladen" />}
      {passkeys.error && (
        <SectionError label="Deine Passkeys" error={passkeys.error} retrying={passkeys.isFetching} onRetry={() => void passkeys.refetch()} />
      )}
      {passkeys.data?.length === 0 && <p className="text-sm text-muted">Noch kein Passkey angelegt.</p>}
      {passkeys.data?.map((passkey) => (
        <PasskeyRow
          key={passkey.id}
          passkey={passkey}
          onRename={() => setRenaming(passkey)}
          onDelete={() => {
            remove.reset();
            setRemoving(passkey);
          }}
        />
      ))}
    </SettingsCard>
  );
}
