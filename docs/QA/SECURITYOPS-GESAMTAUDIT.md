# SecurityOps Gesamtaudit – Phase A Bestandsaufnahme

## Repository
- Branch: audit/securityops-master-audit
- Commit: 1c8f34c

## Backend
- Route-Dateien:       42
- Service-Dateien:       52
- Migrationen:       94

## Frontend
- Seiten:       47
- Komponenten:       18

## Tests
- Backend-Tests:      102
- Frontend-Tests:       25
- E2E-Specs:       16


## Route-Mounts (app.ts)
- app.use(helmet())
- app.use(cors({origin:(origin,callback)=>callback(null,isAllowedOrigin(origin,allowedOrigins)),credentials:true}))
- app.use(express.json({limit:`${jsonLimit}b`}))
- app.use(requireAllowedOrigin(allowedOrigins))
- app.use(rateLimit({windowMs:60000,limit:env.API_RATE_LIMIT_MAX,standardHeaders:true,legacyHeaders:false}))
- app.use(pinoHttp({logger}))
- app.use('/api/v1/auth',authRouter)
- app.use('/api/v1',phase2Router)
- app.use('/api/v1',phase3Router)
- // Phase 5 muss vor Phase 4 liegen: das Reporting-Zentrum besitzt die
// zentrale, gefilterte /reports/alarms-Route. Die ältere Phase-4-Route darf
// diese nicht mehr shadowen. Alle übrigen Pfade sind disjunkt.
// Intelligence-Router vor dem generischen Reporting-Vertrag registrieren,
// damit /reports/intelligence/* nicht von /reports/:kind verschluckt wird.
app.use('/api/v1',reportingIntelligenceRouter)
- app.use('/api/v1',phase5Router)
- app.use('/api/v1',phase4Router)
- app.use('/api/v1',nfcManagementRouter)
- app.use('/api/v1',phase6Router)
- app.use('/api/v1',phase8Router)
- // Intelligence-Router vor dem Wachbuch registrieren: seine Pfade liegen unter
// /watchbook/* und dürfen nicht von älteren Wachbuch-Routen verschattet werden.
app.use('/api/v1',watchbookIntelligenceRouter)
- app.use('/api/v1',watchbookRouter)
- app.use('/api/v1',watchbookOperationsRouter)
- app.use('/api/v1',schedulingRouter)
- // DMS-Ausbaustufe 2 vor der Basisroute registrieren, damit die neuen
// Arbeitsbereich-Pfade nicht von generischen Dokumentenrouten verschattet werden.
app.use('/api/v1',dmsStage2Router)
- app.use('/api/v1',dmsRouter)
- app.use('/api/v1',keysRouter)
- app.use('/api/v1',handoversRouter)
- app.use('/api/v1',backupsRouter)
- app.use('/api/v1',alarmForwardingRouter)
- app.use('/api/v1',customerReportCenterP5Router)
- app.use('/api/v1',customerPortalRouter)
- app.use('/api/v1',contractsRouter)
- app.use('/api/v1',workforceRouter)
- app.use('/api/v1',billingRouter)
- app.use('/api/v1',qualityRouter)
- app.use('/api/v1',knowledgeRouter)
- app.use('/api/v1',communicationRouter)
- app.use('/api/v1',emergencyRouter)
- app.use('/api/v1',fleetRouter)
- app.use('/api/v1',customerReportCenterRouter)
- app.use('/api/v1',customerReportsRouter)
- app.use('/api/v1',qualificationsRouter)
- app.use('/api/v1',maintenanceRouter)
- app.use('/api/v1',staffingRouter)
- app.use('/api/v1',objectChronicleRouter)
- app.use('/api/v1',objectManagementRouter)
- app.use('/api/v1',customersRouter)
- app.use('/api/v1',operativeLeitstelleRouter)
- app.use('/api/v1',incidentManagementRouter)
- app.use('/api/v1/devices',requireAuth,requireCsrf,deviceManagementRouter)
- for(const resource of ['customers','sites','devices'] as const)app.use(`/api/v1/${resource}`,requireAuth,requireCsrf,crudRouter(resource))
- app.use('/api/v1',employeesRouter)
- app.use(notFound)
- app.use(errorHandler)


