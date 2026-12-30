/**
 * Copy of the Hörjahr exhibition: German here, English in `englishStrings.ts`.
 * Keys are shared with the Android catalog (spec §5); `{name}` placeholders are
 * filled by {@link t}, which throws on a missing value so a half-filled sentence
 * never reaches the wall. An Android test reads this file as text: keep both
 * German maps in the form `export const NAME = { "key": … } as const`.
 */
import { defineStrings } from "../i18n";
import { SINGULAR_EN, STRINGS_EN } from "./englishStrings";
import type { ExhibitId } from "./contract";
import { exhibitionErrorStrings } from "./exhibitionErrorStrings";

export const STRINGS = {
  // Count parts for templates that hold more than one count (each picks its own singular via tn)
  "count.plays": "{n} Wiedergaben",
  "count.playsCaps": "{n} WIEDERGABEN",
  "count.daysCaps": "{n} TAGE",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} KÜNSTLERBILDER",
  "count.albumsCaps": "{n} ALBEN",
  "count.times": "{n}-mal",

  // Durations, dates and quotes (format.ts)
  "fmt.hours": "{h} Std.",
  "fmt.hoursMinutes": "{h} Std. {m} Min.",
  "fmt.minutes": "{m} Min.",
  "fmt.long.hours": "{h} Stunden",
  "fmt.long.hoursMinutes": "{h} Std. {m} Min.",
  "fmt.long.minutes": "{m} Minuten",
  "fmt.dateDay": "{d}. {month}",
  "fmt.dateDayYear": "{d}. {month} {year}",
  "fmt.quote": "„{title}“",
  "yearPhrase.vorpremiere": "dieses Jahr",
  "yearPhrase.jahresausgabe": "{year}",

  // Dial labels shared by the Vernissage spiral and the Jahresuhr
  "dial.hour0": "0 UHR",

  // 01 Vernissage
  "vernissage.eyebrow": "DEIN HÖRJAHR {year}",
  "vernissage.eyebrowPreview": "DEIN HÖRJAHR {year} · STAND {date}",
  "vernissage.titleNoNumbers": "Dein Hörjahr {year}",
  "vernissage.lead": "So oft hast du {year_phrase} auf Play gedrückt.",
  "vernissage.howto": "Jeder Punkt ist eine Wiedergabe: innen Januar, außen Dezember. Die Uhrzeit läuft im Kreis, oben ist Mitternacht.",
  "vernissage.howtoSampled":
    "Jeder Punkt steht für {plays_per_point} Wiedergaben: innen Januar, außen Dezember. Die Uhrzeit läuft im Kreis, oben ist Mitternacht.",
  "vernissage.material": "{play_count} · {active_days}",
  "vernissage.masse": "{days_in_year} TAGE × 24 STUNDEN",
  "vernissage.footnote": "GRAUE PUNKTE ({grisaille_pct} %): KEIN COVER, KEINE FARBE",

  // 02 Der erste Ton
  "ersterTon.eyebrow": "DEIN ERSTER SONG · {date}, {time} UHR",
  "ersterTon.title": "„{title}“",
  "ersterTon.lead": "von {artist} – damit fing dein Jahr an.",
  "ersterTon.leadAbstract": "Um {time} Uhr fing dein Jahr an.",
  "ersterTon.repeat": "Danach hast du ihn noch {n}-mal gehört.",
  "ersterTon.never": "Danach hast du ihn nie wieder gehört.",
  "ersterTon.like": "Dein erstes Herz: „{title}“ am {date}.",
  "ersterTon.alsoLast": "Er war auch dein bisher letzter Song.",
  "ersterTon.material": "1 WIEDERGABE · {time}",
  "ersterTon.masse": "1 COVER",

  // 03 Pigment
  "pigment.eyebrow": "DIE FARBEN DEINES JAHRES",
  "pigment.title": "{plain}",
  "pigment.lead": "{share_pct} % deiner Musik hatte ein Cover in {plain}.",
  "pigment.howto": "Die fünf Farben kommen aus deinen Covern. Je breiter der Streifen, desto mehr Hörzeit.",
  "pigment.field": "{plain} · {share_pct} %",
  "pigment.altField": "{plain} {share_pct} %.",
  "pigment.fieldMonth": "MEIST IM {month}",
  "pigment.failures": "{failed} VON {attempted} COVERN NICHT GELADEN: {titles}",
  "pigment.failuresUntitled": "{failed} VON {attempted} COVERN NICHT GELADEN",
  "pigment.material": "{covers} COVER · {pixels} PIXEL",
  "pigment.masse": "5 FARBEN",

  // 04 Bohrkern
  "bohrkern.eyebrow": "DEINE HÖRZEIT",
  "bohrkern.display": "{hours} Stunden",
  "bohrkern.displayMinutes": "{minutes} Minuten",
  "bohrkern.lead": "So viel Musik lief bei dir {year_phrase}.",
  "bohrkern.titleNoNumbers": "Tag für Tag Musik",
  "bohrkern.leadNoNumbers": "An {pct} % aller Tage lief Musik.",
  "bohrkern.days": "An {active_days} von {total_days} Tagen, im Schnitt {avg} pro Tag mit Musik.",
  "bohrkern.eqTrack": "Das reicht, um „{title}“ {times}-mal hintereinander zu hören.",
  "bohrkern.calloutSession": "LÄNGSTE SITZUNG · {date} · {dur} · {n} SONGS",
  "bohrkern.calloutSessionPlain": "LÄNGSTE SITZUNG · {date}",
  "bohrkern.calloutGap": "LÄNGSTE PAUSE · {start}–{end} · {days} TAGE",
  "bohrkern.calloutDay": "STÄRKSTER TAG · {date} · {dur}",
  "bohrkern.calloutDayPlain": "STÄRKSTER TAG · {date}",
  "bohrkern.legend": "JEDE LINIE EIN TAG · OBEN JANUAR, UNTEN DEZEMBER · DICKER = LÄNGER GEHÖRT",
  "bohrkern.footnote": "GEZÄHLT WIRD DIE VOLLE LÄNGE JEDES GESTARTETEN SONGS.",
  "bohrkern.material": "{hours} STD. GESTARTETE SONGS",
  "bohrkern.masse": "{active_days} SCHICHTEN",

  // 05 Jahresuhr
  "jahresuhr.eyebrow": "DEINE LIEBLINGSSTUNDE",
  "jahresuhr.display": "{peak_hour} Uhr",
  "jahresuhr.lead": "Um {peak_hour} Uhr lief bei dir am meisten Musik.",
  "jahresuhr.night": "{night_share_pct} % deiner Hörzeit lagen nachts, zwischen 22 und 5 Uhr.",
  "jahresuhr.split": "Werktags lief „{a}“ am meisten, am Wochenende „{b}“.",
  "jahresuhr.latest": "SPÄTESTER SONG · {time} UHR, {date} · „{title}“",
  "jahresuhr.latestShort": "SPÄTESTER SONG · {time} UHR, {date}",
  "jahresuhr.earliest": "FRÜHESTER SONG · {time} UHR, {date}",
  "jahresuhr.focusHour": "{h} UHR",
  "jahresuhr.legend": "EIN RING PRO MONAT, INNEN JANUAR · LANGER BOGEN = VIEL MUSIK ZU DIESER UHRZEIT",
  "jahresuhr.material": "{play_count} WIEDERGABEN",
  "jahresuhr.masse": "24 STUNDEN × 12 MONATE",

  // 06 Webteppich
  "webteppich.eyebrow": "DEINE LÄNGSTE SERIE",
  "webteppich.display": "{days} Tage",
  "webteppich.lead": "So lange hast du jeden Tag Musik gehört: {start} bis {end}.",
  "webteppich.current": "Gerade läuft eine Serie: {days} Tage in Folge.",
  "webteppich.gap": "Längste Pause: {days} Tage. Danach kam „{title}“ ({date}).",
  "webteppich.gapAbstract": "Längste Pause: {days} Tage, bis zum {date}.",
  "webteppich.streakLabel": "{days} TAGE AM STÜCK",
  "webteppich.comeback": "NACH DER PAUSE",
  "webteppich.weekdays": "MO DI MI DO FR SA SO",
  "webteppich.legend": "JEDES KÄSTCHEN EIN TAG · FARBE = COVER DEINES MEISTGEHÖRTEN SONGS · LEER = KEINE MUSIK",
  "webteppich.material": "{active_days} STICHE",
  "webteppich.masse": "{weeks} WOCHEN × 7 TAGE",

  // 07 Jahresfries
  "fries.eyebrow": "DEIN STÄRKSTER MONAT",
  "fries.display": "{month}",
  "fries.lead": "Im {month} hast du am meisten gehört: {dur}.",
  "fries.leadPlain": "Im {month} hast du am meisten gehört.",
  "fries.seasonsSame": "„{title}“ war in jeder Jahreszeit vorn.",
  "fries.season.winter": "Winter: „{title}“",
  "fries.season.fruehling": "Frühling: „{title}“",
  "fries.season.sommer": "Sommer: „{title}“",
  "fries.season.herbst": "Herbst: „{title}“",
  "fries.discovery": "Die meisten neuen Künstler kamen im {month} dazu: {n}.",
  "fries.hours": "{h} STD.",
  "fries.caption": "{mon} · „{title}“",
  "fries.notYet": "KOMMT NOCH",
  "fries.legend": "JEDE TAFEL EIN MONAT · GRÖSSE = HÖRZEIT · BILD UND TITEL = MEISTGEHÖRTER SONG",
  "fries.material": "12 MONATSHYMNEN",
  "fries.masse": "{elapsed} TAFELN",

  // 08 Der Fluss (shown after the Salon)
  "fluss.eyebrow": "DEINE KÜNSTLER IM JAHRESVERLAUF",
  "fluss.leadAll": "{artist} war alle {months} Monate dabei.",
  "fluss.time": "{dur} hast du {artist} gehört.",
  "fluss.lead": "{artist} war in {months} von {months_elapsed} Monaten dabei.",
  "fluss.titleAbstract": "Deine Künstler im Jahresverlauf",
  "fluss.riser": "MEHR GEHÖRT: {artist} · JAN–JUN {h1} %, JUL–DEZ {h2} % DEINER MUSIK",
  "fluss.fader": "WENIGER GEHÖRT: {artist} · JAN–JUN {h1} %, JUL–DEZ {h2} % DEINER MUSIK",
  "fluss.strohfeuer": "KURZ UND HEFTIG · {artist}: {share} % ALLER WIEDERGABEN ZWISCHEN {start} UND {end}",
  "fluss.halvesNote": "Für einen Vergleich der Jahreshälften ist es noch zu früh.",
  "fluss.legend": "JEDES BAND EIN KÜNSTLER · BREITE = HÖRZEIT IM MONAT",
  "fluss.material": "{k} KÜNSTLER · {minutes} MIN.",
  "fluss.masse": "12 MONATE",

  // 09 Sternbild — retired from every walk; the painter stays in code, unreachable.
  "sternbild.eyebrow": "KÜNSTLER",
  "sternbild.title": "Sternbild",
  "sternbild.altCount": "{n} Künstler.",
  "sternbild.lead": "{new_artists} davon hast du {year_phrase} zum ersten Mal gehört.",
  "sternbild.breakout":
    "Am {date} zum ersten Mal „{first_track}“ von {artist}. {days} Tage später spielte {artist} in der Liga deiner Top 10.",
  "sternbild.vielfalt": "KLANGVIELFALT {v}/100 — {band}",
  "sternbild.band.milchstrasse": "weit verstreut wie eine Milchstraße",
  "sternbild.band.mehrere": "mehrere helle Sternbilder",
  "sternbild.band.wenige": "wenige, sehr helle Sterne",
  "sternbild.band.fixstern": "ein Fixstern und sein Gefolge",
  "sternbild.top10": "Deine Top 10 machen {pct} % deiner Hörzeit aus.",
  "sternbild.guest": "Häufigster Gast: {name} ({plays}-mal als Gast).",
  "sternbild.tapNeighbour": "oft zusammen gehört mit {name}",
  "sternbild.tapFirst": "zum ersten Mal am {date}",
  "sternbild.constellation": "STERNBILD {name}",
  "sternbild.material": "{nodes} STERNE · {edges} LINIEN",
  "sternbild.masse": "{constellations} STERNBILDER",

  // 10 Plattenregal
  "regal.eyebrow": "DEIN ALBUM DES JAHRES",
  "regal.title": "„{album}“",
  "regal.titleAbstract": "Dein Plattenregal",
  "regal.lead": "von {artist} – {plays}-mal gehört.",
  "regal.leadPlain": "von {artist}.",
  "regal.leadAbstract": "So viele verschiedene Alben hast du gehört.",
  "regal.count": "Insgesamt {albums_count} Alben, {complete} davon komplett gehört.",
  "regal.countPlain": "Insgesamt {albums_count} Alben.",
  "regal.run": "„{album}“ lief {runs}-mal mit mindestens fünf Songs am Stück.",
  "regal.footMeta": "SONGANZAHL UNBEKANNT: {titles}",
  "regal.footMetaCount": "SONGANZAHL UNBEKANNT: {n} ALBEN",
  "regal.legend": "HÖHE = HÖRZEIT · 6/11 = 6 VON 11 SONGS GEHÖRT · ✓ = KOMPLETT",
  "regal.material": "{albums_count} ALBEN",
  "regal.masse": "{n} RÜCKEN",

  // 11 Salonhängung (shown before the Fluss)
  "salon.eyebrow": "DEIN KÜNSTLER DES JAHRES",
  "salon.lead": "{dur} gehört – länger als alle anderen.",
  "salon.leadNoNumbers": "Niemanden hast du länger gehört.",
  // {plays} = tn("count.times"), {distinct} = tn("salon.distinct"): „312-mal gehört, 24 verschiedene Songs.“
  "salon.count": "{plays} gehört, {distinct}.",
  "salon.distinct": "{n} verschiedene Songs",
  "salon.top": "Am häufigsten lief „{title}“.",
  "salon.plaque": "{rank}. {name} · {dur}",
  "salon.plaqueRank": "{rank}. {name}",
  "salon.plaqueHours": "{h} STD.",
  "salon.plaqueMinutes": "{m} MIN.",
  "salon.missing": "KEIN BILD",
  "salon.footnote": "{n} BILDER NICHT GELADEN: {names}",
  "salon.legend": "RAHMENGRÖSSE = HÖRZEIT · GOLD = PLATZ 1",
  "salon.material": "{n} PORTRÄTS",
  "salon.masse": "SALONHÄNGUNG",

  // 12 Tempo-Relief — retired from every walk; its median BPM is the Finissage accent.
  "relief.display": "{median} BPM",
  "relief.lead": "Dein Jahr lief im Median mit {median} BPM.",
  "relief.dayparts": "{parts}.",
  // The first one of the list starts the sentence and gets a capital letter.
  "relief.daypart.morgens": "morgens {bpm}",
  "relief.daypart.tags": "tagsüber {bpm}",
  "relief.daypart.abends": "abends {bpm}",
  "relief.daypart.nachts": "nachts {bpm}",
  "relief.peak": "GIPFEL {bpm} BPM · {month}, {hour} UHR",
  "relief.extremes": "Langsamster: „{t}“ ({a} BPM) · Schnellster: „{t2}“ ({b} BPM)",
  "relief.coverage": "VERMESSEN: {coverage} % DEINER PLAYS",
  "relief.material": "{measured} VERMESSENE PLAYS ({coverage} %)",
  "relief.masse": "24 STUNDEN × 12 MONATE",

  // 13 Die Fünf
  "fuenf.guessTitle": "Was war dein meistgehörter Song?",
  "fuenf.guessSub": "Einer dieser drei ist es. Tipp – danach kommt die Auflösung.",
  "fuenf.eyebrow": "PLATZ {rank} DEINER MEISTGEHÖRTEN SONGS",
  "fuenf.stats": "{plays}-mal gehört · dabei seit {date}",
  "fuenf.statsNoNumbers": "Dabei seit {date}.",
  "fuenf.binge": "Allein am {date}: {n}-mal.",
  "fuenf.bingeOnce": "Allein am {date}: 1-mal.",
  "fuenf.altSong": "„{title}“ von {artist}.",
  "fuenf.legend": "JEDE KERBE EIN TAG MIT DIESEM SONG",
  "fuenf.skip": "Überspringen",
  "fuenf.material": "{n} SONGS · {plays} WIEDERGABEN",
  "fuenf.masse": "{n} RILLENBILDER",

  // 14 Ohrwurm
  "ohrwurm.eyebrow": "DEIN SONG DES JAHRES",
  "ohrwurm.guessCorrect": "Richtig getippt!",
  "ohrwurm.guessWrong": "Dein Tipp „{guessed}“ ist Platz {rank}.",
  "ohrwurm.title": "„{title}“",
  "ohrwurm.lead": "von {artist} – {plays}-mal gehört.",
  "ohrwurm.leadNoNumbers": "von {artist}.",
  "ohrwurm.word": "Ohrwurm",
  "ohrwurm.displayUnit": "MAL GEHÖRT",
  "ohrwurm.met": "ENTDECKT {date}",
  "ohrwurm.peak": "STÄRKSTE WOCHE AB {date} · {plays}×",
  "ohrwurm.peakPlain": "STÄRKSTE WOCHE AB {date}",
  "ohrwurm.pause": "LÄNGSTE PAUSE {days} TAGE",
  "ohrwurm.last": "ZULETZT {date}",
  "ohrwurm.factOpener": "An {n} Tagen war er dein erster Song.",
  "ohrwurm.factHour": "Am liebsten hast du ihn um {h} Uhr gehört.",
  "ohrwurm.legend": "WIEDERGABEN PRO TAG · JANUAR → DEZEMBER",
  "ohrwurm.material": "{plays} WIEDERGABEN · {days} TAGE",
  "ohrwurm.masse": "{days_in_year} TAGE",

  // 15 Selbstporträt
  "selbst.eyebrow": "DEIN HÖRTYP",
  "selbst.legend": "JE WEITER AUSSEN, DESTO STÄRKER AUSGEPRÄGT",
  "selbst.notMeasured": "NICHT VERMESSEN",
  "selbst.axis.nacht": "NACHT",
  "selbst.axis.treue": "TREUE",
  "selbst.axis.entdeckung": "ENTDECKUNG",
  "selbst.axis.vielfalt": "VIELFALT",
  "selbst.axis.tempo": "TEMPO",
  "selbst.axis.wochenende": "WOCHENENDE",
  "selbst.formula.nacht": "Nacht = Hörzeit zwischen 22 und 5 Uhr ÷ gesamte Hörzeit",
  "selbst.formula.treue": "Treue = Wiederholungen ÷ Wiedergaben",
  "selbst.formula.entdeckung": "Entdeckung = neue Künstler ÷ alle Künstler",
  "selbst.formula.vielfalt": "Vielfalt = Entropie deiner Künstler-Hörzeit, normiert auf 100",
  "selbst.formula.tempo": "Tempo = (Median-BPM − 70) ÷ 80",
  "selbst.formula.wochenende": "Wochenende = Wochenend-Hörzeit ÷ gesamte Hörzeit × 1,75",
  "selbst.material": "6 ACHSEN · 40 KONTUREN",
  "selbst.masse": "ÖL AUF OHR",

  // 14 Finissage — the at-a-glance summary card
  "fin.eyebrow": "DEIN JAHR AUF EINEN BLICK",
  "fin.title": "Hörjahr {year}",
  "fin.heroEyebrow": "KÜNSTLER DES JAHRES",
  "fin.heroSub": "{dur} · {plays} Wiedergaben",
  "fin.heroSubPlain": "Platz 1 nach Hörzeit",
  "fin.heroSong": "Song des Jahres: „{title}“",
  "fin.statHours": "Stunden Musik",
  "fin.statMinutesMusic": "Minuten Musik",
  "fin.statMinutes": "{minutes} Minuten",
  "fin.statPlays": "Wiedergaben",
  "fin.statStreak": "Tage am Stück",
  "fin.statHour": "Lieblingsstunde",
  "fin.peakHour": "{h} Uhr",
  "fin.statNew": "neue Künstler entdeckt",
  "fin.statNewShort": "neue Künstler",
  "fin.statDays": "Tage mit Musik",
  "fin.statDaysOf": "von {total_days}",
  "fin.listArtists": "MEISTGEHÖRTE KÜNSTLER",
  "fin.listSongs": "MEISTGEHÖRTE SONGS",
  "fin.songSub": "{plays}-mal · {artist}",
  "fin.colors": "FARBEN DEINES JAHRES",
  "fin.colorsShort": "FARBEN",
  "fin.tempo": "TYPISCHES TEMPO",
  "fin.tempoShort": "TEMPO",
  "fin.tempoValue": "{bpm} BPM",
  "fin.noteStand": "STAND {date} {time}",
  "fin.noteFailures": "{parts} NICHT GELADEN",
  "fin.alt":
    "Hörjahr {year} auf einen Blick: {amount} Musik, {plays} Wiedergaben, längste Serie {streak}, Lieblingsstunde {hour} Uhr, {new} neue Künstler. Künstler des Jahres: {artist}. Meistgehörte Songs: {songs}.",
  "fin.altNoNumbers":
    "Hörjahr {year} auf einen Blick: längste Serie {streak}, Lieblingsstunde {hour} Uhr, {new} neue Künstler. Künstler des Jahres: {artist}. Meistgehörte Songs: {songs}.",
  "fin.altHiddenArtist": "Platz 1 (Name verborgen)",
  "fin.altHiddenSongs": "{n} Songs (Namen verborgen)",
  "finissage.actionStudio": "Druckstudio öffnen",
  "finissage.actionShare": "Übersicht teilen",
  "finissage.actionReplay": "Noch einmal ansehen",
  "finissage.actionRundgang": "Alle Bilder",
  "finissage.material": "{exhibits} BILDER · {play_count} WIEDERGABEN",
  "finissage.masse": "KATALOG",

  // Hall headings (Rundgang and Übersicht only; the story has no hall interstitials)
  "saal.saal_1": "ZEIT · WANN DU GEHÖRT HAST",
  "saal.saal_2": "MENSCHEN · WEN DU GEHÖRT HAST",
  "saal.saal_3": "HÖHEPUNKTE · DEINE LIEBLINGE",

  // Übersicht, Druckstudio and share copy
  "overview.eyebrow": "{n} BILDER · STAND {date}",
  "overview.eyebrowFinal": "{n} BILDER",
  "overview.headline": "{amount} Musik, {times} auf Play gedrückt.",
  "overview.body": "Dein Jahr in {n} Bildern – gefärbt von den Covern, die du gehört hast.",
  "overview.open": "Hörjahr ansehen",
  "studio.museumsschild": "Museumsschild",
  "studio.museumsschildHint": "Exponatnummer, Material, Maße, Unikat",
  "studio.zahlenHint": "Wiedergaben, Stunden und Minuten zeigen",
  "share.text": "Mein Hörjahr {year} auf einen Blick.",
  "chrome.restoration": "Fehlt dieses Jahr: {detail}",

  // Werkschild (Museumsschild) & frame
  "werk.plate": "{nn} · {title}",
  "werk.number": "EXPONAT {nn}/{total}",
  "werk.material": "MATERIAL: {material}",
  "werk.materialPrivate": "MATERIAL: DEIN HÖRJAHR {year}",
  "werk.masse": "MASSE: {masse}",
  "werk.unikat": "UNIKAT {unikat} · LOGGERYTHM {year}",
  "frame.header": "HÖRJAHR {year}",
  "frame.headerPreview": "HÖRJAHR {year} · STAND {date}",
  "frame.brand": "LOGGERYTHM",
  "edition.preview": "STAND {date}",
  "image.coverMissing": "KEIN COVER",
  "image.portraitMissing": "KEIN BILD",
  "image.abstract": "ABSTRAKT",
  "werk.footCovers": "COVER NICHT GELADEN: {titles}",
  "werk.footClamped": "FARBTON FÜR LESBARKEIT AUFGEHELLT: {names}",
  "werk.footSampled": "1 PUNKT ≈ {ppp} WIEDERGABEN",

  // What the pointer lies on
  "hit.noMusic": "Keine Musik",
  "hit.artist": "Künstler",
  "hit.top": "Top: {title}",
  "hit.minutes": "{months} Min.",
  "hit.peakMonth": "Am stärksten im {month}",
  "hit.rank": "Rang {rank}",
  "hit.distinct": "{n} verschiedene Songs",
  "hit.firstHeard": "Zuerst gehört: {date}",
  "hit.noImage": "Kein Bild: {cause}",
  "hit.plays": "{n} Plays",
  "hit.hours": "{from}–{to} Uhr",

  // Accessibility
  "alt.exhibit": "Bild {nn}, {title}: {text}",
} as const;

