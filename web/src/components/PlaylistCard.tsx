"use client";

import Link from "next/link";
import Cover from "@/components/ui/Cover";
import { Morph, useMorphSource } from "@/components/motion/Morph";
import { useStrings } from "@/hooks/useStrings";
import { playlistStrings } from "@/lib/playlistStrings";
import { playlistPath } from "@/lib/slugs";
import type { PlaylistSummary } from "@/types";
import styles from "./cards.module.css";

/** Playlist tile: cover, name and track count, linking to the playlist. */
export default function PlaylistCard({ playlist }: { playlist: PlaylistSummary }) {
  const s = useStrings(playlistStrings);
  const href = playlistPath(playlist);
  const subtitle = playlist.is_collaborative
    ? `${s.collaborative} · ${s.tracks(playlist.track_count)}`
    : s.tracks(playlist.track_count);
  const morph = useMorphSource(href, { title: playlist.name, cover: playlist.cover_url, subtitle });

  return (
    <article className={`music-card group ${styles.tile}`}>
      <div className={styles.art}>
        <Morph name={morph.art} part="art">
          <Cover src={playlist.cover_url} className="transition-transform duration-300 group-hover:scale-[1.03]" />
        </Morph>
      </div>
      <Morph name={morph.title} part="title">
        <Link href={href} onClick={morph.arm} transitionTypes={morph.types} className={`${styles.link} ${styles.title} block`}>
          {playlist.name}
        </Link>
      </Morph>
      <Morph name={morph.meta} part="meta">
        <p className={styles.subtitle}>{subtitle}</p>
      </Morph>
    </article>
  );
}