## Erste P0/P1-Befunde

### P0-001: Generische CRUD-Endpunkte mit physischem DELETE und nicht-atomarem Audit
- Datei: backend/src/routes/crud.ts
- Betroffene Ressourcen: employees, customers, sites, devices, alarms
- Problem: DELETE führt physische Löschung aus; Audit wird nach der Mutation ausgeführt und ist nicht Teil derselben Transaktion.
- Auswirkung: Inkonsistente Audit-Historie bei Fehlern, mögliche Datenverluste und Umgehung fachlicher Lebenszyklusregeln.
- Maßnahme: Mutation und Audit atomar ausführen; physisches DELETE durch archivierende/deaktivierte Statusübergänge ersetzen, sofern keine echte Löschung fachlich zulässig ist.

### P0-002: Watchbook-HMAC in persistenten Umgebungen erst zur Laufzeit geprüft
- Datei: backend/src/config/env.ts
- Problem: WATCHBOOK_HASH_SECRET wird in persistenten Umgebungen erst bei parseWatchbookHashSecret geprüft; fehlendes Secret bricht den Start ab, aber die Prüfung ist nicht als zentraler Produktions-Gate dokumentiert.
- Status: Teilweise vorhanden, produktionsseitig zu verifizieren.

## P0-001 – Umsetzungsstatus

Status: Teilweise behoben.

Umsetzung:
- `backend/src/routes/crud.ts` verwendet jetzt `withTransaction` für POST, PATCH und DELETE.
- `recordAudit` wird mit dem Transaktions-Client ausgeführt, sodass Datenänderung und Audit-Ereignis atomar commit/rollback werden.
- Nicht gefundenen Datensätze in PATCH/DELETE lösen jetzt einen Rollback aus.

Verbleibendes Risiko:
- Physische Löschung bleibt für `employees`, `customers`, `sites`, `devices` und `alarms` weiterhin möglich.
- Fachliche Lebenszyklusregeln (Archivierung/Soft-Delete) müssen als Folgearbeit ergänzt werden.

Verifikation:
- `npm test -w backend -- --runInBand device-management` → 16/16 Tests grün.

## P0 – Wachbuch-HMAC: Umsetzungsstatus

Status: Teilweise behoben.

Umsetzung:
- `WATCHBOOK_HASH_SECRET` ist in persistenten Umgebungen verpflichtend; fehlende oder ungültige Secrets verhindern den Start.
- `docker-compose.production.yml` übergibt `WATCHBOOK_HASH_SECRET` verbindlich.
- Unterstützung für `WATCHBOOK_HASH_SECRET_PREVIOUS` für Schlüsselrotation ergänzt.
- Integritätsprüfung akzeptiert HMACs, die mit dem aktiven oder einem konfigurierten Vorgängerschlüssel erstellt wurden.
- `hmacAvailable`/`authenticated` basieren jetzt auf der Anzahl konfigurierter Schlüssel.

Verbleibend:
- Explizite persistente Key-ID pro Eintrag/Revision ist noch nicht implementiert.
- Produktions-Rotation muss in einem isolierten Restore-/Rotationstest nachgewiesen werden.

Verifikation:
- `npm test -w backend -- --runInBand watchbook-integrity` → 8/8 Tests grün.
- `npm run typecheck -w backend` und `npm run lint` grün.

## Master 2.0 – Umgesetzte Konsolidierung

- P0/P1: Generische CRUD-Mutationen und Audit-Ereignisse atomar; physische Löschungen durch Lebenszyklus-Archivierung ersetzt.
- Wachbuch-HMAC: produktionspflichtiges Secret, Previous-Secret-Rotation und Integritätsstatus verbessert.
- Frontend: zentrale Berechtigungsprüfung berücksichtigt jetzt Permission Grants und Scopes.
- Verifikation: Backend-Typecheck/Lint grün, Frontend-Typecheck/Lint/Tests grün, Build grün.