export type StringKey = keyof typeof STRINGS;

/**
 * Singular forms of the count templates whose plural would read „1 Tage“,
 * „1 Alben“ … — picked by {@link tn} when the count is exactly 1. Every template
 * that shows a count which can be 1 goes through {@link tn}; a template with
 * several counts takes `count.*` parts, each picked on its own. Android's
 * catalog (mobile wrappedExhibitionStrings.ts) carries the same singulars, and
 * a mobile test checks that every key both catalogs share is singular here too.
 * Entries equal to their plural exist because English needs a singular there.
 */
export const SINGULAR = {
  "count.plays": "{n} Wiedergabe",
  "count.playsCaps": "{n} WIEDERGABE",
  "count.daysCaps": "{n} TAG",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} KÜNSTLERBILD",
  "count.albumsCaps": "{n} ALBUM",
  "count.times": "einmal",
  "fmt.long.hours": "{h} Stunde",
  "fmt.long.minutes": "{m} Minute",
  "ersterTon.repeat": "Danach hast du ihn noch einmal gehört.",
  "bohrkern.display": "{hours} Stunde",
  "bohrkern.displayMinutes": "{minutes} Minute",
  "bohrkern.eqTrack": "Das reicht, um „{title}“ {times}-mal hintereinander zu hören.",
  "bohrkern.calloutGap": "LÄNGSTE PAUSE · {start} · 1 TAG",
  "bohrkern.calloutSession": "LÄNGSTE SITZUNG · {date} · {dur} · {n} SONG",
  "webteppich.display": "{days} Tag",
  "webteppich.lead": "Deine längste Serie war ein einzelner Tag: {start}.",
  "webteppich.current": "Gerade läuft eine neue Serie: 1 Tag.",
  "webteppich.gap": "Längste Pause: 1 Tag. Danach kam „{title}“ ({date}).",
  "webteppich.gapAbstract": "Längste Pause: 1 Tag, bis zum {date}.",
  "webteppich.streakLabel": "{days} TAG AM STÜCK",
  "sternbild.breakout":
    "Am {date} zum ersten Mal „{first_track}“ von {artist}. {days} Tag später spielte {artist} in der Liga deiner Top 10.",
  "sternbild.guest": "Häufigster Gast: {name} (einmal als Gast).",
  "sternbild.masse": "{constellations} STERNBILD",
  "regal.lead": "von {artist} – einmal gehört.",
  "regal.run": "„{album}“ lief {runs}-mal mit mindestens fünf Songs am Stück.",
  "regal.footMetaCount": "SONGANZAHL UNBEKANNT: {n} ALBUM",
  "salon.distinct": "{n} Song",
  "salon.footnote": "1 BILD NICHT GELADEN: {names}",
  "fuenf.stats": "einmal gehört · dabei seit {date}",
  "ohrwurm.pause": "LÄNGSTE PAUSE {days} TAG",
  "ohrwurm.factOpener": "An einem Tag war er dein erster Song.",
  "ohrwurm.material": "{plays} WIEDERGABEN · {days} TAG",
  "fin.heroSub": "{dur} · {plays} Wiedergabe",
  "fin.statHours": "Stunde Musik",
  "fin.statMinutesMusic": "Minute Musik",
  "fin.statMinutes": "{minutes} Minute",
  "fin.statPlays": "Wiedergabe",
  "fin.statStreak": "Tag am Stück",
  "fin.statNew": "neuer Künstler entdeckt",
  "fin.statNewShort": "neuer Künstler",
  "fin.statDays": "Tag mit Musik",
  "hit.distinct": "{n} verschiedene Songs",
} as const satisfies Partial<Record<StringKey, string>>;

