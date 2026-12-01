import express from 'express'; import cors from 'cors'; import helmet from 'helmet'; import rateLimit from 'express-rate-limit'; import {pinoHttp} from 'pino-http'; import {env,allowedOrigins} from './config/env.js'; import {logger,notFound,errorHandler} from './middleware/errors.js'; import {authRouter} from './routes/auth.js'; import {crudRouter} from './routes/crud.js'; import {phase2Router} from './routes/phase2.js'; import {phase3Router} from './routes/phase3.js'; import {phase4Router} from './routes/phase4.js'; import {phase5Router} from './routes/phase5.js'; import {reportingIntelligenceRouter} from './routes/reporting-intelligence.js'; import {phase6Router} from './routes/phase6.js';
import {nfcManagementRouter} from './routes/nfc-management.js'; import {phase8Router} from './routes/phase8.js'; import {watchbookRouter} from './routes/watchbook.js'; import {watchbookOperationsRouter} from './routes/watchbook-operations.js'; import {watchbookIntelligenceRouter} from './routes/watchbook-intelligence.js'; import {schedulingRouter} from './routes/scheduling.js'; import {requireAuth,requireCsrf,requireAllowedOrigin,isAllowedOrigin} from './middleware/auth.js'; import {openapi} from './openapi.js'; import {query} from './db/pool.js';
import {dmsReadiness,dmsRouter} from './routes/dms.js';
import {dmsStage2Router} from './routes/dms-stage2.js';
import {keysRouter} from './routes/keys.js';
import {handoversRouter} from './routes/handovers.js';
import {backupsRouter} from './routes/backups.js';
import {alarmForwardingRouter} from './routes/alarm-forwarding.js';
import {customerReportsRouter} from './routes/customer-reports.js'; import {customerReportCenterRouter} from './routes/customer-report-center.js'; import {customerReportCenterP5Router} from './routes/customer-reporting-center.js';
import {customerPortalRouter} from './routes/customer-portal.js';
import {contractsRouter} from './routes/contracts.js';
import {workforceRouter} from './routes/workforce.js';
import {billingRouter} from './routes/billing.js';
import {qualityRouter} from './routes/quality.js';
import {knowledgeRouter} from './routes/knowledge.js';
import {communicationRouter} from './routes/communication.js';
import {emergencyRouter} from './routes/emergency.js';
import {fleetRouter} from './routes/fleet.js';
import {qualificationsRouter} from './routes/qualifications.js';
import {objectManagementRouter} from './routes/object-management.js';
import {deviceManagementRouter} from './routes/device-management.js';
import {maintenanceRouter} from './routes/maintenance.js';
import {staffingRouter} from './routes/staffing.js';
import {objectChronicleRouter} from './routes/object-chronicle.js';
import {employeesRouter} from './routes/employees.js';
import {customersRouter} from './routes/customers.js';
import {operativeLeitstelleRouter} from './routes/operative-leitstelle.js';
import {incidentManagementRouter} from './routes/incident-management.js';
// Base64 vergrößert den JSON-Body um ca. 33 %. Das Limit darf deshalb niemals
// kleiner sein als die serverseitig erlaubte Dateigröße.
const jsonLimit=Math.ceil(env.DMS_MAX_BYTES*4/3)+8192;
export const app=express(); app.use(helmet());app.use(cors({origin:(origin,callback)=>callback(null,isAllowedOrigin(origin,allowedOrigins)),credentials:true}));app.use(express.json({limit:`${jsonLimit}b`}));app.use(requireAllowedOrigin(allowedOrigins));app.use(rateLimit({windowMs:60000,limit:env.API_RATE_LIMIT_MAX,standardHeaders:true,legacyHeaders:false}));app.use(pinoHttp({logger}));app.get('/health',(_req,res)=>res.json({status:'ok'}));app.get('/ready',async(_req,res)=>{try{await query('SELECT 1');res.json({status:'ready'});}catch(error){logger.error({error},'Readiness check failed');res.status(503).json({status:'not_ready'});}});app.get('/ready/dms',async(_req,res)=>{try{await dmsReadiness();res.json({status:'ready'});}catch(error){logger.error({event:'dms.readiness.failed',message:error instanceof Error?error.message:String(error)},'DMS readiness endpoint failed');res.status(503).json({status:'not_ready'});}});app.get('/api/openapi.json',(_req,res)=>res.json(openapi));app.use('/api/v1/auth',authRouter);app.use('/api/v1',phase2Router);app.use('/api/v1',phase3Router);// Phase 5 muss vor Phase 4 liegen: das Reporting-Zentrum besitzt die
// zentrale, gefilterte /reports/alarms-Route. Die ältere Phase-4-Route darf
// diese nicht mehr shadowen. Alle übrigen Pfade sind disjunkt.
// Intelligence-Router vor dem generischen Reporting-Vertrag registrieren,
// damit /reports/intelligence/* nicht von /reports/:kind verschluckt wird.
app.use('/api/v1',reportingIntelligenceRouter);app.use('/api/v1',phase5Router);app.use('/api/v1',phase4Router);app.use('/api/v1',nfcManagementRouter);app.use('/api/v1',phase6Router);app.use('/api/v1',phase8Router);// Intelligence-Router vor dem Wachbuch registrieren: seine Pfade liegen unter
// /watchbook/* und dürfen nicht von älteren Wachbuch-Routen verschattet werden.
app.use('/api/v1',watchbookIntelligenceRouter);app.use('/api/v1',watchbookRouter);app.use('/api/v1',watchbookOperationsRouter);app.use('/api/v1',schedulingRouter);// DMS-Ausbaustufe 2 vor der Basisroute registrieren, damit die neuen
// Arbeitsbereich-Pfade nicht von generischen Dokumentenrouten verschattet werden.
app.use('/api/v1',dmsStage2Router);app.use('/api/v1',dmsRouter);app.use('/api/v1',keysRouter);app.use('/api/v1',handoversRouter);app.use('/api/v1',backupsRouter);app.use('/api/v1',alarmForwardingRouter);app.use('/api/v1',customerReportCenterP5Router);app.use('/api/v1',customerPortalRouter);app.use('/api/v1',contractsRouter);app.use('/api/v1',workforceRouter);app.use('/api/v1',billingRouter);app.use('/api/v1',qualityRouter);app.use('/api/v1',knowledgeRouter);app.use('/api/v1',communicationRouter);app.use('/api/v1',emergencyRouter);app.use('/api/v1',fleetRouter);app.use('/api/v1',customerReportCenterRouter);app.use('/api/v1',customerReportsRouter);app.use('/api/v1',qualificationsRouter);app.use('/api/v1',maintenanceRouter);app.use('/api/v1',staffingRouter);app.use('/api/v1',objectChronicleRouter);app.use('/api/v1',objectManagementRouter);app.use('/api/v1',customersRouter);app.use('/api/v1',operativeLeitstelleRouter);app.use('/api/v1',incidentManagementRouter);app.use('/api/v1/devices',requireAuth,requireCsrf,deviceManagementRouter);for(const resource of ['customers','sites','devices'] as const)app.use(`/api/v1/${resource}`,requireAuth,requireCsrf,crudRouter(resource));app.use('/api/v1',employeesRouter);app.use(notFound);app.use(errorHandler);