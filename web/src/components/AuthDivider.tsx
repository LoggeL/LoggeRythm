"use client";

import { authStrings } from "@/components/authStrings";
import { useStrings } from "@/hooks/useStrings";

/** "or" rule between the form and alternative sign-in methods. */
export default function AuthDivider() {
  const s = useStrings(authStrings);
  return (
    <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-[0.14em] text-subtle">
      <span className="h-px flex-1 bg-hairline" />
      <span>{s.or}</span>
      <span className="h-px flex-1 bg-hairline" />
    </div>
  );
}
