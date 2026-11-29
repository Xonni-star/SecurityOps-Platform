# Reporting Intelligence & Management Center — Benutzerhandbuch

## 1. Zugang

Das Intelligence-Center ist keine separate Anwendung und keine neue Sidebar-Seite. Öffnen Sie das Reporting-Zentrum unter **Reporting → Reporting-Zentrum** und wählen Sie oben den Reiter **Intelligence & Management**.

Alternativ funktioniert der direkte Link:

```
/reports?ansicht=intelligence
```

Ohne diesen Parameter erscheint wie gewohnt das klassische Reporting-Zentrum. Alle Filterparameter bleiben beim Wechsel erhalten; ein unbekannter Wert für `ansicht` führt ebenfalls zum klassischen Zentrum.

## 2. Berechtigungen

Sie sehen den Intelligence-Reiter nur, wenn Sie zusätzlich zu `reports:read` die Berechtigung `reporting_intelligence:read` besitzen.

| Rolle | Lesen | Schreiben |
|---|---|---|
| Betrachter (`viewer`) | ja | nein |
| Einsatzleiter (`operator`) | ja | nein |
| Reporting-Verantwortlicher (`reporting_manager`) | ja | ja |
| Administrator (`admin`) | ja | ja |
| Systemadministrator (`superadmin`) | ja | ja |

Schreibrechte betreffen Schwellenwerte, Erkennung, Qualitätsprüfung, Statuswechsel und Berichtspläne. Das Anlegen einer Maßnahme benötigt zusätzlich `operations_measures:write`. Berechtigungen werden bei jeder Aktion erneut serverseitig geprüft; eine veraltete Anmeldung im Browser genügt nicht.

## 3. Gemeinsamer Filter

Alle Auswertungen nutzen denselben zentralen Filter des Reporting-Zentrums:

- Zeitraum (`Von`, `Bis`) oder Stichtag,
- Objekt, Kunde, Mitarbeiter,
- Status, Kategorie, Merkmal, Volltext,
- Sortierung und Seitengröße.

Der Filter wird unten in den Intelligence-Panels angezeigt und für Ampel, Trends, Vergleich, Maßnahmen und Berichtspläne übernommen. Wenn Sie im Center einen KPI oder ein Diagramm anklicken, gelangen Sie mit identischem Filter in die gefilterte Moduldetailansicht.

## 4. Management-Ampel

Die Ampel zeigt:

- eine Gesamtbewertung (Grün, Gelb, Rot oder Keine Daten),
- die Anzahl grün/gelb/rot bewerteter Kennzahlen,
- Zeitraum, Stichtag, Stand und Zeitzone,
- je Kennzahl den aktuellen Wert, den Vorperiodenwert, die Veränderung und die Begründung.

Die Stufen entstehen aus echten KPI-Werten, dem Vorperiodenvergleich, Ihren Schwellenwerten und offenen Anomalien. Es gibt keine fest verdrahteten Ampelwerte. Über **Im Reporting-Zentrum öffnen** wechseln Sie mit demselben Filter in die Detailtabelle des Moduls.

## 5. Schwellenwerte

Im Bereich **Schwellenwerte** legen Sie Regeln pro Kennzahl fest:

- **Absoluter Wert** mit `Größer oder gleich` oder `Kleiner oder gleich`,
- **Veränderung in %** gegenüber der Vorperiode,
- Stufe `Info`, `Warnung` oder `Kritisch`,
- aktiv oder inaktiv.

Pro Kennzahl, Modus und Operator existiert nur eine Regel. Wenn Sie dieselbe Kombination erneut speichern, wird die bestehende Regel aktualisiert. Inaktive Regeln bleiben sichtbar, werden aber nicht ausgewertet. Ohne Schreibrecht ist die Tabelle lesbar, das Formular ausgeblendet.

## 6. Auffälligkeiten

Über **Auffälligkeiten jetzt erkennen** bewerten Sie die Kennzahlen des gewählten Zeitraums mit den aktiven Regeln. Erkannte Abweichungen erscheinen mit Stufe, Wert, Vorperiode, Grenzwert, Zeitraum und Status.

- **Bestätigen** setzt den Status auf `Bestätigt`.
- **Beheben** setzt den Status auf `Behoben`.
- **Maßnahme** öffnet das Formular zur Erstellung einer verknüpften Maßnahme.

Eine erneute Erkennung im selben Zeitraum erzeugt keinen zweiten Datensatz. Wurde eine Anomalie behoben und tritt sie erneut auf, wird sie wieder geöffnet.

## 7. Trends und Prognosen

Wählen Sie unter **Auswertungssteuerung** ein Modul. Der Bereich **Trends und Prognosen** zeigt:

- die echten Tageswerte,
- Richtung, Datenpunkte, Steigung und Bestimmtheitsmaß,
- sieben Prognosepunkte mit Streuband ab sieben Kalendertagen.

Bei weniger als sieben Tagen wird ausdrücklich **keine** Prognose angezeigt. Prognosen sind statistische Erwartungen aus vergangenen Werten und keine zugesicherten Zukunftswerte.

## 8. Kunden- und Objektvergleich

