import localFont from "next/font/local";

// Self-hosted OFL fonts. Sources and licenses: app/fonts/README.md.
export const plexArabic = localFont({
  src: [
    { path: "./fonts/ibm-plex-sans-arabic/ibm-plex-sans-arabic-arabic-300-normal.woff2", weight: "300" },
    { path: "./fonts/ibm-plex-sans-arabic/ibm-plex-sans-arabic-arabic-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-sans-arabic/ibm-plex-sans-arabic-arabic-500-normal.woff2", weight: "500" },
    { path: "./fonts/ibm-plex-sans-arabic/ibm-plex-sans-arabic-arabic-600-normal.woff2", weight: "600" },
  ],
  variable: "--font-plex-ar",
  display: "swap",
});

export const naskh = localFont({
  src: "./fonts/noto-naskh-arabic/noto-naskh-arabic-arabic-wght-normal.woff2",
  weight: "400 700",
  variable: "--font-naskh",
  display: "swap",
});

export const instrument = localFont({
  src: [
    { path: "./fonts/instrument-serif/instrument-serif-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/instrument-serif/instrument-serif-latin-400-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-instrument",
  display: "swap",
});

export const archivo = localFont({
  src: "./fonts/archivo/archivo-latin-wght-normal.woff2",
  weight: "100 900",
  variable: "--font-archivo",
  display: "swap",
});

export const plexMono = localFont({
  src: [
    { path: "./fonts/ibm-plex-mono/ibm-plex-mono-latin-300-normal.woff2", weight: "300" },
    { path: "./fonts/ibm-plex-mono/ibm-plex-mono-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/ibm-plex-mono/ibm-plex-mono-latin-500-normal.woff2", weight: "500" },
  ],
  variable: "--font-plex-mono",
  display: "swap",
});

export const fontVariables = [plexArabic, naskh, instrument, archivo, plexMono]
  .map((f) => f.variable)
  .join(" ");
