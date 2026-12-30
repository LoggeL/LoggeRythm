"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { playbackSettingsWriter } from "@/lib/playbackSettings";
import { useAuthProviders, useLogout } from "@/hooks/useAuth";
import { useStrings } from "@/hooks/useStrings";
import { api } from "@/lib/api";
import { fetchLatestApk } from "@/lib/androidRelease";
import { formatNumber } from "@/lib/i18n";
import { toast } from "@/store/toast";
import ConfirmDialog from "@/components/ConfirmDialog";
import { GoogleMark } from "@/components/GoogleAuthButton";
import LanguageSwitch from "@/components/LanguageSwitch";
import { languageStrings } from "@/components/languageStrings";
import Modal from "@/components/Modal";
import { EyeIcon, EyeOffIcon } from "@/components/feedbackIcons";
import { CloseIcon, DownloadIcon, EditIcon, GlobeIcon, UserIcon, UsersIcon } from "@/components/icons";
import { GOOGLE_LINK_START_HREF } from "@/lib/googleAuth";
import type { PlaybackSettings, User } from "@/types";
import { userMessage } from "@/lib/userMessage";
import PasskeysCard from "./PasskeysCard";
import Switch from "@/components/ui/Switch";
import { SectionError, SettingsCard, SettingsRow } from "./presentation";
import { profileTabStrings } from "./profileTabStrings";

const FORM_ID = "edit-profile-form";
function AndroidAppCard() {
  const s = useStrings(profileTabStrings).android;
  const apk = useQuery({ queryKey: ["android-apk"], queryFn: fetchLatestApk, staleTime: 60 * 60 * 1000, retry: false });

  return (
    <SettingsCard
      title={s.title}
      description={s.description}
      icon={<DownloadIcon width={18} height={18} />}
      action={
        apk.data ? (
          <a href={apk.data.url} download className="action-primary">
            <DownloadIcon width={16} height={16} /> {s.download}
          </a>
        ) : (
          <button
            type="button"
            onClick={() => void apk.refetch()}
            disabled={apk.isFetching || apk.isPaused}
            className="action-secondary"
          >
            {apk.isPaused ? s.waiting : apk.isFetching ? s.loading : s.retry}
          </button>
        )
      }
    >
      {apk.data && (
        <p className="text-sm text-muted tabular-nums">
          {s.version(apk.data.version, formatNumber(apk.data.sizeBytes / (1024 * 1024), { maximumFractionDigits: 1 }))}
        </p>
      )}
      {apk.error && (
        <p role="alert" className="error-panel">
          {apk.data ? s.stale : userMessage(apk.error)}
        </p>
      )}
    </SettingsCard>
  );
}

function PasswordInput({ id, label, autoComplete, value, onChange, hint, error = null }: {
  id: string;
  label: string;
  autoComplete: "new-password" | "current-password";
  value: string;
  onChange: (value: string) => void;
  hint: string;
  error?: string | null;
}) {
  const s = useStrings(profileTabStrings).edit;
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex flex-col gap-1.5 text-sm font-medium">
      <label htmlFor={id}>{label}</label>
      <div className="relative">
        <input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          maxLength={128}
          aria-invalid={!!error}
          aria-describedby={`${id}-hint`}
          onChange={(event) => onChange(event.target.value)}
          className="field-input pr-12 font-normal"
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? s.hidePassword : s.showPassword}
          aria-pressed={visible}
          className="action-icon absolute right-0.5 top-1/2 h-10 min-h-10 w-10 -translate-y-1/2"
        >
          {visible ? <EyeOffIcon /> : <EyeIcon />}
        </button>
      </div>
      <span id={`${id}-hint`} className={`text-xs font-normal ${error ? "text-danger" : "text-muted"}`}>
        {error ?? hint}
      </span>
    </div>
  );
}

