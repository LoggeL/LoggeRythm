# Wo LoggeRythm beim Laden wartet

## Umsetzung und Vergleich

Auf der Künstlerseite in Web und Android treffen Profil, Top-Titel, Diskografie und ähnliche Künstler als vier unabhängige Antworten ein. Ein Klick aus der Suche kann sofort den bekannten Namen und das Bild zeigen. Die ersten zehn Titel sind bedienbar, sobald die Topliste vorliegt. Die Abspielaktion übernimmt die gelieferte Liste mit bis zu 25 Titeln. Ein Fehler beim Laden eines Abschnitts erscheint direkt dort und lässt sich einzeln wiederholen.

| Messung mit echten Deezer-Antworten | Ausgangsstand | Nach dem Umbau |
| --- | ---: | ---: |
| Künstler Daft Punk, vier Katalogabschnitte | 29 Deezer-Aufrufe, 1,80 s insgesamt | 4 Aufrufe. Profil nach 0,07 s, Top-Titel nach 0,16 s, Diskografie nach 0,18 s und ähnliche Künstler nach 0,24 s |
| Android-Suche, Playlist mit 22 Titeln bis zur fertigen Warteschlange | 23 App-Aufrufe, 45 Deezer-Aufrufe, 5,30 s | 1 App-Aufruf, 1 Deezer-Aufruf, 0,24 s |
| Fünf Chart-Sammlungen | 46 Deezer-Aufrufe, 5,39 s | 5 Aufrufe, 0,35 s bis zur letzten Sammlung. Jede fertige Reihe kann einzeln erscheinen |

Die Zeiten in dieser Tabelle stammen aus lokalen Einzelläufen. Die Playlistmessung endet bei der Vorbereitung der Warteschlange. Die App übernimmt die gelieferte Reihenfolge einschließlich mehrfach vorkommender Titel direkt. Bei einer zweiten öffentlichen Playlist mit 485 Titeln lieferte Deezer beim ersten Aufruf nur 400. Nach einem weiteren Seitenabruf lagen alle 485 Titel nach 1,25 Sekunden vor. Bei solchen langen Listen wartet der Playliststart auf die restlichen Seiten für die vollständige Warteschlange.

Im Web-Produktionsbuild habe ich die Diskografie bis zum ersten bedienbaren Titel künstlich zurückgehalten und für ähnliche Künstler HTTP 503 ausgelöst. In fünf aufeinanderfolgenden Läufen mit frischem Brave-Kontext pro Einstieg war der erste Titel beim Direktaufruf nach 0,26 bis 0,34 Sekunden bedienbar (Median 0,32 s), nach einem Klick auf die Künstlerkarte nach 0,23 bis 0,30 Sekunden (Median 0,25 s). Der lokale API-Prozess lief zwischen den Wiederholungen weiter. Die Diskografie erschien nach Freigabe der Antwort. Nach „Erneut versuchen“ erschienen auch die ähnlichen Künstler, ohne dass die Topliste erneut abgerufen wurde. In einem separaten Direktaufruf dauerte es 9,50 Sekunden bis zur ersten bedienbaren Zeile. Die Ursache ist offen. Aus dieser Stichprobe lässt sich kein Produktionsperzentil ableiten.

### Weitere Ansichten

| Ansicht | Was beim Öffnen passiert |
| --- | --- |
| Startseite, Entdecken und Mixdetails | Charts, persönliche Empfehlungen und extern berechnete Mixe werden reihenweise sichtbar. Ein Direktaufruf eines Mixes lädt die ausgewählte Reihe. Tiefer auf der Startseite liegende Abschnitte starten in der Nähe des sichtbaren Bereichs. |
| Genre, Album und Deezer-Playlist | Genreprofil und Charts laden getrennt. Alben und externe Playlists verwenden die vom Anbieter mitgelieferten Titeldaten für die Wiedergabe. Lange Web-Listen zeigen zunächst 40 Zeilen. |
| Radio und Android Auto | Die Android-Radioübersicht lädt die Titelliste des angetippten Senders. Android Auto zeigt die Ordnerübersicht vor deren Titeln und kann einen geöffneten Online-Ordner auch bei geschlossener Handy-App befüllen. Die Songradio-Aktion startet beim gewählten Titel. |
| Release Radar und Neuheiten | Während einer Neuberechnung zeigen die Ansichten den bisherigen vollständigen Stand und den Fortschritt. Bei der ersten Berechnung zeigt der Fortschritt die bereits geprüften Quellen. Fehler lassen sich erneut versuchen. Die fertige Liste wird nach der Prüfung von Datum, Sortierung und Dubletten übernommen. |
| Party, Profil und Administration | Der Host kann den Party-Auto-DJ im Hintergrund nachfüllen lassen. Android lädt Wrapped beim Öffnen des Berichts. Die lokalen Admin-Kennzahlen erscheinen unabhängig vom externen Deezer-Logincheck. |
| Lyrics, Import und Downloads | Vorhandene Standardtexte bleiben bei der Wahl der KI-Fassung lesbar. Import und Offline-Downloads melden ihren Fortschritt. Ein ZIP steht nach dem Packen zum Download bereit. Der Player und die Bibliothek bleiben während dieser Vorgänge bedienbar. |

