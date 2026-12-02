/**
 * German copy of the Hörjahr exhibition. Keys are shared with the Android catalog
 * (spec §5); `{name}` placeholders are filled by {@link t}, which throws on a
 * missing value so a half-filled sentence never reaches the wall.
 */

export const STRINGS = {
  // Count parts for templates that hold more than one count (each picks its own singular via tn)
  "count.plays": "{n} Wiedergaben",
  "count.playsCaps": "{n} WIEDERGABEN",
  "count.daysCaps": "{n} TAGE",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} KÜNSTLERBILDER",
  "count.albumsCaps": "{n} ALBEN",
  "count.times": "{n}-mal",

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
  // Retired by the clarity plan; still read by the current painter until its rewrite, then delete.
  "vernissage.title": "{display_name}",
  "vernissage.titleAnonymous": "Hörjahr {year}",
  "vernissage.subtitle": "Dein Jahr in {available_count} Bildern",
  "vernissage.leadSampled": "So oft hast du {year_phrase} auf Play gedrückt.",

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
  // Retired: the art no longer repeats the eyebrow.
  "ersterTon.stamp": "TAG {day} · {time}",

  // 03 Pigment
  "pigment.eyebrow": "DIE FARBEN DEINES JAHRES",
  "pigment.title": "{plain}",
  "pigment.lead": "{share_pct} % deiner Musik hatte ein Cover in {plain}.",
  "pigment.howto": "Die fünf Farben kommen aus deinen Covern. Je breiter der Streifen, desto mehr Hörzeit.",
  "pigment.field": "{plain} · {share_pct} %",
  "pigment.fieldMonth": "MEIST IM {month}",
  "pigment.failures": "{failed} VON {attempted} COVERN NICHT GELADEN: {titles}",
  "pigment.failuresUntitled": "{failed} VON {attempted} COVERN NICHT GELADEN",
  "pigment.material": "{covers} COVER · {pixels} PIXEL",
  "pigment.masse": "5 FARBEN",
  // Retired: the bare percentage display.
  "pigment.display": "{share_pct} %",

  // 04 Bohrkern
  "bohrkern.eyebrow": "DEINE HÖRZEIT",
  "bohrkern.display": "{hours} Stunden",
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
  // Retired: unit under the old in-art numeral, second equivalence note.
  "bohrkern.unit": "STUNDEN",
  "bohrkern.eqAlbum": "…oder „{album}“ {times}-mal durchzuhören (gehörte Länge {len}).",

  // 05 Jahresuhr
  "jahresuhr.eyebrow": "DEINE LIEBLINGSSTUNDE",
  "jahresuhr.display": "{peak_hour} Uhr",
  "jahresuhr.lead": "Um {peak_hour} Uhr lief bei dir am meisten Musik.",
  "jahresuhr.night": "{night_share_pct} % deiner Hörzeit lagen nachts, zwischen 22 und 5 Uhr.",
  "jahresuhr.split": "Werktags lief „{a}“ am meisten, am Wochenende „{b}“.",
  "jahresuhr.latest": "SPÄTESTER SONG · {time} UHR, {date} · „{title}“",
  "jahresuhr.latestShort": "SPÄTESTER SONG · {time} UHR, {date}",
  "jahresuhr.earliest": "FRÜHESTER SONG · {time} UHR, {date}",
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
  // Retired: the busiest-month note.
  "webteppich.month": "Der dichteste Monat: {month} mit {n} aktiven Tagen.",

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
  "fries.legend": "JEDE TAFEL EIN MONAT · GRÖSSE = HÖRZEIT · TITEL = MEISTGEHÖRTER SONG",
  "fries.material": "12 MONATSHYMNEN",
  "fries.masse": "{elapsed} TAFELN",
  // Retired: first/last stone drawings.
  "fries.firstStone": "GRUNDSTEIN · {date} · „{title}“",
  "fries.lastStone": "SCHLUSSSTEIN · {date} · „{title}“",
  "fries.lastStoneSoFar": "BISHER ZULETZT · {date} · „{title}“",

  // 08 Der Fluss (shown after the Salon)
  "fluss.eyebrow": "DEINE KÜNSTLER IM JAHRESVERLAUF",
  "fluss.leadAll": "{artist} war jeden Monat dabei.",
  "fluss.lead": "{artist} war in {months} von {months_elapsed} Monaten dabei.",
  "fluss.titleAbstract": "Deine Künstler im Jahresverlauf",
  "fluss.riser": "MEHR GEHÖRT · {artist} · {h1} % → {h2} %",
  "fluss.fader": "WENIGER GEHÖRT · {artist} · {h1} % → {h2} %",
  "fluss.strohfeuer": "KURZ UND HEFTIG · {artist}: {share} % ALLER WIEDERGABEN ZWISCHEN {start} UND {end}",
  "fluss.halvesNote": "Für einen Vergleich der Jahreshälften ist es noch zu früh.",
  "fluss.legend": "JEDES BAND EIN KÜNSTLER · BREITE = HÖRZEIT IM MONAT",
  "fluss.legendHalves": " · % = ANTEIL 1. → 2. JAHRESHÄLFTE",
  "fluss.material": "{k} KÜNSTLER · {minutes} MIN.",
  "fluss.masse": "12 MONATE",

  // 09 Sternbild — retired from every walk; the painter stays in code, unreachable.
  "sternbild.eyebrow": "KÜNSTLER",
  "sternbild.lead": "{new_artists} davon hast du {year_phrase} zum ersten Mal gehört.",
  "sternbild.breakout":
    "Am {date} zum ersten Mal „{first_track}“ von {artist}. {days} Tage später spielte {artist} in der Liga deiner Top 10.",
  "sternbild.vielfalt": "KLANGVIELFALT {v}/100 — {band}",
  "sternbild.band.milchstrasse": "weit verstreut wie eine Milchstraße",
  "sternbild.band.mehrere": "mehrere helle Sternbilder",
  "sternbild.band.wenige": "wenige, sehr helle Sterne",
  "sternbild.band.fixstern": "ein Fixstern und sein Gefolge",
  "sternbild.top10": "Deine Top 10 machen {pct} % deiner Hörzeit aus.",
  "sternbild.guest": "Häufigster Gast: {name} ({plays} Plays als Feature).",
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
  // Retired: complete-count and era notes.
  "regal.complete": "Komplett gehört: {n} Alben.",
  "regal.era": "Ältestes Album im Regal: „{album}“ ({year}).",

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
  "salon.missing": "KEIN BILD",
  "salon.footnote": "{n} BILDER NICHT GELADEN: {names}",
  "salon.legend": "RAHMENGRÖSSE = HÖRZEIT · GOLD = PLATZ 1",
  "salon.material": "{n} PORTRÄTS",
  "salon.masse": "SALONHÄNGUNG",
  // Retired: first-heard and deepest-dive notes.
  "salon.first": "Dieses Jahr zuerst am {date}.",
  "salon.deepest": "Tiefster Tauchgang: {distinct} Songs von {artist}.",

  // 12 Tempo-Relief — retired from every walk; its median BPM is the Finissage accent.
  "relief.display": "{median} BPM",
  "relief.lead": "Dein Jahr lief im Median mit {median} BPM.",
  "relief.dayparts": "{parts}.",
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
  // Retired: guess result moved from the eyebrow into the first note; outplayed fact.
  "ohrwurm.eyebrowCorrect": "DEIN SONG DES JAHRES",
  "ohrwurm.eyebrowWrong": "DEIN SONG DES JAHRES",
  "ohrwurm.factOutplayed": "Öfter gehört als {k} deiner Künstler mit allen ihren Songs.",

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
  // Retired: ungrammatical „ZWISCHEN … UND …“ line.
  "selbst.between": "ZWISCHEN {archetype} UND {neighbour}",

  // 14 Finissage — the at-a-glance summary card
  "fin.eyebrow": "DEIN JAHR AUF EINEN BLICK",
  "fin.title": "Hörjahr {year}",
  "fin.heroEyebrow": "KÜNSTLER DES JAHRES",
  "fin.heroSub": "{dur} · {plays} Wiedergaben",
  "fin.heroSubPlain": "Platz 1 nach Hörzeit",
  "fin.heroSong": "Song des Jahres: „{title}“",
  "fin.statHours": "Stunden Musik",
  "fin.statMinutes": "{minutes} Minuten",
  "fin.statPlays": "Wiedergaben",
  "fin.statStreak": "Tage am Stück",
  "fin.statHour": "Lieblingsstunde",
  "fin.statNew": "neue Künstler entdeckt",
  "fin.statDays": "Tage mit Musik",
  "fin.statDaysOf": "von {total_days}",
  "fin.listArtists": "MEISTGEHÖRTE KÜNSTLER",
  "fin.listSongs": "MEISTGEHÖRTE SONGS",
  "fin.songSub": "{plays}-mal · {artist}",
  "fin.colors": "FARBEN DEINES JAHRES",
  "fin.tempo": "TYPISCHES TEMPO",
  "fin.tempoValue": "{bpm} BPM",
  "fin.noteStand": "STAND {date} {time}",
  "fin.noteHours": "STUNDEN = VOLLE LÄNGE GESTARTETER SONGS",
  "fin.noteTempo": "TEMPO FÜR {pct} % GEMESSEN",
  "fin.noteTaktDefault": "TAKT: STANDARD",
  "fin.noteSampling": "1 PUNKT ≈ {ppp} WIEDERGABEN",
  "fin.noteFailures": "{parts} NICHT GELADEN",
  "fin.noteMissing": "OHNE: {titles}",
  "fin.alt":
    "Hörjahr {year} auf einen Blick: {hours} Stunden Musik, {plays} Wiedergaben, längste Serie {streak}, Lieblingsstunde {hour} Uhr, {new} neue Künstler. Künstler des Jahres: {artist}. Meistgehörte Songs: {songs}.",
  "fin.altNoNumbers":
    "Hörjahr {year} auf einen Blick: längste Serie {streak}, Lieblingsstunde {hour} Uhr, {new} neue Künstler. Künstler des Jahres: {artist}. Meistgehörte Songs: {songs}.",
  "finissage.actionStudio": "Druckstudio öffnen",
  "finissage.actionShare": "Übersicht teilen",
  "finissage.actionReplay": "Noch einmal ansehen",
  "finissage.actionRundgang": "Alle Bilder",
  "finissage.restoration": "FEHLT DIESES JAHR: {detail}",
  // Retired: the old catalogue Finissage (replaced by fin.*); delete with its painter.
  "finissage.eyebrow": "FINISSAGE",
  "finissage.title": "Hörjahr {year}",
  "finissage.last": "ZULETZT GEHÖRT · {date} {time} · „{title}“ — Fortsetzung folgt …",
  "finissage.lastPast": "ZULETZT GEHÖRT · {date} {time} · „{title}“",
  "finissage.noteStand": "STAND {cutoff}. ZEITZONE {tz}.",
  "finissage.noteSampling": "1 PUNKT ≈ {ppp} WIEDERGABEN.",
  "finissage.noteTempo": "TEMPO GEMESSEN: {bpm_coverage} %.",
  "finissage.noteDefaultBeat": "TAKT: STANDARD – ZU WENIG TEMPODATEN.",
  "finissage.noteFailures": "{parts} NICHT GELADEN.",
  "finissage.noteDuration": "STUNDEN = VOLLE LÄNGE GESTARTETER SONGS.",
  "finissage.material": "{exhibits} BILDER · {play_count} WIEDERGABEN",
  "finissage.masse": "KATALOG",

  // Hall headings (Rundgang and Übersicht only; the story has no hall interstitials)
  "saal.saal_1": "ZEIT · WANN DU GEHÖRT HAST",
  "saal.saal_2": "MENSCHEN · WEN DU GEHÖRT HAST",
  "saal.saal_3": "HÖHEPUNKTE · DEINE LIEBLINGE",
  "saal.range": "BILDER {a}–{b}",
  "saal.single": "BILD {a}",

  // Übersicht, Druckstudio and share copy
  "overview.eyebrow": "{n} BILDER · STAND {date}",
  "overview.eyebrowFinal": "{n} BILDER",
  "overview.headline": "{hours} Stunden Musik, {plays}-mal auf Play gedrückt.",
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

  // Accessibility
  "alt.exhibit": "Bild {nn}, {title}: {text}",
  "alt.hall": "{hall}, {range}",
} as const;

