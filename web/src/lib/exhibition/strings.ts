/**
 * German copy of the Hörjahr exhibition. Keys are shared with the Android catalog
 * (spec §5); `{name}` placeholders are filled by {@link t}, which throws on a
 * missing value so a half-filled sentence never reaches the wall.
 */

export const STRINGS = {
  // Count parts for templates that hold more than one count (each picks its own singular via tn)
  "count.plays": "{n} Plays",
  "count.playsCaps": "{n} PLAYS",
  "count.daysCaps": "{n} TAGE",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} PORTRÄTS",
  "count.albumsCaps": "{n} ALBEN",

  // 01 Vernissage
  "vernissage.eyebrow": "HÖRJAHR {year} · {edition_label}",
  "vernissage.title": "{display_name}",
  "vernissage.titleAnonymous": "Hörjahr {year}",
  "vernissage.subtitle": "Eine Ausstellung in {available_count} Exponaten",
  "vernissage.lead": "{play_count} Mal hast du {year_phrase} auf Play gedrückt. Jeder Punkt hier ist einer davon.",
  "vernissage.leadSampled":
    "{play_count} Mal hast du {year_phrase} auf Play gedrückt. Jeder Punkt hier steht für {plays_per_point} davon – in der Reihenfolge, in der sie passiert sind.",
  "vernissage.material": "{play_count} · {active_days}",
  "vernissage.masse": "{days_in_year} TAGE × 24 STUNDEN",
  "vernissage.footnote": "GRISAILLE: {grisaille_pct} % OHNE VERMESSENES COVER",

  // 02 Der erste Ton
  "ersterTon.eyebrow": "{date} · {time}",
  "ersterTon.lead": "Dein Jahr begann mit „{title}“ von {artist}.",
  "ersterTon.repeat": "Danach lief der Song noch {n} Mal.",
  "ersterTon.never": "Danach nie wieder.",
  "ersterTon.like": "Erstes Herz des Jahres: „{title}“ am {date}.",
  "ersterTon.alsoLast": "Und er war auch dein bisher letzter Ton.",
  "ersterTon.material": "1 PLAY · {time}",
  "ersterTon.masse": "1 COVER",
  "ersterTon.stamp": "TAG {day} · {time}",

  // 03 Pigment
  "pigment.display": "{share_pct} %",
  "pigment.lead": "Dein Jahr war zu {share_pct} % {name}.",
  "pigment.field": "{name} · {share_pct} %",
  "pigment.fieldMonth": "GEHÖRTE DEM {month}",
  "pigment.failures": "{failed} VON {attempted} COVERN NICHT LADBAR: {titles}…",
  "pigment.material": "{covers} COVER · {pixels} PIXEL",
  "pigment.masse": "5 PIGMENTE",

  // 04 Bohrkern
  "bohrkern.eyebrow": "ABSPIELZEIT · GESTARTETE TITEL",
  "bohrkern.unit": "STUNDEN",
  "bohrkern.lead": "{active_days} von {total_days} Tagen lief Musik – im Schnitt {avg} pro aktivem Tag.",
  "bohrkern.eqTrack": "Genug Zeit, um „{title}“ {times}-mal am Stück zu hören.",
  "bohrkern.eqAlbum": "…oder „{album}“ {times}-mal durchzuhören (gehörte Länge {len}).",
  "bohrkern.calloutDay": "SCHICHT {date} — {dur}",
  "bohrkern.calloutDayPlain": "SCHICHT {date}",
  "bohrkern.calloutSessionPlain": "LÄNGSTE SITZUNG {date}",
  "bohrkern.calloutGap": "STILLE {start}–{end} · {days} TAGE",
  "bohrkern.calloutSession": "LÄNGSTE SITZUNG {date} · {dur} · {n} TITEL",
  "bohrkern.footnote": "GEZÄHLT WIRD DIE VOLLE LÄNGE JEDES GESTARTETEN TITELS.",
  "bohrkern.material": "{hours} H GESTARTETER TITEL",
  "bohrkern.masse": "{active_days} SCHICHTEN",

  // 05 Jahresuhr
  "jahresuhr.display": "{peak_hour} Uhr",
  "jahresuhr.lead": "Deine Stunde war {peak_hour} Uhr. {night_share_pct} % deiner Hörzeit lagen zwischen 22 und 5 Uhr.",
  "jahresuhr.latest": "SPÄTESTER TON · {time}, {date} — „{title}“",
  "jahresuhr.latestShort": "SPÄTESTER TON · {time}, {date}",
  "jahresuhr.earliest": "FRÜHESTER TON · {time}, {date}",
  "jahresuhr.split": "Werktags „{a}“ · am Wochenende „{b}“",
  "jahresuhr.material": "{play_count} PLAYS",
  "jahresuhr.masse": "24 STUNDEN × 12 MONATE",

  // 06 Webteppich
  "webteppich.display": "{days} Tage",
  "webteppich.lead": "Deine längste Serie: {days} Tage am Stück, {start} – {end}.",
  "webteppich.gap": "Nach {days} Tagen Stille kam „{title}“ zurück ({date}).",
  "webteppich.current": "Aktuell: {days} Tage in Folge.",
  "webteppich.month": "Der dichteste Monat: {month} mit {n} aktiven Tagen.",
  "webteppich.material": "{active_days} STICHE",
  "webteppich.masse": "{weeks} WOCHEN × 7 TAGE",

  // 07 Jahresfries
  "fries.lead": "{month} war dein lautester Monat: {dur}.",
  "fries.leadPlain": "{month} war dein lautester Monat.",
  "fries.season.winter": "Winter klang nach „{title}“.",
  "fries.season.fruehling": "Frühling klang nach „{title}“.",
  "fries.season.sommer": "Sommer klang nach „{title}“.",
  "fries.season.herbst": "Herbst klang nach „{title}“.",
  "fries.firstStone": "GRUNDSTEIN · {date} · „{title}“",
  "fries.lastStone": "SCHLUSSSTEIN · {date} · „{title}“",
  "fries.lastStoneSoFar": "BISHER ZULETZT · {date} · „{title}“",
  "fries.discovery": "Die meisten Entdeckungen: {month} ({n} neue Künstler).",
  "fries.notYet": "NOCH NICHT",
  "fries.material": "12 MONATSHYMNEN",
  "fries.masse": "{elapsed} TAFELN",

  // 08 Der Fluss
  "fluss.lead": "{artist} floss in {months} von {months_elapsed} Monaten.",
  "fluss.riser": "STEIGT · {artist} · {h1} % → {h2} %",
  "fluss.fader": "VERSIEGT · {artist} · {h1} % → {h2} %",
  "fluss.strohfeuer": "STROHFEUER · {artist} — {share} % aller Plays zwischen {start} und {end}",
  "fluss.halvesNote": "DIE ZWEITE JAHRESHÄLFTE IST NOCH ZU KURZ FÜR EINEN VERGLEICH.",
  "fluss.material": "{k} KÜNSTLER · {minutes} MIN",
  "fluss.masse": "12 MONATE",

  // 09 Sternbild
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
  "regal.eyebrow": "ALBEN",
  "regal.lead": "Ganz oben im Regal: „{album}“ von {artist} — {plays} Plays.",
  "regal.leadPlain": "Ganz oben im Regal: „{album}“ von {artist}.",
  "regal.complete": "Komplett gehört: {n} Alben.",
  "regal.run": "Am Stück gehört: „{album}“, {runs}-mal mindestens fünf Titel in Folge.",
  "regal.era": "Ältestes Album im Regal: „{album}“ ({year}).",
  "regal.material": "{albums_count} ALBEN",
  "regal.masse": "{n} RÜCKEN",

  // 11 Salonhängung
  "salon.eyebrow": "IN DER MITTE DER WAND",
  "salon.lead": "{plays}, {dur} — {distinct}.",
  "salon.leadNoNumbers": "{distinct}, {share} % deiner Hörzeit.",
  "salon.distinct": "{n} verschiedene Songs",
  "salon.top": "Am häufigsten: „{title}“.",
  "salon.first": "Dieses Jahr zuerst am {date}.",
  "salon.deepest": "Tiefster Tauchgang: {distinct} Songs von {artist}.",
  "salon.plaque": "{name} · {plays}",
  "salon.plaqueRank": "{name} · #{rank}",
  "salon.missing": "PORTRÄT FEHLT",
  "salon.footnote": "{n} PORTRÄTS NICHT LADBAR: {names}",
  "salon.material": "{n} PORTRÄTS",
  "salon.masse": "SALONHÄNGUNG",

  // 12 Tempo-Relief
  "relief.display": "{median} BPM",
  "relief.lead": "Dein Jahr lief im Median mit {median} BPM.",
  "relief.dayparts": "{parts}.",
  "relief.peak": "GIPFEL {bpm} BPM · {month}, {hour} UHR",
  "relief.extremes": "Langsamster: „{t}“ ({a} BPM) · Schnellster: „{t2}“ ({b} BPM)",
  "relief.coverage": "VERMESSEN: {coverage} % DEINER PLAYS",
  "relief.material": "{measured} VERMESSENE PLAYS ({coverage} %)",
  "relief.masse": "24 STUNDEN × 12 MONATE",

  // 13 Die Fünf
  "fuenf.stats": "{plays} Plays · {dur} · seit {date}",
  "fuenf.statsNoNumbers": "seit {date}",
  "fuenf.binge": "{n}× am {date}",
  "fuenf.guessTitle": "Was war deine Nummer 1?",
  "fuenf.guessSub": "Einer dieser drei ist es – tipp, bevor der Countdown läuft.",
  "fuenf.skip": "Überspringen",
  "fuenf.material": "{n} TITEL · {plays} PLAYS",
  "fuenf.masse": "{n} RILLENBILDER",

  // 14 Ohrwurm
  "ohrwurm.eyebrowCorrect": "DEIN SONG DES JAHRES · RICHTIG GETIPPT",
  "ohrwurm.eyebrowWrong": "DEIN SONG DES JAHRES · KNAPP DANEBEN: „{guessed}“ IST DEINE #{rank}",
  "ohrwurm.eyebrow": "DEIN SONG DES JAHRES",
  "ohrwurm.title": "„{title}“",
  "ohrwurm.lead": "von {artist} — {share} % aller Plays.",
  "ohrwurm.met": "KENNENGELERNT {date} {time}",
  "ohrwurm.peak": "HÖHEPUNKT WOCHE AB {date} · {plays}",
  "ohrwurm.peakPlain": "HÖHEPUNKT WOCHE AB {date}",
  "ohrwurm.pause": "PAUSE {days} TAGE",
  "ohrwurm.last": "ZULETZT {date}",
  "ohrwurm.factOpener": "Dein Starttitel an {n} Tagen.",
  "ohrwurm.factHour": "Am liebsten um {h} Uhr.",
  "ohrwurm.factOutplayed": "Öfter gehört als {k} deiner Künstler mit allen ihren Songs.",
  "ohrwurm.material": "{plays} PLAYS · {days} TAGE",
  "ohrwurm.masse": "{days_in_year} TAGE",

  // 15 Selbstporträt
  "selbst.eyebrow": "SELBSTPORTRÄT · ÖL AUF OHR, {year}",
  "selbst.between": "ZWISCHEN {archetype} UND {neighbour}",
  "selbst.notMeasured": "NICHT VERMESSEN",
  "selbst.axis.nacht": "NACHT",
  "selbst.axis.treue": "TREUE",
  "selbst.axis.entdeckung": "ENTDECKUNG",
  "selbst.axis.vielfalt": "VIELFALT",
  "selbst.axis.tempo": "TEMPO",
  "selbst.axis.wochenende": "WOCHENENDE",
  "selbst.formula.nacht": "Nacht = Hörzeit zwischen 22 und 5 Uhr ÷ gesamte Hörzeit",
  "selbst.formula.treue": "Treue = Wiederholungen ÷ Plays",
  "selbst.formula.entdeckung": "Entdeckung = neue Künstler ÷ alle Künstler",
  "selbst.formula.vielfalt": "Vielfalt = Entropie deiner Künstler-Hörzeit, normiert auf 100",
  "selbst.formula.tempo": "Tempo = (Median-BPM − 70) ÷ 80",
  "selbst.formula.wochenende": "Wochenende = Wochenend-Hörzeit ÷ gesamte Hörzeit × 1,75",
  "selbst.material": "6 ACHSEN · 40 KONTUREN",
  "selbst.masse": "ÖL AUF OHR",

  // 16 Finissage
  "finissage.eyebrow": "FINISSAGE",
  "finissage.title": "Hörjahr {year}",
  "finissage.last": "ZULETZT GEHÖRT · {date} {time} · „{title}“ — Fortsetzung folgt …",
  "finissage.lastPast": "SCHLUSSTON · {date} {time} · „{title}“",
  "finissage.restoration": "IN RESTAURIERUNG – {detail}",
  "finissage.noteStand": "STAND {cutoff}. ZEITZONE {tz}.",
  "finissage.noteSampling": "1 PUNKT ≈ {ppp} PLAYS.",
  "finissage.noteTempo": "TEMPO VERMESSEN: {bpm_coverage} %.",
  "finissage.noteDefaultBeat": "TAKT: STANDARD – ZU WENIG TEMPODATEN.",
  "finissage.noteFailures": "{parts} NICHT LADBAR.",
  "finissage.noteDuration": "ABSPIELZEIT = VOLLE LÄNGE GESTARTETER TITEL.",
  "finissage.material": "{exhibits} EXPONATE · {play_count} PLAYS",
  "finissage.masse": "KATALOG",
  "finissage.actionStudio": "Druckstudio öffnen",
  "finissage.actionShare": "Signatur teilen",
  "finissage.actionReplay": "Noch einmal ansehen",
  "finissage.actionRundgang": "Rundgang",

  // Hall interstitials
  "saal.saal_1": "SAAL I · ZEIT",
  "saal.saal_2": "SAAL II · MENSCHEN",
  "saal.saal_3": "SAAL III · HÖHEPUNKT",
  "saal.range": "EXPONATE {a}–{b}",
  "saal.single": "EXPONAT {a}",

  "regal.footMeta": "TRACKANZAHL UNBEKANNT: {titles}",
  "regal.footMetaCount": "TRACKANZAHL UNBEKANNT: {n} ALBEN",

  // Werkschild & frame
  "werk.number": "EXPONAT {nn}/16",
  "werk.material": "MATERIAL: {material}",
  "werk.materialPrivate": "MATERIAL: DEIN HÖRJAHR {year}",
  "werk.masse": "MASSE: {masse}",
  "werk.unikat": "UNIKAT {unikat} · LOGGERYTHM {year}",
  "frame.header": "HÖRJAHR {year}",
  "frame.headerPreview": "HÖRJAHR {year} · VORPREMIERE",
  "frame.brand": "LOGGERYTHM",
  "image.coverMissing": "COVER FEHLT",
  "image.portraitMissing": "PORTRÄT FEHLT",
  "image.abstract": "ABSTRAKT",
  "werk.footCovers": "COVER NICHT LADBAR: {titles}",
  "werk.footClamped": "FARBTON FÜR LESBARKEIT AUFGEHELLT: {names}",
  "werk.footSampled": "1 PUNKT ≈ {ppp} PLAYS",

  // Accessibility
  "alt.exhibit": "Exponat {nn}, {title}: {text}",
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
  "count.plays": "{n} Play",
  "count.playsCaps": "{n} PLAY",
  "count.daysCaps": "{n} TAG",
  "count.coversCaps": "{n} COVER",
  "count.portraitsCaps": "{n} PORTRÄT",
  "count.albumsCaps": "{n} ALBUM",
  "webteppich.display": "{days} Tag",
  "webteppich.lead": "Deine längste Serie: {days} Tag, {start}.",
  "webteppich.gap": "Nach {days} Tag Stille kam „{title}“ zurück ({date}).",
  "webteppich.current": "Aktuell: {days} Tag in Folge.",
  "webteppich.month": "Der dichteste Monat: {month} mit {n} aktiven Tag.",
  "bohrkern.calloutGap": "STILLE {start} · {days} TAG",
  "fries.discovery": "Die meisten Entdeckungen: {month} ({n} neuer Künstler).",
  "sternbild.breakout":
    "Am {date} zum ersten Mal „{first_track}“ von {artist}. {days} Tag später spielte {artist} in der Liga deiner Top 10.",
  "sternbild.guest": "Häufigster Gast: {name} ({plays} Play als Feature).",
  "sternbild.masse": "{constellations} STERNBILD",
  "regal.lead": "Ganz oben im Regal: „{album}“ von {artist} — {plays} Play.",
  "regal.complete": "Komplett gehört: {n} Album.",
  "regal.footMetaCount": "TRACKANZAHL UNBEKANNT: {n} ALBUM",
  "salon.distinct": "{n} Song",
  "salon.footnote": "{n} PORTRÄT NICHT LADBAR: {names}",
  "fuenf.stats": "{plays} Play · {dur} · seit {date}",
  "ohrwurm.pause": "PAUSE {days} TAG",
  "ohrwurm.factOpener": "Dein Starttitel an {n} Tag.",
  "ohrwurm.material": "{plays} PLAYS · {days} TAG",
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

/** Finissage catalog line labels (spec §5/16). */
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
