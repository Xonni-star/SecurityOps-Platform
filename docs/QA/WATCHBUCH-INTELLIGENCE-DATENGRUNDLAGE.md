# Wachbuch Intelligence & Management Center – Datenbasis und Kennzahlen

Diese Dokumentation beschreibt die ausschließlich aus bestehenden SecurityOps-Daten berechneten Kennzahlen des P4-Bereichs `WACHBUCH → INTELLIGENCE & REPORTING`. Es gibt keine Demo-Werte, keine zweite Statistikdatenbank und keine vom Client übermittelten Risikowerte.

## 1. Datenquellen

| Bereich | Primärtabelle(n) | Ergänzende Tabellen | Bemerkung |
|---|---|---|---|
| Wachbucheinträge | `watchbook_entries`, letzte Revision aus `watchbook_revisions` | `watchbook_categories`, `watchbook_priorities`, `sites` | Status und Kategorie/Prität kommen aus der jeweils letzten Revision, nicht aus dem Eintrag selbst. |
| Maßnahmen | `operations_measures` | `operations_measure_history`, `watchbook_entries`, `sites`, `users` | Nur Maßnahmen mit `source_type='watchbook'` und verknüpftem `source_id`. |
| Vorfälle | `incidents` | `incident_types`, `alarm_priorities`, `sites` | Vorfallstatus, Fälligkeit und Eskalationsstufe stammen aus dem vorhandenen Vorfallmodell. |
| Schichtübergaben | `watchbook_handover_links`, `handover_records` | `watchbook_handover_sections`, `sites` | Offene Abschnitte sind nicht gleichbedeutend mit nicht erfolgter Übergabe. |
| Integrität | `watchbook_entries`, `watchbook_revisions` | `audit_events` | Es gibt keine eigene Integritätstabelle. Prüfergebnisse werden über denselben `checkWatchbookIntegrity`-Dienst wie `/watchbook/integrity` erzeugt. |
| Schichtbezug | `schedule_shifts` | `sites` | Nur als Bezugsgröße für Objektvergleiche; keine personenbezogene Auswertung. |
| Berichte | `watchbook_report_templates`, `watchbook_report_runs` | – | Neue Tabellen nur für fehlende Vorlagen und Snapshots; keine Kennzahlen werden gespeichert. |

Alle Zeitstempel werden für Tages-, Wochen-, Monats- und Stundenbucket in `Europe/Berlin` umgerechnet. Der Auswertungszeitraum ist auf maximal 366 Tage begrenzt.

## 2. Scope und Datenschutz

- Der Scope wird ausschließlich über `resolveWatchbookScope` aus der authentifizierten Session und den kanonischen RBAC-Helpern abgeleitet.
- `resolveIntelligenceScope` verwendet den **engsten** Scope aller verfügbaren Einzelquellen. Ein Standortbenutzer kann daher keine mandantenweite Kennzahl aus einer anderen Domäne ableiten.
- Nicht gewährte Quellen werden vollständig ausgelassen, nicht als `0` ausgegeben. `sources` markiert jede Quelle als verfügbar/nicht verfügbar.
- `site_id = NULL` wird für `site`-Scopes nie aggregatesiert; `own` bleibt auf `created_by` begrenzt.
- Berichte werden bei Abruf und Export erneut gegen `created_by` beziehungsweise den Snapshot-Standort geprüft.
- Die Mitarbeiterübersicht ist eine Arbeitsplanung ohne Leistungsbewertung; sie zeigt nur zugewiesene Maßnahmen, offene/überfällige/abgeschlossene Vorgänge und Durchschnittszeiten. Teams, Schichtpläne und Qualifikationen werden nicht als Qualitätsmerkmal verknüpft.

## 3. Kennzahlen und Berechnungsregeln

| Kennzahl | Berechnung |
|---|---|
| `entries` | Anzahl sichtbarer Einträge mit Revision im Zeitraum. |
| `critical_entries` | Einträge, deren letzte Revision die Priorität `critical` hat. |
| `corrected_entries` | Einträge mit `revision_no > 1`. |
| `incidents` | Anzahl sichtbarer Vorfälle im Zeitraum. |
| `critical_incidents` | Vorfälle mit Prioritätscode `critical`. |
| `open_measures` | Maßnahmen mit Status `open`, `in_progress` oder `on_hold`. |
| `overdue_measures` | Maßnahmen mit `due_at < now()` und Status nicht `done`/`cancelled`. |
| `completed_measures` | Maßnahmen mit Status `done`. |
| `escalated_items` | Summe eskalierter Maßnahmen und Vorfälle mit `escalation_level > 0`. |
| `open_handovers` | Schichtübergaben mit Status `open`. |
| `pending_handover_confirmations` | Übergabeabschnitte im Zustand `draft` oder `answered`. |
| `avg_hours` | Durchschnitt aus `completed_at - created_at`, nur bei vorhandenem Abschluss. |
| `median_hours` | Median derselben Bearbeitungsdauer. |
| `avg_delay_hours` | Durchschnitt aus `completed_at - due_at`, nur bei vorhandenem Fälligkeitsdatum; negative Werte werden auf `0` begrenzt. |
| `avg_start_hours` | Durchschnitt aus dem ersten Übergang zu `in_progress` in `operations_measure_history` bis `created_at`. |
| `incidents_per_100_shifts` | `Vorfälle / Schichten × 100`, nur wenn Schichten als Bezugsgröße vorhanden sind; sonst `null` und `relative_basis='absolute'`. |

