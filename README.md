# SiteStrata

Browser-Erweiterung für Chrome und Edge. Sie erkennt, womit eine Website gebaut ist, und zeigt zu jedem Fund die Belege und die Sicherheit in Prozent. Die Anzahl der Funde steht am Icon in der Symbolleiste.

Alles läuft lokal im Browser. Es gibt keinen Server, und es werden keine Daten verschickt. Ergebnisse liegen nur im Arbeitsspeicher und verschwinden beim Schliessen des Browsers. Von Cookies wird nur der Name gelesen.

## Installieren

1. `chrome://extensions` öffnen (in Edge `edge://extensions`)
2. Entwicklermodus einschalten
3. «Entpackte Erweiterung laden» wählen und den Ordner `extension` angeben

Tabs, die schon offen waren, einmal neu laden. Erst dann sind auch die HTTP-Header bekannt.

## Wie die Sicherheit entsteht

Jede Signatur hat ein Gewicht: So sicher wäre die Technologie, wenn nur dieser Hinweis vorläge. Die Gewichte sind Einschätzungen, keine gemessenen Trefferquoten.

- Pro Signalart (Header, geladene Datei, JavaScript-Variable usw.) zählt nur der stärkste Hinweis.
- Verschiedene Arten verstärken sich: 60 % und 50 % ergeben zusammen 80 %.
- Aus einem Fund können weitere folgen, etwa React aus Next.js.
- Signaturen, die noch an keiner echten Seite oder Dokumentation bestätigt sind, erreichen höchstens 80 %.
- Unter 40 % wird nichts angezeigt, und mehr als 99 % gibt es nie.

| Stufe | Sicherheit |
|---|---|
| Sicher | ab 90 % |
| Wahrscheinlich | 65 bis 89 % |
| Möglich | 40 bis 64 % |

## Technologie ergänzen

Einen Eintrag in der passenden Datei unter `extension/rules/` hinzufügen. Das Format steht im Kopf von `extension/rules.js`. Danach:

```
npm install
npm run icons   # nur bei neuem Icon
npm test
```

## Aufbau

| Datei | Aufgabe |
|---|---|
| `extension/rules.js` | Format, Gewichte und Kategorien |
| `extension/rules/*.js` | Signaturen, nach Themen aufgeteilt |
| `extension/collect.js` | liest Signale aus der Seite |
| `extension/engine.js` | macht aus Signalen Belege und Prozentwerte |
| `extension/background.js` | HTTP-Header, Scan-Zeitpunkte, Zähler am Icon |
| `extension/popup.*` | Oberfläche |

Die Marken-Icons stammen aus [simple-icons](https://github.com/simple-icons/simple-icons) (CC0). Die Markenrechte liegen bei den jeweiligen Inhabern.
