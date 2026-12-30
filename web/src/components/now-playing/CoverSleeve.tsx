import BassReactiveArtwork from "@/components/BassReactiveArtwork";
import CoverPlaceholder from "@/components/CoverPlaceholder";
import styles from "./fullscreen.module.css";

/** The record sleeve on the poster: the plain cover, which pulses with the bass. */
export default function CoverSleeve({ src, alt }: { src: string; alt: string }) {
  return (
    <BassReactiveArtwork className={styles.sleevePrint}>
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} className="h-full w-full object-cover" draggable={false} />
      ) : (
        <CoverPlaceholder className="h-full w-full" />
      )}
    </BassReactiveArtwork>
  );
}
