# Worlds – Plan

Web-App, die aus freiem Kartenmaterial eine begehbare 3D-Welt erzeugt.
Eingabe: Position (Suche, Koordinaten oder eigener Standort) und Radius in
Metern. Bewegung aus der Ich-Perspektive (Standard-Augenhöhe 1,5 m über dem
Boden) frei bis zur Grenze des Radius.

## Ausgangslage / Abweichung vom Standard-Ablauf

`/i` sieht im Skill `kommandos` eine Android-App bis zur APK vor. Der Nutzer
hat ausdrücklich eine **Web-App** verlangt – die Vorgabe des Nutzers geht vor.
Übertragen: CI baut und testet bei jedem Push, Auslieferung über GitHub Pages
statt APK. Die Designentscheidungen (D-xx) werden sinngemäß aufs Web
übertragen (siehe unten).

## Datenquellen (alle im Browser abgerufen, kein eigener Server)

| Was | Quelle | Lizenz / Hinweis |
|---|---|---|
| Gelände (Höhe) | AWS Terrain Tiles, Format Terrarium (Mapzen) | frei, Attribution; in DE meist EU-DEM ≈ 25 m Auflösung (gemessen: Kachel-Header `eudem`) |
| Häuser, Wege, Wald, Wasser (schnell) | OpenStreetMap über OpenFreeMap-Vektorkacheln (OpenMapTiles-Schema) | ODbL; gemessen in CI 2026-11-10: 0,4 s für 4 Kacheln z14 |
| zusätzlich Einzelbäume, Hecken, Zäune, Dachformen, Farben | OpenStreetMap über Overpass API, nur wenn binnen 30 s eine Antwort kommt | ODbL; öffentliche Server oft überlastet (Gerät: 504 nach ~10 min; CI: 406/429) |
| Bodentextur | wählbar: Esri World Imagery (Satellit), OpenTopoMap (topografisch/Wander), OpenStreetMap, eigene XYZ-URL | Esri: kostenlos abrufbar, aber **keine offene Lizenz** – Nutzungsbedingungen von Esri gelten. OpenTopoMap CC-BY-SA, OSM ODbL |
| Ortssuche | Nominatim (OSM) | Nutzungsrichtlinie: max. 1 Anfrage/s |

## Annahmen (nicht vom Nutzer entschieden)

- A1 Radius 50–2000 m, Standard 300 m (darüber werden Overpass-Abfrage und
  Kachelmengen zu groß für den Browser).
- A2 Welt ist eine Kreisscheibe mit dem Radius; Bewegung wird am Rand gestoppt.
- A3 Häuser: Grundriss aus OSM, Höhe aus `height` bzw. `building:levels` × 3 m,
  sonst nach Gebäudetyp geschätzt. Dachform nur, wenn in OSM angegeben:
  `gabled`/`hipped` bei viereckigem Grundriss (First entlang der längeren
  Seite), `pyramidal`; sonst Flachdach. Dachfarben ohne OSM-Angabe zufällig
  aus einer kleinen Palette.
- A9 Ohne `leaf_type` gilt Wald als Mischwald (je Baum 50 % Nadel/Laub);
  Baumhöhen geschätzt. Keine Bäume auf Wegen und in Gebäuden.
- A10 Seen: Gelände unter Wasserflächen wird auf den Wasserspiegel abgesenkt.
  Brücken/Tunnel: Tunnel werden weggelassen, Brücken siehe A15.
- A11 Dächer ohne Angabe (fast immer bei OpenFreeMap): kleine Wohngebäude (≤ 400 m², ≤ 16 m,
  Grundriss ≥ 80 % seines kleinsten Rechtecks) bekommen ein Satteldach (80 %) oder Walmdach (20 %),
  Neigung ~40°; ohne Höhenangabe 2 Geschosse (unter 70 m² eines) plus Dach. Dachfarbe aus dem
  Luftbild an der Gebäudemitte (grünliche Werte = Baumkrone -> Palette).
- A12 Fassaden: Fensterraster 3 m × 1 Geschoss auf allen Wohn-/Nutzgebäuden; Garagen, Schuppen,
  Scheunen u. Ä. ohne Fenster. Sonnenschatten im Umkreis von 60 m um die Kamera.
- A13 Uhrzeit gilt in der Zeitzone des Geräts (bei Orten in anderen Zeitzonen weicht sie ab), Datum = heute.
  Türen: Mitte eines Fensterfelds der Wand, die der nächsten Straße/dem nächsten Weg zugewandt ist.
  Mülltonnen bei ~60 % der Wohnhäuser (1–3, Farben grau/braun/blau/gelb), Autos parken mit ~45 %
  Wahrscheinlichkeit je Seite alle ≥ 5,5 m an Wohn-/Nebenstraßen, Parkplätze halb belegt,
  Laternen alle ~30 m wechselseitig an Wohn- und Hauptstraßen – alles erfunden (Fantasie).
