import Link from "next/link";
import type { ReactNode } from "react";

/** Gradient tones of category tiles; neighbours in a grid pick different ones. */
export const BROWSE_TONES = [
  "gradient-violet",
  "gradient-teal",
  "gradient-orange",
  "gradient-blue",
  "gradient-pink",
  "gradient-green",
  "gradient-red",
  "gradient-aurora",
] as const;

/**
 * A tile title that wraps only between words or after a separator ("Rap /
 * Hip-Hop", "Filme/Videospiele"); a single word too long for the tile is
 * truncated instead of breaking mid-word. The full name stays in `title`.
 */
export function TileTitleWords({ title }: { title: string }) {
  return title.split(/((?<!&)\s+|(?<=[/-])(?=\S))/u).map((part, index) => {
    if (part === "") return <wbr key={index} />;
    if (/^\s/u.test(part)) return part;
    return (
      <span key={index} className="inline-block max-w-full truncate align-bottom">
        {part}
      </span>
    );
  });
}

/**
 * Coloured category tile (genre, radio, discovery entry). `tone` picks the
 * gradient, so neighbouring tiles in a grid differ; the artwork or icon sits
 * tilted in the corner. With `onClick` instead of `href` it is a button (an
 * in-page action) that looks exactly like the linked tiles beside it.
 */
export default function BrowseTile({
  href,
  onClick,
  title,
  hint,
  image,
  icon,
  tone = 0,
}: ({ href: string; onClick?: never } | { href?: never; onClick: () => void }) & {
  title: string;
  hint?: string;
  image?: string | null;
  icon?: ReactNode;
  tone?: number;
}) {
  const className = `group hover-lift relative flex h-24 w-full flex-col items-start overflow-hidden rounded-[var(--radius-card)] p-3.5 text-left sm:h-32 sm:p-4 ${BROWSE_TONES[tone % BROWSE_TONES.length]}`;
  const content = (
    <>
      <span title={title} className="font-display relative z-10 line-clamp-2 max-w-full text-[17px] font-extrabold leading-tight tracking-[-0.03em] sm:text-xl">
        <TileTitleWords title={title} />
      </span>
      {hint && <span className="relative z-10 mt-1 block max-w-[70%] text-xs leading-snug text-foreground/75">{hint}</span>}
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute -bottom-2 -right-3 h-16 w-16 rotate-[22deg] rounded-md object-cover shadow-lg transition-transform duration-300 group-hover:rotate-[16deg] group-hover:scale-105 sm:h-20 sm:w-20"
        />
      ) : (
        icon && (
          <span aria-hidden="true" className="absolute -bottom-1 -right-1 text-foreground/30 transition-transform duration-300 group-hover:scale-110">
            {icon}
          </span>
        )
      )}
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={className}>
        {content}
      </button>
    );
  }
  if (href === undefined) throw new Error(`BrowseTile „${title}“ braucht href oder onClick.`);
  return (
    <Link href={href} className={className}>
      {content}
    </Link>
  );
}