Vergleiche verwenden immer den **vorherigen gleich langen Zeitraum**. `delta = aktuell - vorher`, `percent = delta / vorher × 100` (eine Dezimalstelle). Fehlt ein Vorzeitraum oder ist eine Quelle nicht freigegeben, ist `available=false`; die UI darf dann keinen Trend anzeigen.

## 4. Sicherheitslage

Die Sicherheitslage ist eine regelbasierte Einordnung, keine automatische Risikobewertung:

| Status | Regel (geprüft in dieser Reihenfolge) |
|---|---|
| `Datenlage unvollständig` | Mindestens eine Quelle fehlt oder der letzte Datenstand ist älter als 24 Stunden. |
| `Akuter Handlungsbedarf` | ≥ 3 kritische Vorfälle **oder** ≥ 5 eskalierte Vorgänge **oder** ≥ 1 Integritätsverletzung. |
| `Kritische Lage` | ≥ 1 kritischer Vorfall **oder** ≥ 5 überfällige Vorgänge **oder** ≥ 3 offene Übergaben. |
| `Erhöhte Aufmerksamkeit` | ≥ 5 offene Maßnahmen **oder** ≥ 1 überfälliger Vorgang. |
| `Normal` | Keine der obigen Schwellen überschritten. |

`Datenlage unvollständig` wird niemals als erfolgreicher Integritätsnachweis oder als beruhigender Status dargestellt. Nicht überprüfbare Einträge erscheinen unter `unverifiable`/`missing_hash`/`hmac_unavailable` und nicht als `valid`.

## 5. Auffälligkeiten

Auffälligkeiten sind regelbasierte **Hinweise mit Prüfauftrag**, keine Ursachen-, Schuld- oder Verantwortlichkeitsaussage. Jeder Hinweis enthält Zeitraum, sichtbare Grundlage, angewandte Regel, Schweregrad und den verlinkten Bereich. Beispiele: Anstieg der Vorfallzahl um mindestens 50 % bei mindestens 3 Vorfällen im Vorzeitraum, mindestens zwei Vorfälle gleicher Kategorie im selben Objekt, mindestens drei überfällige Vorgänge, wiederholt nicht bestätigte Übergaben.

## 6. Berichte und Exporte

- Vorlagen liegen zentral in `watchbook_report_templates` und enthalten nur `report_type`, `sections`, `filters` und `options` – keine Kennzahlen.
- Ein Berichtlauf speichert in `watchbook_report_runs` einen unveränderlichen, bereits berechtigungsgefilterten Snapshot sowie die validierten Filter.
- Es gibt zehn Berichtstypen: Tages-, Wochen-, Monats-, Objekt-, Vorfall-, Maßnahmen-, Schichtübergabe-, Eskalations-, Integritäts- und Managementbericht.
- PDFs werden über den vorhandenen `pdfReportLines`-Generator erzeugt (Unicode-Schrift, Kopf-/Fußzeilen, Seitenzahlen, Umbruch).
- CSV wird mit UTF-8-BOM, `;`, `CRLF` und über `csvCell()` gehärteten Zellen erzeugt. Formelpräfixe (`=`, `+`, `-`, `@`), Steuerzeichen und unsichtbare Zeichen werden neutralisiert.
- Dateinamen werden auf `a-z0-9._-` reduziert; ein manipulierter Filter kann keinen Pfad oder Header-Wert einschleusen.

## 7. Bekannte Grenzen

- Vorfälle ohne zugeordnetes `incident_type` erscheinen als `Nicht zugeordnet`; dies ist ein Datenqualitätshinweis, kein Fehler der Auswertung.
- Vorfälle ohne Objekt werden nur für `tenant`/`system` gezählt; `site` schließt sie aus.
- Schichtbezugsgrößen sind nur vorhanden, wenn Dienstplan-Schichten im Zeitraum liegen. Ohne diese Grundlage werden Absolute ausgewiesen.
- Integritätsprüfungen mit eingeschränktem Scope sind als `scope: 'restricted'` gekennzeichnet und dürfen nicht als vollständige Kettenprüfung interpretiert werden.
