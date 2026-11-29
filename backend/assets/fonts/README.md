# Eingebettete PDF-Schriften

Die Berichts-PDFs verwenden **DejaVu Sans 2.37** (Regular und Bold) aus diesem
Verzeichnis. Die Dateien werden über `@pdf-lib/fontkit` in jedes Dokument
eingebettet und subgesetzt; das erzeugt einen `ToUnicode`-CMap, sodass Umlaute,
Eurozeichen und typografische Zeichen verlustfrei kopier- und durchsuchbar sind.

| Datei | SHA-256 |
| --- | --- |
| `DejaVuSans.ttf` | `7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954` |
| `DejaVuSans-Bold.ttf` | `e6476c1b80502924294eed40894c5b18e06c181444ca953e5334262df9c27724` |
| `LICENSE-DejaVu.txt` | `7a083b136e64d064794c3419751e5c7dd10d2f64c108fe5ba161eae5e5958a93` |

**Quelle:** npm-Paket `dejavu-fonts-ttf@2.37.0` (geprüfter Tarball).

**Lizenz:** Bitstream Vera Fonts Copyright/Derivative License, ergänzt durch
die DejaVu-Fonts-Bedingungen. Die Lizenz erlaubt ausdrücklich die Einbettung
in Dokumente und die Weiterverteilung der Font-Dateien zusammen mit der
Lizenzdatei. `LICENSE-DejaVu.txt` liegt unverändert neben den Schriften und
muss bei jeder Weitergabe der Assets mitgeführt werden.

Die Dateien werden über `backend/Dockerfile` nach `/app/assets` kopiert und
zur Laufzeit relativ zum kompilierten Modul geladen. Es werden keine
systemweiten Fonts und keine externen Font-Dienste benötigt.