- A14 Vorgärten: Grundstücksgrenze 1,6 m hinter dem Fahrbahnrand (Gehweg), Einfriedung über Hausbreite + 3 m
  je Seite; Hecke 35 %, Lattenzaun 35 %, Mäuerchen 15 %, keine 15 %; Einfahrt bei 45 %, davon 55 % mit Auto.
  Gras nur, wo die Bodentextur grün ist – unter Baumkronen im Luftbild also auch dort.
- A15 Brücken: Fahrbahnhöhe steht nicht in den Daten. Geschätzt als Verbindung der Ufer (höchstes Gelände auf den ersten
  12 m hinter jedem Ende), davor Rampen; Platte 0,8 m, Pfeiler alle 24 m, Geländer. Hochstraßen über flachem Land
  bleiben deshalb zu niedrig.
- A16 Dichte Viertel (über 28 % der Fläche im Umkreis von rund 150 m bebaut): Häuser von 9 bis 32 m Höhe bekommen helle Putzfassaden
  mit Gesimsen (Gründerzeit-Art) und rundum geneigte Dächer, auch mit Innenhof. Typisch für Mitteleuropa, nicht das echte
  Aussehen des einzelnen Hauses.
- A17 Stadtmodell Wien geht vor OSM, wo es ein Haus kennt. Das Modell ist älter: Häuser ohne Gegenstück in OSM entfallen,
  neue kommen aus OSM. Höhe und Dachform gelten als bekannt („Echt“), Fassade, Fenster und Farben bleiben gestaltet.
  Schmale Teile, die mehr als 8 m über die übliche Traufe ragen, gelten als Türme ohne Fenster.
- A4 Bäume: in Wald-/Gehölzflächen zufällig, aber reproduzierbar verteilt
  (fester Zufallsstartwert aus der Position); Laub-/Nadelbaum aus `leaf_type`.
- A5 Kollision mit Gebäuden und Baumstämmen (seit 2026-11-10 auf Wunsch); Büsche, Hecken, Zäune bleiben durchlässig.
- A6 Steuerung (seit 2026-12-24, siehe A-03/A-04): Leitstern ziehen, Wischen zum Umsehen; Desktop zusätzlich
  WASD/Pfeiltasten + Maus (Pointer-Lock), Umschalt = rennen. Vorher: Joystick links.
- A7 Sprache Deutsch/Englisch nach Browsersprache (D-06). Die Bedienoberfläche ist immer dunkel
  (OneAppAhead O-06); die Auswahl Hell/Dunkel ist entfallen. Die Szene folgt der Uhrzeit, auch nachts.
- A8 Auslieferung über GitHub Pages (Quelle „GitHub Actions“ muss einmalig in
  den Repo-Einstellungen aktiviert werden).

## Phasen

### Phase 1 – MVP
- [x] Projekt (Vite + TypeScript + three.js), CI mit Tests, Build, Pages-Deploy
- [x] Eingabe: Ortssuche, Koordinaten, eigener Standort, Radius, Kartenquelle, Augenhöhe; Link teilbar über URL-Hash
- [x] Gelände aus Terrarium-Kacheln, kreisförmig zugeschnitten
- [x] Bodentextur aus gewählter Kartenquelle
- [x] OSM: Gebäude (Wände + Dach), Straßen/Wege nach Typ, Gewässer, Bäume (Wald, Einzelbäume, Baumreihen), Gebüsch, Hecken/Zäune/Mauern
- [x] Ich-Perspektive mit Bodenhaftung, Grenze, Gebäudekollision; Desktop- und Touchsteuerung
- [x] Quellenangaben (Attribution) sichtbar
- [x] OpenFreeMap als schnelle Quelle, Overpass mit 30-s-Budget (CI-Live-Test prüft OpenFreeMap)
- [x] Minikarte (Draufsicht) einblendbar, Hinweise oben statt unten
- [x] Realismus 1: geschätzte Dächer, Dachfarbe aus Luftbild, Fensterfassaden, Feinstruktur Boden/Straßen, Sonnenschatten
- implementiert, nur mit Testdaten im Headless-Browser geprüft – **nicht** mit echten Overpass-/Bildkacheln (in der Entwicklungs-Sandbox gesperrt) und nicht auf echtem Gerät