export type StringKey = keyof typeof STRINGS;

/**
 * Singular forms of the count templates whose plural would read „1 Tage“,
 * „1 Alben“ … — picked by {@link tn} when the count is exactly 1. Every template
 * that shows a count which can be 1 goes through {@link tn}; a template with
 * several counts takes `count.*` parts, each picked on its own. Android's
 * catalog (mobile wrappedExhibitionStrings.ts) carries the same singulars, and
 * a mobile test checks that every key both catalogs share is singular here too.
 */
export const SINGULAR = {
  "count.plays": "{n} Wiedergabe",
  "count.playsCaps": "{n} WIEDERGABE",
  "count.daysCaps": "{n} TAG",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} KÜNSTLERBILD",
  "count.albumsCaps": "{n} ALBUM",
  "count.times": "einmal",
  "ersterTon.repeat": "Danach hast du ihn noch einmal gehört.",
  "bohrkern.display": "{hours} Stunde",
  "bohrkern.calloutGap": "LÄNGSTE PAUSE · {start} · 1 TAG",
  "bohrkern.calloutSession": "LÄNGSTE SITZUNG · {date} · {dur} · {n} SONG",
  "webteppich.display": "{days} Tag",
  "webteppich.lead": "Deine längste Serie war ein einzelner Tag: {start}.",
  "webteppich.current": "Gerade läuft eine neue Serie: 1 Tag.",
  "webteppich.gap": "Längste Pause: 1 Tag. Danach kam „{title}“ ({date}).",
  "webteppich.gapAbstract": "Längste Pause: 1 Tag, bis zum {date}.",
  "webteppich.streakLabel": "{days} TAG AM STÜCK",
  "webteppich.month": "Der dichteste Monat: {month} mit {n} aktiven Tag.",
  "sternbild.breakout":
    "Am {date} zum ersten Mal „{first_track}“ von {artist}. {days} Tag später spielte {artist} in der Liga deiner Top 10.",
  "sternbild.guest": "Häufigster Gast: {name} ({plays} Play als Feature).",
  "sternbild.masse": "{constellations} STERNBILD",
  "regal.lead": "von {artist} – einmal gehört.",
  "regal.complete": "Komplett gehört: {n} Album.",
  "regal.footMetaCount": "SONGANZAHL UNBEKANNT: {n} ALBUM",
  "salon.distinct": "{n} Song",
  "salon.footnote": "1 BILD NICHT GELADEN: {names}",
  "fuenf.stats": "einmal gehört · dabei seit {date}",
  "ohrwurm.pause": "LÄNGSTE PAUSE {days} TAG",
  "ohrwurm.factOpener": "An einem Tag war er dein erster Song.",
  "ohrwurm.material": "{plays} WIEDERGABEN · {days} TAG",
  "fin.heroSub": "{dur} · {plays} Wiedergabe",
  "fin.statHours": "Stunde Musik",
  "fin.statMinutes": "{minutes} Minute",
  "fin.statPlays": "Wiedergabe",
  "fin.statStreak": "Tag am Stück",
  "fin.statNew": "neuer Künstler entdeckt",
  "fin.statDays": "Tag mit Musik",
} as const satisfies Partial<Record<StringKey, string>>;