export type CountKey = keyof typeof SINGULAR;

/** Both languages; {@link t} and {@link tn} answer in the app language. */
export const templateStrings = defineStrings<Readonly<Record<StringKey, string>>>({ de: STRINGS, en: STRINGS_EN });
export const singularStrings = defineStrings<Readonly<Record<CountKey, string>>>({ de: SINGULAR, en: SINGULAR_EN });

export type Vars = Record<string, string | number>;

/** Fill a template; every `{placeholder}` must be provided (fail loud). */
export function t(key: StringKey, vars: Vars = {}): string {
  const template = templateStrings[key];
  if (template === undefined) throw new Error(exhibitionErrorStrings.textMissing(key));
  return fill(key, template, vars);
}

/** {@link t} for a count template: the singular form when `count` is 1. */
export function tn(key: CountKey, count: number, vars: Vars = {}): string {
  if (!Number.isFinite(count)) throw new Error(`Exhibition text ${key}: invalid count ${count}.`);
  return count === 1 ? fill(key, singularStrings[key], vars) : t(key, vars);
}

function fill(key: string, template: string, vars: Vars): string {
  return template.replace(/\{([a-z0-9_]+)\}/gi, (_m, name: string) => {
    const value = vars[name];
    if (value === undefined || value === null) {
      throw new Error(`Exhibition text ${key}: placeholder {${name}} is missing.`);
    }
    return String(value);
  });
}

