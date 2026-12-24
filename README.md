# Worlds

Web-App: Aus freiem Kartenmaterial (Geländehöhen, OpenStreetMap, Satellit/Wanderkarte)
wird eine begehbare 3D-Welt um eine gewählte Position mit einem Radius in Metern erzeugt.
Bewegung aus der Ich-Perspektive (Standard 1,5 m Augenhöhe) bis zur Grenze.

- Plan, Datenquellen, Annahmen: [`plan.md`](plan.md)
- Design-Skill der App: `.claude/skills/design-worlds/`

## Bedienung

Die Welt erscheint als Insel im All. Der Leitstern ist das eine Bedienelement (OneAppAhead-Design):

- Auf der Insel: Stern auf eine Stelle ziehen = dort landen. Wischen dreht, zwei Finger vergrößern.
- In der Welt: Stern hochziehen = gehen, weit ziehen = rennen, zur Seite = abbiegen, antippen = von allein laufen
  (im Querformat zieht man nach links). Wischen = umsehen, Pfeil oben links = abheben.
- Tastatur: WASD/Pfeile, Umschalt rennt, Esc hebt ab. Ein Mausklick in die Welt fängt die Maus.
- Knöpfe: Größe, anderer Ort, Minikarte, Vorhang (links Echt, rechts Fantasie), Sonne (Uhrzeit).
- Position und Radius stehen im Link (`#lat=…&lon=…&r=…`) und lassen sich teilen.

## Entwicklung

```bash
npm install
npm run dev     # lokaler Server
npm test        # Unit-Tests (vitest)
npm run build   # dist/
```

Auslieferung: GitHub Actions baut jeden Push und veröffentlicht auf GitHub Pages
(einmalig in den Repo-Einstellungen: Pages → Source „GitHub Actions“).

## Quellen / Lizenzen

Geländehöhen: Mapzen/AWS Terrain Tiles · Objekte: © OpenStreetMap-Mitwirkende (ODbL),
abgefragt über die Overpass API · Bodentextur je nach Wahl: Esri World Imagery
(Esri-Nutzungsbedingungen, keine offene Lizenz), OpenTopoMap (CC-BY-SA), OpenStreetMap ·
Ortssuche: Nominatim · Schrift: Archivo (SIL Open Font License) · Himmel und Zeichen: OneAppAhead.

3D-Gebäude in Wien: „Generalisiertes Dachmodell (LOD2.1) Wien“, Datenquelle: Stadt Wien – data.wien.gv.at,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.de), für die App vereinfacht (`tools/wien_lod2.py`).