export type CountKey = keyof typeof SINGULAR;

export type Vars = Record<string, string | number>;

/** Fill a template; every `{placeholder}` must be provided (fail loud). */
export function t(key: StringKey, vars: Vars = {}): string {
  const template: string = STRINGS[key];
  if (template === undefined) throw new Error(`Hörjahr-Text fehlt: ${key}`);
  return fill(key, template, vars);
}

/** {@link t} for a count template: the singular form when `count` is 1. */
export function tn(key: CountKey, count: number, vars: Vars = {}): string {
  if (!Number.isFinite(count)) throw new Error(`Hörjahr-Text ${key}: ungültige Anzahl ${count}.`);
  return count === 1 ? fill(key, SINGULAR[key], vars) : t(key, vars);
}

function fill(key: string, template: string, vars: Vars): string {
  return template.replace(/\{([a-z0-9_]+)\}/gi, (_m, name: string) => {
    const value = vars[name];
    if (value === undefined || value === null) {
      throw new Error(`Hörjahr-Text ${key}: Platzhalter {${name}} fehlt.`);
    }
    return String(value);
  });
}

/** Placeholders a template expects (used by tests and the Android parity check). */
export function placeholdersOf(key: StringKey): string[] {
  return [...STRINGS[key].matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => m[1]).sort();
}

export const EXHIBIT_TITLES = {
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
} as const;

/** Finissage catalog line labels of the retired catalogue Finissage; delete with its painter. */
export const CATALOG_LABELS = {
  vernissage: "VERNISSAGE",
  erster_ton: "DER ERSTE TON",
  pigment: "PIGMENT",
  bohrkern: "BOHRKERN",
  jahresuhr: "JAHRESUHR",
  webteppich: "WEBTEPPICH",
  fries: "JAHRESFRIES",
  fluss: "DER FLUSS",
  sternbild: "STERNBILD",
  plattenregal: "PLATTENREGAL",
  salon: "SALONHÄNGUNG",
  relief: "TEMPO-RELIEF",
  die_fuenf: "DIE FÜNF",
  ohrwurm: "OHRWURM",
  selbstportraet: "SELBSTPORTRÄT",
} as const;