### Leitbild (A-01, 2026-11-10)
Grundstruktur so nah wie möglich an der Wirklichkeit aus allen öffentlichen, rechtlich
unbedenklichen Quellen; darüber erfundene Details für Immersion; Umschalter Echt ↔ Fantasie.
Herkunft je Element: Daten / Schätzung / Fantasie.
- [x] Sonnenstand aus Datum (heute), Uhrzeit (Standard 14:00, Gerätezeitzone) und Ort; Himmel mit Sonne, Schatten danach
- [x] Türen zur nächsten Straße (Schätzung), Mülltonnen, geparkte Autos, Laternen (Fantasie, mit Kollision nur in Ansicht Fantasie)
- [x] Schatten repariert (Schattenkamera-Projektion fehlte; Himmelslicht zu stark)
- [x] Fassadentypen modern/klassisch mit Klappläden/Klinker, Sockel, Dachüberstand, Dachziegel
- [x] Autos mit Profil, Glashaus, Felgen, Lichtern; Türen mit Füllungen, Rahmen, Stufe; Tonnen mit Rippen
- [x] Vorgärten (Fantasie): Gartenweg Tür→Straße, Hecke/Lattenzaun/Mäuerchen an der Straße, Einfahrt teils mit Auto
- [x] Gras (Fantasie) im Umkreis von 28 m auf grünen Flächen (Luftbild/Bodenfarbe)
- [ ] Geräusche (auf später verschoben, Nutzerwunsch 2026-11-10)
- [x] Umschalter „Echt“ (nur Daten, Schätzungen orange) ↔ „Fantasie“ (mit Fenstern, Bodenstruktur)

### Umbau aufs OneAppAhead-Design (2026-12-24)
- [x] Insel im All, Landen per Leitstern, Flug, Gehen; Vorhang, Sonnenbogen, Größe auf Bögen, Nacht mit Licht
- [x] Gezeichnet wird nur bei Änderungen (Akku); Schatten nur bei Ortswechsel neu
- Geprüft im Headless-Browser mit echten Höhen und Luftbildern, aber nachgebildeten OSM-Objekten
  (Overpass überlastet, OpenFreeMap dort gesperrt); **nicht** auf einem echten Handy
- Stand davor: Commit `eddb98c`
- [x] Große Welten (Meldung des Nutzers 2026-12-24: Wien 2000 m friert beim Bauen ein): Gebäudesuche über Rasterindex
  statt über alle Umrisse, Aufbau in Häppchen mit Fortschritt und Abbruch, Zeichnen feldweise; ab 400 m Radius
  Autos, Türen, Zäune und Sockel nur im Umkreis von 260 m, ferne Bäume vereinfacht. Gemessen mit nachgebildeter Stadt
  (20 000 Gebäude, 2000 m): vorher nach 55 s nicht fertig, jetzt 2,8 s; bei 6-fach gedrosselter CPU 18 s

- [x] Meldung des Nutzers 2026-12-24 (Wien): Autos ineinander, Laternen auf der Straße, Straßen durchs Wasser, Straßen in
  Streifen. Ursachen: keine Prüfung gegen andere Autos/Straßen, `bridge` ungenutzt, Straßen nur an Stützpunkten aufs Gelände
  gelegt. Jetzt an den Geländedreiecken zerschnitten; Geländegitter bis 513 statt 257 Punkte. Straßennamen auch aus
  OpenFreeMap. Aufbau der 20 000-Gebäude-Stadt jetzt 4,1 s (6-fach gedrosselt 20 s), Insel 1,9 statt 1,0 Mio. Dreiecke.
  Mit echten OpenFreeMap-Daten von Wien geprüft (33 000 Gebäude, 5 s); dabei Abbruch bei kurzen Straßen an Brücken gefunden

### Phase 2 – Mehr Nähe zur Wirklichkeit (offen)
- [x] Dächer für beliebige Grundrisse schätzen (A16)
- [x] Echte Dachformen und Höhen für Wien (rund 2 km um den Stephansplatz) aus dem Generalisierten Dachmodell LOD2.1 der
  Stadt Wien, CC BY 4.0 (A17). Der Server der Stadt erlaubt keinen Abruf aus fremden Webseiten, deshalb mit
  `tools/wien_lod2.py` aufbereitet unter `public/lod2/wien` (69 Blätter, 4 MB). Insel 2,5 Mio. Dreiecke
- [ ] Weitere Städte mit offenem LOD2 (Lizenz und Format je Stadt zu prüfen)
- [ ] Genaueres Gelände (z. B. offene DGM1-Daten der Bundesländer, wo per CORS abrufbar – zu prüfen)
- [x] Brücken mit Deck, begehbar (A15); offen: Tunnel, Kreuzungen in mehreren Ebenen (`layer`)
- [ ] Felder/Wiesen mit Gras-Bewuchs, Laternen, Bänke, Zäune mit Pfosten
- [ ] Karten-Auswahl per Klick auf 2D-Karte

### Phase 3 – Komfort (offen)
- [ ] Zwischenspeichern erzeugter Welten (IndexedDB)
- [x] Überblick (Insel), Minikarte
- [x] Tageszeit / Sonnenstand