function EditProfileDialog({ me, onClose }: { me: User; onClose: () => void }) {
  const strings = useStrings(profileTabStrings);
  const s = strings.edit;
  const qc = useQueryClient();
  const [form, setForm] = useState({ display_name: me.display_name ?? "", email: me.email, password: "", current_password: "" });

  const displayName = form.display_name.trim();
  const email = form.email.trim();
  const emailError = email ? null : s.emailMissing;
  const passwordError = form.password && form.password.length < 8 ? s.passwordTooShort : null;
  const changed = displayName !== (me.display_name ?? "") || email !== me.email || form.password !== "";
  const hasPassword = me.has_password !== false;
  const needsCurrentPassword = hasPassword && (email !== me.email || form.password !== "");
  const incomplete = !changed || !!emailError || !!passwordError || (needsCurrentPassword && !form.current_password);

  const save = useMutation({
    mutationFn: () => {
      const patch: Parameters<typeof api.updateMe>[0] = {};
      if (displayName !== (me.display_name ?? "")) patch.display_name = displayName;
      if (email !== me.email) patch.email = email;
      if (form.password) patch.password = form.password;
      if (needsCurrentPassword) patch.current_password = form.current_password;
      return api.updateMe(patch);
    },
    onSuccess: () => {
      toast.success(profileTabStrings.edit.saved);
      qc.invalidateQueries({ queryKey: ["me"] });
      onClose();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={s.title}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={save.isPending} className="action-secondary">
            {s.cancel}
          </button>
          <button type="submit" form={FORM_ID} disabled={save.isPending || incomplete} className="action-primary">
            {save.isPending ? s.saving : s.save}
          </button>
        </>
      }
    >
      <form
        id={FORM_ID}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (incomplete) return;
          save.mutate();
        }}
        className="flex flex-col gap-4 pt-1"
      >
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {strings.personal.displayName}
          <input
            data-dialog-autofocus
            autoComplete="nickname"
            maxLength={120}
            value={form.display_name}
            onChange={(event) => setForm((current) => ({ ...current, display_name: event.target.value }))}
            className="field-input font-normal"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {strings.personal.email}
          <input
            type="email"
            required
            autoComplete="email"
            value={form.email}
            aria-invalid={!!emailError}
            aria-describedby={emailError ? "edit-profile-email-error" : undefined}
            onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))}
            className="field-input font-normal"
          />
          {emailError && (
            <span id="edit-profile-email-error" className="text-xs font-normal text-danger">
              {emailError}
            </span>
          )}
        </label>
        <PasswordInput
          id="edit-profile-password"
          label={s.newPassword}
          autoComplete="new-password"
          value={form.password}
          onChange={(password) => setForm((current) => ({ ...current, password }))}
          error={passwordError}
          hint={
            hasPassword
              ? s.keepPasswordHint
              : s.firstPasswordHint
          }
        />
        {needsCurrentPassword && (
          <PasswordInput
            id="edit-profile-current-password"
            label={s.currentPassword}
            autoComplete="current-password"
            value={form.current_password}
            onChange={(current_password) => setForm((current) => ({ ...current, current_password }))}
            hint={s.currentPasswordHint}
          />
        )}
        {save.error && (
          <p role="alert" className="error-panel">
            {s.failed(userMessage(save.error))}
          </p>
        )}
      </form>
    </Modal>
  );
}

type DiagnosticsPrivacyField = "diagnostics_transitions" | "diagnostics_audio_performance" | "diagnostics_include_tracks";

const DIAGNOSTICS_PRIVACY_FIELDS: readonly DiagnosticsPrivacyField[] = [
  "diagnostics_transitions",
  "diagnostics_audio_performance",
  "diagnostics_include_tracks",
];

