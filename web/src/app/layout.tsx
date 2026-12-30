import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Bricolage_Grotesque } from "next/font/google";
import "./globals.css";
import Providers from "./providers";
import AppShell from "@/components/shell/AppShell";
import PlayerTitle from "@/components/player/PlayerTitle";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const displayFace = Bricolage_Grotesque({
  variable: "--font-display-face",
  subsets: ["latin"],
  // The Hörjahr display numerals use the condensed width (wdth 75) and optical size.
  axes: ["wdth", "opsz"],
});

export const metadata: Metadata = {
  // i18n-ignore: page metadata is the same for every visitor
  description: "LoggeRythm – dein privater Musikstream.",
  appleWebApp: {
    capable: true,
    title: "LoggeRythm",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  // Matches --backdrop from globals.css.
  themeColor: "#050608",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="de"
      className={`${geistSans.variable} ${geistMono.variable} ${displayFace.variable} h-full antialiased`}
    >
      <body className="h-full">
        <PlayerTitle />
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