/** Placeholders a template expects (used by tests and the Android parity check). */
export function placeholdersOf(key: StringKey): string[] {
  return [...templateStrings[key].matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => m[1]).sort();
}

/**
 * What each picture shows, in plain words — the label a listener reads first in the
 * overview and the Rundgang; the museum title (`EXHIBIT_TITLES`) is only small print beside it.
 */
export const EXHIBIT_PLAIN = defineStrings<Readonly<Record<ExhibitId, string>>>({ de: {
  vernissage: "Dein Hörjahr",
  erster_ton: "Dein erster Song",
  pigment: "Die Farben deines Jahres",
  bohrkern: "Deine Hörzeit",
  jahresuhr: "Deine Lieblingsstunde",
  webteppich: "Deine längste Serie",
  fries: "Dein Song jedes Monats",
  fluss: "Deine Künstler im Jahresverlauf",
  sternbild: "Wer mit wem",
  plattenregal: "Dein Album des Jahres",
  salon: "Deine meistgehörten Künstler",
  relief: "Dein Tempo",
  die_fuenf: "Deine meistgehörten Songs",
  ohrwurm: "Dein Song des Jahres",
  selbstportraet: "Dein Hörtyp",
  finissage: "Dein Jahr auf einen Blick",
}, en: {
  vernissage: "Your year in sound",
  erster_ton: "Your first song",
  pigment: "The colors of your year",
  bohrkern: "Your listening time",
  jahresuhr: "Your favorite hour",
  webteppich: "Your longest streak",
  fries: "Your song of every month",
  fluss: "Your artists across the year",
  sternbild: "Who goes with whom",
  plattenregal: "Your album of the year",
  salon: "Your most played artists",
  relief: "Your tempo",
  die_fuenf: "Your most played songs",
  ohrwurm: "Your song of the year",
  selbstportraet: "Your listener type",
  finissage: "Your year at a glance",
} });