function PrivacyCard() {
  const s = useStrings(profileTabStrings).privacy;
  const saveSettings = playbackSettingsWriter(useQueryClient());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const { data, isLoading, isFetching, error, refetch } = useQuery<PlaybackSettings>({
    queryKey: ["playback-settings"],
    queryFn: api.settings,
  });

  const updateShare = useMutation({
    mutationFn: (share: boolean) => api.updateSettings({ share_listening_activity: share }),
    onSuccess: (next) => {
      if (!saveSettings(next)) return;
      const { share } = profileTabStrings.privacy;
      toast.success(next.share_listening_activity ? share.on : share.off);
    },
    onError: (err) => toast.error(profileTabStrings.privacy.saveFailed(userMessage(err))),
  });

  const updateDiagnostics = useMutation({
    mutationFn: ({ field, value }: { field: DiagnosticsPrivacyField; value: boolean }) =>
      api.updateSettings({ privacy: { [field]: value } }),
    onSuccess: (next, { field }) => {
      if (!saveSettings(next)) return;
      const text = profileTabStrings.privacy.diagnostics[field];
      toast.success(next.privacy[field] ? text.on : text.off);
    },
    onError: (err) => toast.error(profileTabStrings.privacy.saveFailed(userMessage(err))),
  });

  const deleteDiagnostics = useMutation({
    mutationFn: api.deleteMyDiagnostics,
    onSuccess: (result) => {
      setConfirmingDelete(false);
      const { remove } = profileTabStrings.privacy;
      toast.success(result.deleted === 0 ? remove.nothing : remove.done(result.deleted));
    },
    onError: (err) => toast.error(profileTabStrings.privacy.remove.failed(userMessage(err))),
  });

  const busy = updateShare.isPending || updateDiagnostics.isPending;
  const audience = data?.listening_activity_audience;
  if (audience !== undefined && audience !== "mutual_follows") {
    throw new Error(s.unknownAudience);
  }
  const mutualOnly = audience === "mutual_follows";

  return (
    <SettingsCard
      title={s.title}
      description={s.description}
      icon={<UsersIcon width={18} height={18} />}
    >
      <ConfirmDialog
        open={confirmingDelete}
        title={s.remove.title}
        confirmLabel={s.remove.confirm}
        destructive
        busy={deleteDiagnostics.isPending}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => deleteDiagnostics.mutate()}
      >
        {s.remove.body}
      </ConfirmDialog>
      {isLoading && <span className="skeleton block h-11 rounded-xl" />}
      {error && (
        <SectionError
          label={s.settings}
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}
      {data && (
        <>
          <SettingsRow
            label={s.share.label}
            description={mutualOnly ? s.share.friendsHint : s.share.everyoneHint}
          >
            <Switch
              label={mutualOnly ? s.share.friendsSwitch : s.share.everyoneSwitch}
              checked={data.privacy.share_listening_activity}
              disabled={busy}
              onChange={(checked) => updateShare.mutate(checked)}
            />
          </SettingsRow>
          {DIAGNOSTICS_PRIVACY_FIELDS.map((field) => (
            <SettingsRow key={field} label={s.diagnostics[field].label} description={s.diagnostics[field].description}>
              <Switch
                label={s.diagnostics[field].label}
                checked={data.privacy[field]}
                disabled={busy}
                onChange={(checked) => updateDiagnostics.mutate({ field, value: checked })}
              />
            </SettingsRow>
          ))}
          <SettingsRow
            label={s.remove.label}
            description={s.remove.description}
          >
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              disabled={deleteDiagnostics.isPending}
              className="action-secondary"
            >
              {s.remove.label}
            </button>
          </SettingsRow>
        </>
      )}
    </SettingsCard>
  );
}

/** Google row of the personal data card: link state and, when the server offers
 *  Google and the account has none yet, the full-page link flow. */
function GoogleAccountRow({ linked }: { linked: boolean }) {
  const s = useStrings(profileTabStrings).google;
  const providers = useAuthProviders();
  const canLink = !linked && providers.data?.google === true;

  return (
    <SettingsRow
      label={s.title}
      description={
        linked
          ? s.linkedHint
          : providers.isError
            ? s.checkFailed(userMessage(providers.error))
            : canLink
              ? s.linkHint
              : undefined
      }
    >
      {canLink ? (
        // Full-page navigation: the API redirects to Google and back to /account.
        <a href={GOOGLE_LINK_START_HREF} className="action-secondary">
          <GoogleMark /> {s.link}
        </a>
      ) : (
        <span className="text-sm text-muted">{linked ? s.linked : s.notLinked}</span>
      )}
    </SettingsRow>
  );
}