Die automatisierten Prüfungen decken unter anderem getrennte Künstlerabschnitte, Reihenfolge und Duplikate beim Playliststart, Kontowechsel, den letzten erfolgreichen Radarstand und konkurrierende Änderungen an der Party-Warteschlange ab. Auf dem Android-16-Emulator war eine klickbare Titelzeile der Künstlerseite sichtbar, während die Diskografie zwölf Sekunden zurückgehalten wurde und der Abruf ähnlicher Künstler mit HTTP 503 antwortete. Beim Antippen der 22er-Playlist in der Android-Suche meldete die native MediaSession „PLAYING“ und 22 Warteschlangeneinträge. Im lokalen API-Protokoll standen ein Playlistabruf und null einzelne Trackdetailabrufe. Als Audio diente eine lokal erzeugte stille Testdatei. Die Zeit bis zum ersten hörbaren Ton auf einem physischen Telefon wurde nicht gemessen.

## Analyse des Ausgangsstands

Stand vom 30. November 2026, geprüft auf `master` bei `a36e7a0`. Die Künstlerseite eignet sich als erster Umbau für Web und Android. Beim Playliststart aus der Android-Suche lässt sich eine ganze zweite Runde von Titelabfragen einsparen. Die Radioübersicht und der Aufbau der Android-Auto-Bibliothek laden sogar Sender, die der Nutzer noch gar nicht ausgewählt hat. [Geprüfter Quellstand](https://github.com/LoggeL/LoggeRythm/commit/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4)

## Gemessene Wartezeiten

Die Tabelle zeigt die Zeit im lokalen Backend mit echten Antworten der öffentlichen Deezer-API. Jede Zeile begann mit einem frischen Prozess. Der zweite Aufruf verwendete dessen gefüllte Caches. Die Aufrufzahlen zählen ausgehende Deezer-HTTP-Anfragen. Datenübertragung zum Endgerät, Bilddateien und Audio sind in diesen Zeiten ausgeklammert.

| Abruf | Erster Aufruf | Zweiter Aufruf | Wo die Zeit hingeht |
| --- | ---: | ---: | --- |
| Künstler Daft Punk | 1,80 s · 29 Anfragen | 0,44 s · 4 | Profil, Topliste, Diskografie, ähnliche Künstler, dann 25 Titelabfragen |
| Album *Discovery*, 14 Titel | 0,39 s · 15 | 0,09 s · 1 | Der erste Abruf liefert bereits Albumkopf und Titelliste. Danach folgen 14 Detailabfragen. |
| Genre Rock | 0,46 s · 12 | 0,26 s · 2 | Genre und Charts liefern auch die Album- und Künstlerkarten. Diese warten auf 10 Titelabfragen. |
| Fünf Chart-Sammlungen | 5,39 s · 46 | 0,34 s · 5 | 5 Chartlisten und 41 Titelabfragen. Der Client erhält alle fünf Sammlungen zusammen. |
| Neue Veröffentlichungen | 5,28 s · 47 | < 0,01 s · 0 | 12 redaktionelle Listen und 35 Albumdaten für 21 angezeigte Veröffentlichungen |
| Release Radar, Beispiel mit 10 Künstlern | 2,67 s · 40 | 0,53 s · 10 | 10 Diskografien, 10 Alben und 20 Titel. Beim zweiten Lauf blieben die 10 Albumabrufe. |
| Songradio für Deezer-Titel `3135556`, ohne Last.fm | 2,84 s · 34 | 2,56 s · 33 | Deezer lieferte wechselnde Kandidaten. Der zweite Aufruf musste erneut Titel auflösen. |
| Titelsuche „Daft Punk“ | 0,24 s · 1 | < 0,01 s · 0 | 39 Ergebnisse aus einer Suchanfrage, ohne anschließende Titelabfragen |

Der gemeinsame Deezer-Client lässt pro Prozess 15 Anfragen in einer Sekunde und 40 in fünf Sekunden zu. Schon die 41. Anfrage kann deshalb selbst bei einem schnellen Anbieter bis ins nächste Zeitfenster rutschen. Startseite, Radio und Katalog teilen sich dieses Budget. [Ratenbegrenzung][rates]

## Künstlerseite im Browser

Im kalten Backend-Lauf lagen Name, Bildadresse und Fan-Zahl nach **0,15 s** vor, die 25 Top-Titel nach **0,27 s**, die Diskografie nach **0,36 s** und die ähnlichen Künstler nach **0,54 s**. Erst bei **1,80 s** war auch die Detailauflösung für die Titel abgeschlossen. Beide Oberflächen zeigen anfangs zehn der 25 Titel. Der Server ermittelt für die gesamte Liste Mitwirkende und Aufnahmekennungen (ISRC). Bei erkannten Dubletten kann zusätzlich der Veröffentlichungstyp der beteiligten Alben nötig sein. [Künstlerantwort][artist] · [Titelauflösung][credits] · [Dubletten][dedup]

Zwei zusätzliche Aufrufe in einem lokalen Web-Produktionsbuild zeigen, was beim Nutzer ankommt. Gemessen wurde im ersten Browserframe, in dem der Künstlername beziehungsweise die Abspielen-Schaltfläche der ersten Titelzeile vorhanden war. Beide Läufe zeigten zehn Titelzeilen.

| Einstieg | Künstlername sichtbar | Erste Titelzeile bedienbar |
| --- | ---: | ---: |
| Direktaufruf, frischer Browser und kalte Backend-Caches | 2,23 s | 2,23 s |
| Klick auf die Suchergebnis-Karte, frischer Browser und warme Backend-Caches | 0,09 s | 0,81 s |

Das Web übernimmt Name und Bild bereits von der angeklickten Karte. Android nutzt bekannte Künstlerdaten oder den Namen aus der Navigation. Die Top-Titel und die weiteren Abschnitte hängen auf beiden Plattformen an der gemeinsamen Antwort. Die Biografie startet anschließend mit dem geladenen Namen. Die Abrufzahlen pro Song laden separat. Ein gebündelter App-Aufruf kann mit konfiguriertem Last.fm bei zehn sichtbaren Titeln bis zu zehn unterschiedliche, ungecachte Last.fm-Abfragen auslösen. [Web-Kopf][artistweb] · [Web-Titelliste][artistpage] · [Android-Künstlerseite][artistmobile] · [Last.fm-Abrufzahlen][lastfm]

**Vorgeschlagene Ladefolge**

1. Beim Öffnen sofort Name und Bild aus der Karte übernehmen, sofern vorhanden. Bei einem Direktaufruf liefert eine kleine Profilabfrage dieselben Felder und die Fan-Zahl. Die Topliste kann gleichzeitig anhand der Künstler-ID starten.
2. Die ersten zehn Titel mit ID, Titel, Hauptinterpret und vorhandenen Credits liefern. Abspielen der einzelnen Zeile wird damit möglich. Die Warteschlange für „Alle abspielen“ behält die vorgesehene vollständige Reihenfolge.
3. Diskografie und ähnliche Künstler unabhängig veröffentlichen. Die Biografie kann beginnen, sobald der Name feststeht. Abrufzahlen brauchen nur die sichtbaren Titel. Fehlende Credits gezielt beim Anzeigen der Details, beim Abspielen oder für einen Speichervorgang vervollständigen.
4. Jeder Abschnitt zeigt seinen eigenen Ladezustand, Fehler und Wiederholen-Aktion. Aktuell wandelt der Server Fehler bei Diskografie und ähnlichen Künstlern in leere Listen um. Beim Genre kann ein Chartfehler ebenso wie ein leeres Genre aussehen. Ein leeres Ergebnis sollte erst nach einer erfolgreichen Abfrage erscheinen. [Künstlerfehler][artist] · [Genre-Abfrage][genre]

Für die API bieten sich vier getrennt abrufbare Ressourcen unter `/api/artists/{id}/` an, etwa `profile`, `top?limit=10`, `albums` und `related`. Web, Android und die Play-Taste einer Künstlerkarte könnten dieselben Antworten wiederverwenden. Der bestehende Gesamtendpunkt kann während der Umstellung bereits veröffentlichte Apps weiter bedienen. Eine stabile Titelauswahl pro Aufruf verhindert, dass nachgeladene Credits oder eine bevorzugte Albumversion beim Antippen die Zeile wechseln lassen.

## Was auf Android zusätzlich bremst

**Playlists aus der Suche.** Für die öffentliche Deezer-Playlist `16025916703` mit 22 verschiedenen Titeln habe ich die Aufruffolge des Android-Clients gegen die echten Backend-Routen nachgestellt. Nach **1,27 s** war die Playlist mitsamt 22 Titelzeilen aufgelöst. Anschließend fordert die App für jede ID erneut den Track-Endpunkt an und wartet auf alle Antworten. Erst nach **5,30 s** lagen die Daten für den Aufruf des Players bereit. Das waren insgesamt **23 App-API-Aufrufe und 45 Deezer-Aufrufe**. Der Playlist-Endpunkt sollte einen verbindlichen, vom mobilen Decoder akzeptierten Track-Datensatz liefern. Dann kann die App die gelieferte Liste direkt abspielen und Reihenfolge, Duplikate und bekannte Credits erhalten. [Android-Startpfad][listmobile] · [Mobiler Decoder][decoder] · [Playlist-Antwort][listapi]

**Radioübersicht.** Android lädt beim Öffnen alle vier Mood-Sender, zusätzlich zu Genres, Hörverlauf und bis zu zwölf einzelnen Titeln für persönliche Stationen. Mit konfiguriertem Last.fm löst ein Mood bis zu 40 Vorschläge je versuchtem Tag über Deezer auf. Diese Titelsuchen teilen sich pro Backend-Prozess genau einen Platz. In einem kontrollierten Lauf mit 40 unterschiedlichen Treffern je Sender, fehlenden Credits und 100 ms je simulierter Deezer-Antwort entstanden **160 Suchen und 160 Detailabrufe**. Der erste Sender war nach **36,49 s**, der letzte nach **39,20 s** fertig. Das ist ein synthetischer Belastungsfall. Für die Übersicht reichen Stationsname und Gestaltung. Die Titelauswahl gehört zum ausgewählten Sender, die persönlichen Karten können die Daten aus dem Hörverlauf verwenden. [Radioübersicht][radioscreen] · [Mood-Endpunkt][mood] · [Gemeinsamer Suchplatz][singleslot]

**Android Auto und Bibliotheksaktionen.** Der Online-Aufbau des Musikmenüs beginnt beim Playerstart im Hintergrund. Er lädt Likes und Playlistübersicht, dann jede eigene oder geteilte Playlist in Vierergruppen, anschließend Statistik, Mixe und Radar, danach alle vier Mood-Sender. Erst am Ende veröffentlicht die App den neuen Menüstand. Bei 20 Playlists ergibt das **29 fachliche App-API-Aufrufe**, einschließlich der teuren Empfehlungsendpunkte. Das Telefon kann schon benutzbar sein, während diese Arbeit mit der Startseite um Kapazität konkurriert. Ein Like oder Follow kann denselben Aufbau erneut auslösen. Mehrere Mutationen warten darauf sogar nach der Serverbestätigung. Zuerst lokale Downloads und Playlistnamen veröffentlichen, dann einzelne Ordner beim Öffnen befüllen. Bei Änderungen nur den betroffenen Ordner aktualisieren und den Erfolg der Benutzeraktion direkt anzeigen. [Playerstart][autoboot] · [Playlistaufbau][autotree] · [Radio und Veröffentlichung][autoradio] · [Likes][autolike] · [Follows][autofollow] · [Playlistaktionen][autolist]

## Weitere betroffene Ansichten

| Ansicht | Was heute zusammenhängt | Sinnvolle Trennung |
| --- | --- | --- |
| Startseite, Mixdetail, „Weil du gehört hast“ | Android aktiviert im Top-Feed neun Abfragen. Weitere Komponenten laden persönliche Mixe und die Freundesaktivität. Die „Für dich“-Antwort kann allein für den Wochenmix drei Ausgangstitel mit je zwölf Empfehlungen und für den Chill-Mix weitere 30 Titel auflösen. Beim kalten Direktaufruf eines einzelnen Mixes lädt seine ganze Mixgruppe. | Die vorhandenen getrennten UI-Abschnitte nutzen. Persönliche Reihen aus lokalem Hörverlauf zuerst zeigen. Pro externem Mix eine abrufbare Auswahl mit demselben Stand für Karte und Detailansicht. Weiter unten stehende Abschnitte später starten. [Android-Feed][home] · [Web-Startseite][homeweb] · [Mixaufbau][mix] · [Empfehlungsreihen][because] · [Mixdetail][mixweb] |
| Release Radar | Bis zu 60 beobachtete Künstler, zwei gleichzeitig. Erst nach allen Antworten folgen globale Sortierung und Dublettenabgleich. Ein Künstlerfehler beendet den gesamten neuen Stand. Audio-Vorladen wird erst danach im Hintergrund eingeplant. | Letzten vollständig berechneten Stand mit Datum anzeigen, neue Berechnung mit Fortschritt und Fehlerstatus ausführen. Den neuen Stand nach Sortierung und Dublettenprüfung übernehmen. [Künstlerauswahl][radarsources] · [Radar-Aggregation][radar] |
| Entdecken, Charts, neue Alben | Die großen Abschnitte laden schon getrennt. Alle fünf Chartkarten warten gemeinsam auf ihre Trackdetails. Für neue Alben prüft das Backend nach zwölf Listen bis zu 43 Veröffentlichungsdaten. Das Gesamtergebnis liegt eine Stunde im Cache. Die Web-Playlistreihe wartet zusätzlich auf eigene und öffentliche Playlists. | Chartkarten aus den Listendaten zeigen, volle Titelliste beim Öffnen oder Abspielen laden. Die letzte nach Datum geprüfte Neuheitenliste beim Aktualisieren sichtbar lassen. In der Playlistreihe kann wie auf Android die erste erfolgreiche Quelle schon erscheinen. [Charts][charts] · [Neuheiten][releases] · [Web-Playlistreihe][discoverweb] · [Android-Vorbild][discovermobile] |
| Album, Genre und externe Playlist | Der Album- und Playlistabruf enthält Kopf und Titel bereits vor der Credit-Auflösung. Beim Genre enthalten die Charts auch Album- und Künstlerkarten. Karten mit direkter Play-Taste rufen teils denselben umfangreichen Detailendpunkt auf. | Eine gemeinsame Basisantwort pro Ressource wiederverwenden. Kopf und erste Titelseite freigeben, weitere Titel seitenweise laden. Genre-Karten und Abspielaktionen bekommen nur ihre benötigten Daten. [Album][album] · [Genre][genre] · [Play auf einer Künstlerkarte][webartist] |
| Songradio, ähnliche Titel und Party-Auto-DJ | Der ausdrückliche Radiostart wartet in Web und Android auf die Kandidatenliste. Die Suche kann einen lokal abzuspielenden Einzeltitel bereits vor den Empfehlungen starten. Bei fast leerer Party-Warteschlange kann der Auto-DJ denselben Radioabruf innerhalb der Aktion ausführen. | Bekannten Starttitel sofort spielen, Empfehlungen für die noch aktive Warteschlange nachreichen. In der Party frühzeitig nachfüllen und vor dem Anhängen die aktuelle Revision prüfen. [Web-Radiostart][radioweb] · [Android-Radiostart][radiomobile] · [Suche als Vorbild][tapweb] · [Party-Auto-DJ][party] |
| Web-Vollbildplayer und Party-Kiosk | Der Visualizer ruft für die Genrezuordnung eines Albums den kompletten Album-Endpunkt samt Titelauflösung ab. Eine laufende Wiedergabe kann dadurch zusätzliche Katalogarbeit auslösen. | Albumgenres aus vorhandenen Metadaten oder einer kleinen Albumkopf-Antwort lesen. [Visualizer][viz] · [Party-Kiosk][partyviz] |
| Suche, Schnellsuche und Bibliothek | Die interaktive Titelsuche benötigt kalt einen Deezer-Aufruf. In „Alle“ suchen die Clients separat nach Titeln, Alben, Künstlern und Playlists. Zusatzdaten wie Abrufzahlen haben eigene Abfragen. Eigene Playlists und Likes lesen gespeicherte Daten, können bei großen Sammlungen aber umfangreiche Antworten liefern. | Vorhandene Teilergebnisse und gemeinsame Such-Caches beibehalten. Große eigene Listen nach Bedarf seitenweise laden. [Titelsuche][search] · [Web-Suchabfragen][queuesearch] · [Android-Ergebnisse][searchmobile] · [Eigene Playlists][library] · [Likes][likes] |
| Profil, Hörstatistik und Administration | In Android Insights starten Statistik und der komplette Wrapped-Bericht gleichzeitig. Wrapped verarbeitet den Hörverlauf. Beim öffentlichen Profil kann die separate Aktion „Taste Blend“ zusätzliche Empfehlungen anfordern. In der Administration wartet die Statusantwort bei konfiguriertem Deezer auf den externen Login-Check. | Erste Kennzahlen und Profil separat zeigen. Den vollständigen Wrapped-Bericht beim Öffnen der Story laden, den Blend mit eigenem Aktionsstatus führen und den Deezer-Systemcheck unabhängig von lokalen Zählern anzeigen. [Insights][stats] · [Wrapped][wrapped] · [Blend][blend] · [Adminstatus][admin] |
| Freunde, Connect und Warteschlange | Die Freundesaktivität baut auf dem aktuellen Gerätezustand und einer gebündelten Benutzerabfrage auf. Connect hält den Zustand über WebSocket aktuell. Externe Empfehlungen kommen bei Aktionen wie dem Nachfüllen der Party ins Spiel. | Den aktuellen Wiedergabe- und Gerätezustand direkt anzeigen. Das Nachfüllen bekommt einen eigenen Status. [Freundesaktivität][social] · [Connect][connect] · [Auto-DJ][party] |
| Lyrics, Import, Offline-Downloads und ZIP-Export | Lyrics können nach der Textsuche das Laden von Audio und eine KI-Transkription anstoßen. Der Spotify-Import hat bereits einen Hintergrundjob mit Fortschritt. Offline-Downloads melden Fortschritt. Beim ZIP-Export wartet die HTTP-Antwort auf das fertige Archiv. | Player und Bibliothek während dieser Arbeit bedienbar halten. Das Importmuster eignet sich auch für lange Transkriptionen und Exporte. Der erste Audiostart hat im geprüften Stand bereits einen eigenen progressiven Streampfad. [Lyrics][lyrics] · [Import][imports] · [Downloads][offline] · [ZIP-Export][exportzip] · [Audiostream][stream] |

## Reihenfolge und Erfolgskriterien

1. **Künstlerseite und Android-Playliststart.** Der erste sichtbare Titel muss auch bei verzögerten Zusatzdaten bedienbar bleiben. Für die 22er-Playlist ist das überprüfbare Ziel ein einziger App-Aufruf zur Vorbereitung der Warteschlange. Die 22 zusätzlichen Track-Endpunkte entfallen.
2. **Android Auto und Radioübersicht.** Beim bloßen Öffnen der Radioübersicht sollten keine vier vollständigen Mood-Listen angefordert werden. Ein bestätigter Like soll auch bei langsamem Radar abgeschlossen sein. Kontowechsel, Playlist-Reihenfolge und Fehler beim nachträglichen Laden müssen erkennbar korrekt bleiben.
3. **Entdecken, Mixe und Radar.** Bei einem langsamen oder fehlgeschlagenen Teilabruf bleiben andere Abschnitte bedienbar. Vorberechnete Listen tragen einen Aktualisierungszeitpunkt. Gleichzeitige Aufrufe derselben Liste teilen sich die Arbeit. Ein Refresh ohne vollständiges Ergebnis überschreibt den letzten erfolgreichen Stand nicht.

Für die Erfolgsmessung pro Ansicht den Zeitpunkt von Navigation, sichtbarem Kopf, erster bedienbarer Titelzeile und vollständiger Liste erfassen. Beim Tippen auf Play zusätzlich die Zeit bis zum ersten Ton messen. In der API pro Abschnitt die Zahl der Deezer- und Last.fm-Aufrufe, Cachetreffer und Wartezeit auf die Ratenbegrenzung zuordnen. Kaltstarts, erneute Besuche und den gleichzeitigen Android-Auto-Aufbau getrennt auswerten, jeweils mit Median und 95. Perzentil.

## Messbedingungen

Die Zeitangaben sind Einzelstichproben. Die Webmessung lief im lokalen Produktionsbuild in einem frischen Brave-Browserkontext pro Einstieg mit einem isolierten Testkonto. Die Browseruhr startete mit der Navigation beziehungsweise dem Kartenklick. Die Android-Playlistmessung bildet den Clientablauf mit den echten Backend-Routen und leerem Clientcache nach. Sie endet vor dem Playeraufruf. Der Radarversuch verwendete zehn Künstler aus den öffentlichen Charts als feste Eingabe und ließ den nachgelagerten Audiopreload aus. Für den Songradio-Lauf war Last.fm deaktiviert. Nur der ausdrücklich gekennzeichnete Vier-Sender-Test verwendete simulierte Anbieterantworten und den echten Resolver mit seiner Ratenbegrenzung. Produktionsperzentile, Android-Gerätezeiten und die Zeit bis zum ersten Ton sind offen.

[rates]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_rate_limit.py#L65
[artist]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L1489
[credits]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L740
[dedup]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/track_identity.py#L233
[artistweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/artist/%5Bid%5D/ArtistHero.tsx#L35
[artistpage]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/artist/%5Bid%5D/page.tsx#L81
[artistmobile]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/ArtistScreen.tsx#L67
[lastfm]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/lastfm.py#L45
[genre]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L1321
[listmobile]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/SearchScreen.tsx#L370
[decoder]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/api/decoders.ts#L808
[listapi]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L1475
[radioscreen]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/components/radio/useRadioStations.ts#L48
[mood]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L425
[singleslot]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/recommend.py#L18
[autoboot]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/navigation/usePlayerBootstrap.ts#L43
[autotree]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/player/browseTree.ts#L252
[autoradio]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/player/browseTree.ts#L461
[autolike]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/data/trackLikes.ts#L144
[autofollow]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/data/artistFollows.ts#L148
[autolist]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/components/library/usePlaylistMutations.ts#L88
[home]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/useHomeFeed.ts#L46
[homeweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/page.tsx#L41
[mix]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L523
[because]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L434
[mixweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/mix/%5Bkey%5D/page.tsx#L27
[radarsources]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L153
[radar]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L288
[charts]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/home.py#L378
[releases]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L1271
[discoverweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/genre/discoverPlaylists.ts#L53
[discovermobile]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/discoverPlaylistsModel.ts#L77
[album]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L1440
[webartist]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/components/ArtistCard.tsx#L22
[radioweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/lib/radio.ts#L12
[radiomobile]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/player/controller.ts#L561
[tapweb]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/app/search/page.tsx#L122
[party]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/party.py#L627
[viz]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/hooks/useVisualizerScene.ts#L26
[partyviz]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/components/party/PartyScreenKiosk.tsx#L113
[search]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/deezer_client.py#L968
[queuesearch]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/lib/catalogQueries.ts#L19
[searchmobile]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/useSearchResults.ts#L74
[library]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/playlists.py#L923
[likes]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/likes.py#L43
[stats]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/screens/InsightsScreen.tsx#L437
[wrapped]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/services/wrapped.py#L528
[blend]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/playlists.py#L828
[admin]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/admin.py#L265
[lyrics]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/lyrics.py#L313
[imports]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/web/src/hooks/useImportJobs.ts#L17
[offline]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/mobile/src/offline/runtime.ts#L152
[exportzip]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/playlists.py#L1345
[social]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/social.py#L46
[connect]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/connect.py#L186
[stream]: https://github.com/LoggeL/LoggeRythm/blob/a36e7a0a08b0ceae2abb59751dcb3f00fdfc9fd4/api/app/routers/stream.py#L500
