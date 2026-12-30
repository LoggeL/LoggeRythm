"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import ConfirmDialog from "@/components/ConfirmDialog";
import Modal from "@/components/Modal";
import { EditIcon, PasskeyIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { useAuthProviders } from "@/hooks/useAuth";
import { usePasskeySupport } from "@/hooks/usePasskeySupport";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/i18n";
import { addPasskey, passkeyErrorMessage, suggestPasskeyName } from "@/lib/passkeys";
import { toast } from "@/store/toast";
import type { Passkey } from "@/types";
import { userMessage } from "@/lib/userMessage";
import { passkeysCardStrings } from "./passkeysCardStrings";
import { Badge, RowsSkeleton, SectionError, SettingsCard, SettingsRow } from "./presentation";

const NAME_FORM_ID = "passkey-name-form";

function passkeyDate(iso: string): string {
  // The API stores naive UTC timestamps; mark them as UTC before formatting.
  const date = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(iso) ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) throw new Error(passkeysCardStrings.invalidDate(iso));
  return formatDate(date, { dateStyle: "medium" });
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
  const s = useStrings(passkeysCardStrings);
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
            {s.cancel}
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
          {s.name}
          <input
            data-dialog-autofocus
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className="field-input font-normal"
          />
          <span className="text-xs font-normal text-muted">{s.nameHint}</span>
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
  const s = useStrings(passkeysCardStrings);
  const created = passkeyDate(passkey.created_at);
  const used = passkey.last_used_at ? passkeyDate(passkey.last_used_at) : null;
  return (
    <SettingsRow
      label={
        <span className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          {passkey.name}
          {passkey.backed_up && <Badge tone="neutral">{s.synced}</Badge>}
        </span>
      }
      description={s.usage(created, used)}
    >
      <button type="button" onClick={onRename} className="action-secondary" aria-label={s.rename.actionFor(passkey.name)}>
        <EditIcon width={16} height={16} /> {s.rename.action}
      </button>
      <button type="button" onClick={onDelete} className="action-secondary action-danger" aria-label={s.remove.actionFor(passkey.name)}>
        <TrashIcon width={16} height={16} /> {s.remove.action}
      </button>
    </SettingsRow>
  );
}

/** Passkeys of the signed-in account: list, add, rename, remove. */
export default function PasskeysCard() {
  const s = useStrings(passkeysCardStrings);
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
      toast.success(passkeysCardStrings.remove.done(passkey.name));
      setRemoving(null);
      void qc.invalidateQueries({ queryKey: ["passkeys"] });
    },
  });

  if (providers.isError) {
    return (
      <SettingsCard title={s.title} icon={<PasskeyIcon width={18} height={18} />}>
        <SectionError
          label={s.signInOptions}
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
      title={s.title}
      description={s.description}
      icon={<PasskeyIcon width={18} height={18} />}
      action={
        <button type="button" onClick={() => setAdding(true)} disabled={!supported} className="action-secondary">
          <PlusIcon width={16} height={16} /> {s.add.title}
        </button>
      }
    >
      {adding && (
        <PasskeyNameDialog
          title={s.add.title}
          description={s.add.description}
          initialName={suggestPasskeyName()}
          submitLabel={s.add.submit}
          busyLabel={s.add.busy}
          onSubmit={async (name) => {
            const created = await addPasskey(name);
            toast.success(passkeysCardStrings.add.done(created.name));
            await qc.invalidateQueries({ queryKey: ["passkeys"] });
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {renaming && (
        <PasskeyNameDialog
          title={s.rename.title}
          initialName={renaming.name}
          submitLabel={s.rename.submit}
          busyLabel={s.rename.busy}
          onSubmit={async (name) => {
            await api.renamePasskey(renaming.id, name);
            await qc.invalidateQueries({ queryKey: ["passkeys"] });
          }}
          onClose={() => setRenaming(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={s.remove.title}
        confirmLabel={s.remove.action}
        destructive
        busy={remove.isPending}
        onCancel={() => {
          setRemoving(null);
          remove.reset();
        }}
        onConfirm={() => removing && remove.mutate(removing)}
      >
        {removing && s.remove.body(removing.name)}
        {remove.error && (
          <span role="alert" className="error-panel mt-3 block">
            {s.remove.failed(userMessage(remove.error))}
          </span>
        )}
      </ConfirmDialog>

      {!supported && (
        <p role="status" className="mb-3 text-sm text-muted">
          {s.unsupported}
        </p>
      )}
      {passkeys.isPending && <RowsSkeleton rows={1} label={s.loading} />}
      {passkeys.error && (
        <SectionError label={s.list} error={passkeys.error} retrying={passkeys.isFetching} onRetry={() => void passkeys.refetch()} />
      )}
      {passkeys.data?.length === 0 && <p className="text-sm text-muted">{s.empty}</p>}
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