/** "Profil" tab: personal data, privacy, Android app download, language, session and account deletion. */
export default function ProfileTab({
  me,
  googleLinkError,
  onDismissGoogleLinkError,
}: {
  me: User;
  /** Failure reported by the Google link flow on its return to /account. */
  googleLinkError: string | null;
  onDismissGoogleLinkError: () => void;
}) {
  const s = useStrings(profileTabStrings);
  const language = useStrings(languageStrings);
  const logout = useLogout();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const signOut = useMutation({
    mutationFn: logout,
    onError: (err) => toast.error(profileTabStrings.session.signOutFailed(userMessage(err))),
  });

  const deleteAccount = useMutation({
    mutationFn: () => api.deleteMe(),
    onSuccess: () => {
      toast.success(profileTabStrings.session.removed);
      qc.clear();
      // Reload the document to dispose playback and in-memory account state.
      window.location.replace(new URL("/", window.location.origin).href);
    },
    onError: (err) => toast.error(profileTabStrings.session.removeFailed(userMessage(err))),
  });

  return (
    <div className="grid gap-4">
      {editing && <EditProfileDialog me={me} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={confirmingDelete}
        title={s.session.removeTitle}
        confirmLabel={s.session.removeConfirm}
        destructive
        busy={deleteAccount.isPending}
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => deleteAccount.mutate()}
      >
        {s.session.removeBody}
      </ConfirmDialog>

      <SettingsCard
        title={s.personal.title}
        icon={<UserIcon width={18} height={18} />}
        action={
          <button type="button" onClick={() => setEditing(true)} className="action-secondary">
            <EditIcon width={16} height={16} /> {s.personal.edit}
          </button>
        }
      >
        <SettingsRow label={s.personal.displayName} description={s.personal.displayNameHint}>
          <span className="text-sm text-muted [overflow-wrap:anywhere]">{me.display_name || s.personal.displayNameMissing}</span>
        </SettingsRow>
        <SettingsRow label={s.personal.email}>
          <span className="text-sm text-muted [overflow-wrap:anywhere]">{me.email}</span>
        </SettingsRow>
        <SettingsRow
          label={s.personal.password}
          description={
            me.has_password === false
              ? me.google_linked ? s.personal.signInWithGoogle : s.personal.signInWithPasskey
              : s.personal.passwordHint
          }
        >
          {me.has_password === false ? (
            <span className="text-sm text-muted">{s.personal.noPassword}</span>
          ) : (
            <span aria-label={s.personal.passwordHidden} className="text-sm tracking-widest text-muted">
              ••••••••
            </span>
          )}
        </SettingsRow>
        {typeof me.google_linked === "boolean" && <GoogleAccountRow linked={me.google_linked} />}
        {googleLinkError && (
          <div role="alert" className="error-panel flex items-start justify-between gap-3">
            <p className="min-w-0 [overflow-wrap:anywhere]">{s.google.linkFailed(googleLinkError)}</p>
            <button
              type="button"
              onClick={onDismissGoogleLinkError}
              aria-label={s.google.dismiss}
              className="action-icon -my-1.5 h-9 min-h-9 w-9 shrink-0"
            >
              <CloseIcon width={16} height={16} />
            </button>
          </div>
        )}
      </SettingsCard>

      <PasskeysCard />

      <PrivacyCard />

      <AndroidAppCard />

      <SettingsCard
        title={language.title}
        description={language.description}
        icon={<GlobeIcon width={18} height={18} />}
        action={<LanguageSwitch />}
      />

      <SettingsCard title={s.session.title}>
        <SettingsRow label={s.session.signOut} description={s.session.signOutHint}>
          <button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending} className="action-secondary">
            {signOut.isPending ? s.session.signingOut : s.session.signOut}
          </button>
        </SettingsRow>
        <SettingsRow label={s.session.remove}>
          <button type="button" onClick={() => setConfirmingDelete(true)} className="action-secondary action-danger">
            {s.session.removeAction}
          </button>
        </SettingsRow>
      </SettingsCard>
    </div>
  );
}