export const EXHIBIT_TITLES = defineStrings<Readonly<Record<ExhibitId, string>>>({ de: {
  vernissage: "Vernissage",
  erster_ton: "Der erste Ton",
  pigment: "Pigment",
  bohrkern: "Bohrkern",
  jahresuhr: "Jahresuhr",
  webteppich: "Webteppich",
  fries: "Jahresfries",
  fluss: "Der Fluss",
  sternbild: "Sternbild",
  plattenregal: "Plattenregal",
  salon: "Salonhängung",
  relief: "Tempo-Relief",
  die_fuenf: "Die Fünf",
  ohrwurm: "Biografie eines Ohrwurms",
  selbstportraet: "Selbstporträt",
  finissage: "Finissage",
}, en: {
  vernissage: "Vernissage",
  erster_ton: "The First Note",
  pigment: "Pigment",
  bohrkern: "Core Sample",
  jahresuhr: "Year Clock",
  webteppich: "Woven Calendar",
  fries: "Year Frieze",
  fluss: "The River",
  sternbild: "Constellation",
  plattenregal: "Record Shelf",
  salon: "Salon Hang",
  relief: "Tempo Relief",
  die_fuenf: "The Five",
  ohrwurm: "Biography of an Earworm",
  selbstportraet: "Self-Portrait",
  finissage: "Finissage",
} });
