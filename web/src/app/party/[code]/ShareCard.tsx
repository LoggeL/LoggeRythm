"use client";

import { QRCodeSVG } from "qrcode.react";
import { CheckCircleIcon, CopyIcon } from "@/components/feedbackIcons";
import { useStrings } from "@/hooks/useStrings";
import { partyPageStrings } from "./partyPageStrings";

/** Invitation: QR code for phones in the room, link to send to everyone else. */
export default function ShareCard({
  code,
  shareUrl,
  copied,
  onCopy,
}: {
  code: string;
  /** Empty until the page runs in the browser and knows its own origin. */
  shareUrl: string;
  copied: boolean;
  onCopy: () => void;
}) {
  const s = useStrings(partyPageStrings);
  return (
    <section aria-labelledby="party-share-title" className="min-w-0">
      <div className="section-heading">
        <h2 id="party-share-title">{s.inviteTitle}</h2>
        <p className="label-mono shrink-0 pb-1">
          {s.codeBefore}<span className="normal-case text-foreground">{code}</span>
        </p>
      </div>
      <div className="flex items-center gap-4">
        {shareUrl ? (
          <div className="shrink-0 rounded-[var(--radius-card)] bg-white p-2">
            <QRCodeSVG
              value={shareUrl}
              size={176}
              level="M"
              marginSize={1}
              title={s.qrTitle(code)}
              className="h-auto w-32"
            />
          </div>
        ) : (
          <div role="status" aria-label={s.qrLoading} className="skeleton aspect-square w-36 shrink-0 rounded-[var(--radius-card)]" />
        )}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <input
          readOnly
          value={shareUrl}
          aria-label={s.inviteLink}
          onFocus={(event) => event.currentTarget.select()}
          className="field-input min-w-0 flex-1 font-mono text-xs"
        />
        <button type="button" onClick={onCopy} disabled={!shareUrl} aria-label={s.copyInviteLink} className="action-secondary shrink-0 px-4">
          {copied ? <CheckCircleIcon width={16} height={16} className="text-success" /> : <CopyIcon width={16} height={16} />}
          <span>{copied ? s.copied : s.copy}</span>
        </button>
      </div>
    </section>
  );
}