Der Bereich **Kunden- und Objektvergleich** gruppiert die gefilterten Datensätze nach Objekt oder Kunde. Sie sehen Rang, Anzahl, Anteil, Mittelwert, Median und Abweichung vom Mittelwert.

Über **Gefilterte Daten** springen Sie in die Moduldetailansicht des Centers. Dabei werden Modul, Zeitraum und die gewählte Objekt- bzw. Kunden-ID übernommen. Vergleichswerte stammen ausschließlich aus Ihrem Mandanten und Ihrem Berechtigungsbereich.

## 9. Datenqualität

Mit **Qualitätsprüfung starten** werden echte Fachdaten geprüft, zum Beispiel fehlende Objektzuordnungen, widersprüchliche Stati oder unvollständige Pflichtfelder. Befunde erscheinen mit Prüfschlüssel, Entität, Stufe und Erkennungszeitpunkt.

Befunde können bestätigt, behoben oder mit einer Maßnahme versehen werden. Wiederholte Prüfungen aktualisieren denselben Befund statt neue Einträge zu erzeugen.

## 10. Maßnahmen

Im Bereich **Maßnahmen** sehen Sie alle aus Reporting-Quellen erstellten Maßnahmen inklusive Priorität, Status, Fälligkeit und Quelle.

Eine neue Maßnahme wird immer aus einer konkreten Anomalie oder einem Qualitätsbefund heraus erstellt. Titel, Modul, Priorität, Fälligkeit und optionales Objekt können Sie anpassen. Die Verbindung zur Quelle bleibt erhalten und wird im Auditprotokoll festgehalten.

## 11. Berichtsplaner

Im Bereich **Berichtsplaner** können Sie Pläne anlegen, bearbeiten, pausieren, löschen und manuell starten.

Ein Plan benötigt:

- Name,
- mindestens ein Modul,
- Häufigkeit (täglich, wöchentlich, monatlich),
- Uhrzeit und Zeitzone,
- bei wöchentlich einen Wochentag, bei monatlich einen Kalendertag,
- optional ein Objekt und Empfänger aus dem eigenen Mandanten.

Der aktuelle Filter wird mit dem Plan gespeichert. Pläne laufen serverseitig; ein offenes Browserfenster ist nicht erforderlich. Über **Läufe anzeigen** sehen Sie Status, Zeitraum, Versuche, Fehlermeldung und Dokument. Über **Jetzt ausführen** starten Sie einen geprüften Einzellauf mit einem einmaligen Schlüssel.

## 12. Dokumentenbereich und DMS

Erzeugte Berichte liegen als geprüfte PDFs im Dokumentenmanagement. **Dokument öffnen** führt Sie direkt zur freigegebenen Fassung unter `/dms?bereich=berichte&document=<id>`. Alternativ öffnen Sie den Bereich **Berichte** im DMS.

Der Link ersetzt keine Berechtigungsprüfung: DMS-Status, Freigabe, Objektzugriff und Kundendokumentrechte werden beim Öffnen erneut geprüft.

## 13. Hintergrundjobs

Der Bereich **Hintergrundjobs** zeigt Jobtyp, Jobkey, Status, Versuche, Start, Ende und Fehlertexte. Typische Jobs sind Anomalie-Erkennung, Datenqualitätsprüfung und Planversand. Läufe werden mit Lease abgesichert, damit dieselbe Arbeit nicht doppelt ausgeführt wird. Bei Fehlern werden Zeitpunkt des nächsten Versuchs und die Fehlerursache protokolliert.

## 14. Hinweise zur Fehlerbehebung

| Meldung | Bedeutung | Ablage |
|---|---|---|
| `Unzureichende Berechtigungen für dieses Modul` | Fachrecht fehlt | Rechteverwaltung/Rolle prüfen |
| `Objekt liegt außerhalb des Berechtigungsbereichs` | Objekt nicht im eigenen Scope | Objektauswahl ändern |
| `Objekt gehört nicht zum Mandanten` | Fremde Objekt-ID | Keine fremden IDs verwenden |
| `Ungültiger Schwellenwert` | Wert nicht positiv/endlich oder Format falsch | Eingabe korrigieren |
| `Für eine Prognose werden mindestens sieben auswertbare Kalendertage benötigt` | Zu wenig echte Daten | Zeitraum vergrößern |
| `Berichtlauf ist nicht ausführbar` | Lauf bereits beendet oder Retry-Zeitpunkt noch nicht erreicht | Historie prüfen |

Wenn eine Aktion trotz gültiger Eingaben abgelehnt wird, prüfen Sie die aktuelle Rolle und melden Sie sich neu an. Der Browser-Cache kann ältere Rechte enthalten; die API entscheidet jedoch immer anhand der aktuellen Datenbankrechte.

## 15. Was nicht verändert wurde

- Die 13 Reporting-Module und 27 KPIs bleiben unverändert.
- CSV-, PDF- und XLSX-Exporte des Centers bleiben unverändert.
- Legacy-Verträge mit 90 Tagen und `open,escalated` bleiben getrennt.
- Es gibt keine Beispieldaten, keine künstlichen Anomalien und keine erfundenen Historien.
