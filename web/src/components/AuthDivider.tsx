/** "oder" rule between the form and alternative sign-in methods. */
export default function AuthDivider() {
  return (
    <div className="my-5 flex items-center gap-3 text-xs uppercase tracking-[0.14em] text-subtle">
      <span className="h-px flex-1 bg-hairline" />
      <span>oder</span>
      <span className="h-px flex-1 bg-hairline" />
    </div>
  );
}
