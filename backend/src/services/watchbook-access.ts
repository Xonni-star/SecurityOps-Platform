import type {NextFunction, Request, Response} from 'express';
import type {PoolClient} from 'pg';
import {query} from '../db/pool.js';
import {recordAudit} from '../services/audit.js';
import type {AuthUser} from '../types/models.js';
import {
  canAccessResource,
  canUsePermission,
  effectivePermissionScope,
  normalizePermissionGrants,
  type AuthorizationContext,
  type PermissionGrant,
  type PermissionScope,
} from '../types/authorization.js';

/**
 * Zentrale Autorisierung für Wachbuchzugriffe. Die Entscheidung wird immer aus
 * der authentifizierten Session und den tatsächlichen Datenbankzuordnungen
 * getroffen, niemals aus ungeprüften Request-Parametern.
 */
export type WatchbookAction =
  | 'read'
  | 'history'
  | 'integrity'
  | 'create'
  | 'correct'
  | 'close'
  | 'attach:read'
  | 'attach:write'
  | 'link:read'
  | 'link:write'
  | 'measure'
  | 'task:read'
  | 'task:write'
  | 'incident:read'
  | 'incident:write'
  | 'handover:read'
  | 'handover:write'
  | 'escalation:write'
  | 'category:write'
  | 'priority:write';

const ACTION_PERMISSIONS: Record<WatchbookAction, string> = {
  read: 'watchbook:read',
  history: 'watchbook:read',
  integrity: 'watchbook:integrity:read',
  create: 'watchbook:write',
  correct: 'watchbook:correct',
  close: 'watchbook:write',
  'attach:read': 'watchbook:attach:read',
  'attach:write': 'watchbook:attach:write',
  'link:read': 'watchbook:link:read',
  'link:write': 'watchbook:write',
  measure: 'watchbook:write',
  'task:read': 'watchbook:read',
  'task:write': 'watchbook:write',
  'incident:read': 'incidents:read',
  'incident:write': 'incidents:write',
  'handover:read': 'watchbook:link:read',
  'handover:write': 'watchbook:write',
  'escalation:write': 'operations_measures:write',
  'category:write': 'watchbook_categories:write',
  'priority:write': 'watchbook_priorities:write',
};

export const WATCHBOOK_SCOPES: PermissionScope[] = ['tenant', 'site', 'own', 'system'];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type QueryClient = Pick<PoolClient, 'query'>;

export interface WatchbookEntryRow {
  id: string;
  tenant_id: string;
  site_id: string | null;
  created_at: string;
  created_by: string;
  last_authored_by: string | null;
}

export interface WatchbookAuthorizationContext {
  user: AuthUser;
  grants: PermissionGrant[];
  scope: PermissionScope;
  permission: string;
  authorizationContext: AuthorizationContext;
}

function httpError(status: number, message: string, code?: string) {
  return Object.assign(new Error(message), { status, code, reason_code: code });
}

function uuidOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : undefined;
}

/**
 * Ablehnungen werden außerhalb der fachlichen Transaktion protokolliert, damit
 * sie nicht durch einen Rollback verloren gehen. Es werden nur IDs, Scope und
 * ReasonCodes protokolliert – keine Payloads, Secrets oder personenbezogenen
 * Freitexte.
 */
export async function auditWatchbookDenial(
  req: Express.Request,
  eventType: string,
  details: {
    action: WatchbookAction;
    reason: string;
    entryId?: unknown;
    siteId?: unknown;
    mutationId?: unknown;
    scope?: PermissionScope | null;
  },
): Promise<void> {
  const user = req.user;
  if (!user) return;
  await recordAudit(
    user.tenantId,
    user.id,
    eventType,
    'watchbook_entry',
    uuidOrUndefined(details.entryId),
    {
      result: 'denied',
      action: details.action,
      reason: details.reason,
      permission: ACTION_PERMISSIONS[details.action],
      scope: details.scope ?? null,
      site_id: uuidOrUndefined(details.siteId) ?? null,
      entry_id: uuidOrUndefined(details.entryId) ?? null,
      mutation_id: uuidOrUndefined(details.mutationId) ?? null,
      timestamp: new Date().toISOString(),
    },
  );
}

/**
 * Watchbook-Middleware mit Auditierung abgelehnter Zugriffe. Die eigentliche
 * Entscheidung bleibt bei den kanonischen Berechtigungshelfern; diese Funktion
 * ergänzt nur die revisionssichere Protokollierung.
 */
export function requireWatchbookPermission(
  action: WatchbookAction,
  options: { allowedScopes?: PermissionScope[] } = {},
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = req.user;
    if (!user) return res.status(401).json({error: 'Anmeldung erforderlich'});
    const grants = normalizePermissionGrants(user.permissionGrants, user.permissions);
    const context: AuthorizationContext = {
      userId: user.id,
      tenantId: user.tenantId,
      role: user.role,
      isSystemAdmin: user.isSystemAdmin === true,
      siteIds: user.siteIds ?? [],
      grants,
    };
    const allowedScopes = options.allowedScopes ?? WATCHBOOK_SCOPES;
    if (canUsePermission(context, ACTION_PERMISSIONS[action], allowedScopes)) return next();
    const scope = effectivePermissionScope(grants, ACTION_PERMISSIONS[action], context);
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action,
      reason: 'permission_denied',
      scope,
    }).catch(() => undefined);
    return res.status(403).json({error: 'Unzureichende Berechtigungen'});
  };
}

/** Berechnet den effektiven Scope ohne ihn als Berechtigungsnachweis auszugeben. */
export function resolveWatchbookScope(
  req: Express.Request,
  action: WatchbookAction = 'read',
): WatchbookAuthorizationContext {
  const user = req.user;
  if (!user) throw httpError(401, 'Anmeldung erforderlich', 'WATCHBOOK_UNAUTHENTICATED');
  const permission = ACTION_PERMISSIONS[action];
  const grants = normalizePermissionGrants(user.permissionGrants, user.permissions);
  const scope = effectivePermissionScope(grants, permission, {
    role: user.role,
    isSystemAdmin: user.isSystemAdmin === true,
  });
  if (!scope) throw httpError(403, 'Unzureichende Berechtigungen', 'WATCHBOOK_FORBIDDEN');
  const authorizationContext: AuthorizationContext = {
    userId: user.id,
    tenantId: user.tenantId,
    role: user.role,
    isSystemAdmin: user.isSystemAdmin === true,
    siteIds: user.siteIds ?? [],
    grants,
  };
  return { user, grants, scope, permission, authorizationContext };
}

function entryTarget(context: WatchbookAuthorizationContext, entry: Pick<WatchbookEntryRow, 'site_id' | 'created_by' | 'last_authored_by'>) {
  return {
    tenantId: context.user.tenantId,
    siteId: entry.site_id ?? null,
    // Kanonische Ownership-Regel: ausschließlich der Ersteller; identisch mit
    // buildEntryFilter und measureScopeWhere. Die letzte Autorin ist kein Owner.
    ownerId: entry.created_by ?? null,
  };
}

/**
 * Einheitliche Entscheidung für alle eintragsbezogenen Aktionen.
 *
 * Regel für site_id = NULL: Scope `tenant` und `system` dürfen solche Einträge
 * sehen und bearbeiten. Reine Standortberechtigungen (`site`) erhalten nie
 * Zugriff auf Einträge ohne Objekt. `own` darf nur den eigenen Eintrag sehen,
 * auch wenn dieser keinem Objekt zugeordnet ist.
 */

async function employeeIdForUser(req: Express.Request, client?: QueryClient): Promise<string | null> {
  const user = req.user;
  if (!user || user.role === 'admin' || user.role === 'superadmin') return null;
  const isUuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.id) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.tenantId);
  if(!isUuid)return null;
  const run = client ? (sql:string,values:unknown[])=>client.query(sql,values) : (sql:string,values:unknown[])=>query(sql,values);
  const row = (await run('SELECT id FROM employees WHERE tenant_id=$1 AND user_id=$2', [user.tenantId, user.id])).rows[0] as {id:string} | undefined;
  return row?.id ?? null;
}

async function isWatchbookEntryVisibleToEmployee(req: Express.Request, entry: Pick<WatchbookEntryRow,'site_id'|'created_at'>, client?: QueryClient): Promise<boolean> {
  const employeeId = await employeeIdForUser(req, client);
  if (!employeeId) return true;
  if (!entry.site_id) return false;
  const run = client ? (sql:string,values:unknown[])=>client.query(sql,values) : (sql:string,values:unknown[])=>query(sql,values);
  const result = await run(`SELECT 1 FROM employee_object_assignments oa
      WHERE oa.tenant_id=$1 AND oa.employee_id=$2 AND oa.site_id=$3
        AND oa.starts_on <= ($4::timestamptz AT TIME ZONE 'Europe/Berlin')::date
        AND (oa.ends_on IS NULL OR oa.ends_on >= ($4::timestamptz AT TIME ZONE 'Europe/Berlin')::date)
    UNION ALL
    SELECT 1 FROM schedule_assignments sa
      JOIN schedule_shifts sh ON sh.tenant_id=sa.tenant_id AND sh.id=sa.shift_id
      JOIN schedule_periods sp ON sp.tenant_id=sh.tenant_id AND sp.id=sh.period_id
      WHERE sa.tenant_id=$1 AND sa.employee_id=$2 AND sh.site_id=$3
        AND sa.status='assigned' AND sp.status IN ('published','closed')
        AND sh.starts_at <= $4::timestamptz AND sh.ends_at > $4::timestamptz
    LIMIT 1`, [req.user!.tenantId, employeeId, entry.site_id, entry.created_at]);
  return (result.rowCount ?? 0) > 0;
}

export async function authorizeWatchbookEntryAccess(
  req: Express.Request,
  entryId: string,
  action: WatchbookAction = 'read',
  client?: QueryClient,
  options: { lock?: boolean } = {},
): Promise<WatchbookAuthorizationContext & { entry: WatchbookEntryRow }> {
  const context = resolveWatchbookScope(req, action);
  const run = client
    ? (sql: string, values: unknown[]) => client.query(sql, values)
    : (sql: string, values: unknown[]) => query(sql, values);
  const lockSql = options.lock ? ' FOR UPDATE OF e' : '';
  const result = await run(
    `SELECT e.id,e.tenant_id,e.site_id,e.created_at,e.created_by,r.authored_by last_authored_by
       FROM watchbook_entries e
       LEFT JOIN LATERAL (SELECT authored_by FROM watchbook_revisions r0
         WHERE r0.tenant_id=e.tenant_id AND r0.entry_id=e.id ORDER BY r0.revision_no DESC LIMIT 1) r ON true
       WHERE e.tenant_id=$1 AND e.id=$2${lockSql}`,
    [context.user.tenantId, entryId],
  );
  const entry = result.rows[0] as WatchbookEntryRow | undefined;
  if (!entry) {
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action,
      reason: 'entry_not_found_or_foreign_tenant',
      entryId,
      scope: context.scope,
    });
    throw httpError(404, 'Wachbucheintrag nicht gefunden.', 'WATCHBOOK_ENTRY_NOT_FOUND');
  }
  const target = entryTarget(context, entry);
  const allowed =
    !(context.scope === 'site' && target.siteId === null) &&
    canAccessResource(context.authorizationContext, context.scope, target);
  if (!allowed) {
    const denialReason = target.siteId === null ? 'null_site_denied' : 'resource_scope_denied';
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action,
      reason: denialReason,
      entryId,
      siteId: target.siteId,
      scope: context.scope,
    });
    throw Object.assign(httpError(403, 'Kein Zugriff auf Wachbucheintrag', 'WATCHBOOK_FORBIDDEN'), {auditReason: denialReason});
  }
  const visibleToEmployee = await isWatchbookEntryVisibleToEmployee(req, entry, client);
  if (!visibleToEmployee) {
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action,
      reason: 'employee_object_assignment_denied',
      entryId,
      siteId: target.siteId,
      scope: context.scope,
    });
    throw Object.assign(httpError(403, 'Kein Zugriff auf Wachbucheintrag', 'WATCHBOOK_FORBIDDEN'), {auditReason: 'employee_object_assignment_denied'});
  }
  return { ...context, entry };
}

/**
 * Autorisierung für Neuanlagen, bei denen noch kein Eintrag in der Datenbank
 * existiert. Mandant und Standort stammen ausschließlich aus Session und
 * geprüften Stammdaten; `own` kann ohne vorhandenen Resource-Owner nicht anlegen.
 */
export async function authorizeWatchbookCreate(
  req: Express.Request,
  siteId: string | null | undefined,
): Promise<WatchbookAuthorizationContext> {
  const context = resolveWatchbookScope(req, 'create');
  const allowed =
    context.scope !== 'own' &&
    canAccessResource(context.authorizationContext, context.scope, {
      tenantId: context.user.tenantId,
      siteId: siteId ?? null,
    });
  if (!allowed) {
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action: 'create',
      reason: siteId ? 'resource_scope_denied' : 'null_site_denied',
      siteId,
      scope: context.scope,
    });
    throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
  }
  const employeeId = await employeeIdForUser(req);
  if (employeeId && siteId) {
    const assignment = await query(`SELECT 1 FROM employee_object_assignments oa
      WHERE oa.tenant_id=$1 AND oa.employee_id=$2 AND oa.site_id=$3
        AND oa.starts_on <= CURRENT_DATE AND (oa.ends_on IS NULL OR oa.ends_on >= CURRENT_DATE)
      UNION ALL
      SELECT 1 FROM schedule_assignments sa
      JOIN schedule_shifts sh ON sh.tenant_id=sa.tenant_id AND sh.id=sa.shift_id
      JOIN schedule_periods sp ON sp.tenant_id=sh.tenant_id AND sp.id=sh.period_id
      WHERE sa.tenant_id=$1 AND sa.employee_id=$2 AND sh.site_id=$3
        AND sa.status='assigned' AND sp.status IN ('published','closed')
        AND sh.starts_at <= now() AND sh.ends_at > now()
      LIMIT 1`, [context.user.tenantId, employeeId, siteId]);
    if ((assignment.rowCount ?? 0) === 0) {
      await auditWatchbookDenial(req, 'watchbook.access.denied', {
        action: 'create',
        reason: 'employee_object_assignment_denied',
        siteId,
        scope: context.scope,
      });
      throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
    }
  }
  return context;
}

/**
 * Re-Autorisierung eines Sync-Replays innerhalb der Idempotenz-Transaktion.
 * Rollen, Grants und Objektzuordnungen werden dabei frisch aus der Datenbank
 * gelesen; der Request-Snapshot darf einen zwischenzeitlichen Widerruf nicht
 * überstimmen.
 */
export async function reauthorizeWatchbookCreate(
  req: Express.Request,
  siteId: string | null | undefined,
  client: QueryClient,
): Promise<WatchbookAuthorizationContext> {
  const user = req.user;
  if (!user) throw httpError(401, 'Anmeldung erforderlich', 'WATCHBOOK_UNAUTHENTICATED');
  const result = await client.query(
    `SELECT u.role,u.is_system_admin,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('code',p.key,'scope',rp.scope))
         FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role=u.role),'[]'::jsonb) AS permission_grants,
       COALESCE((SELECT array_agg(p.key) FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role=u.role),'{}') AS permissions,
       COALESCE((SELECT array_agg(us.site_id) FROM user_sites us
         WHERE us.tenant_id=u.tenant_id AND us.user_id=u.id),'{}') AS site_ids
       FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u`,
    [user.tenantId, user.id],
  );
  const row = result.rows[0] as
    | {role: AuthUser['role']; is_system_admin: boolean; permission_grants: unknown; permissions: unknown; site_ids: string[] | null}
    | undefined;
  if (!row) throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
  const grants = normalizePermissionGrants(row.permission_grants, row.permissions);
  const authorizationContext: AuthorizationContext = {
    userId: user.id,
    tenantId: user.tenantId,
    role: row.role,
    isSystemAdmin: row.is_system_admin === true,
    siteIds: row.site_ids ?? [],
    grants,
  };
  const allowed =
    canUsePermission(authorizationContext, 'watchbook:write', WATCHBOOK_SCOPES) &&
    effectivePermissionScope(grants, 'watchbook:write', authorizationContext) !== 'own' &&
    canAccessResource(authorizationContext, effectivePermissionScope(grants, 'watchbook:write', authorizationContext)!, {
      tenantId: user.tenantId,
      siteId: siteId ?? null,
    });
  if (!allowed) throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
  return {
    user: {...user, role: row.role, isSystemAdmin: row.is_system_admin === true, permissionGrants: grants, siteIds: row.site_ids ?? []},
    grants,
    scope: effectivePermissionScope(grants, 'watchbook:write', authorizationContext)!,
    permission: 'watchbook:write',
    authorizationContext,
  };
}

/**
 * Generische Re-Autorisierung für P3-Mutationen in einer Idempotenz-Transaktion.
 * like `reauthorizeWatchbookCreate`, aber mit der jeweils geforderten
 * Permission. Ein zwischenzeitlich entzogener Grant oder eine geänderte
 * Objektzuordnung darf einen gespeicherten Sync-Erfolg nicht erneut ausführen.
 */
export async function reauthorizeWatchbookMutation(
  req: Express.Request,
  permission: string,
  siteId: string | null | undefined,
  client: QueryClient,
  options: { allowOwn?: boolean; allowedScopes?: PermissionScope[] } = {},
): Promise<WatchbookAuthorizationContext> {
  const user = req.user;
  if (!user) throw httpError(401, 'Anmeldung erforderlich', 'WATCHBOOK_UNAUTHENTICATED');
  const result = await client.query(
    `SELECT u.role,u.is_system_admin,
       COALESCE((SELECT jsonb_agg(jsonb_build_object('code',p.key,'scope',rp.scope))
         FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role=u.role),'[]'::jsonb) AS permission_grants,
       COALESCE((SELECT array_agg(p.key) FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role=u.role),'{}') AS permissions,
       COALESCE((SELECT array_agg(us.site_id) FROM user_sites us
         WHERE us.tenant_id=u.tenant_id AND us.user_id=u.id),'{}') AS site_ids
       FROM users u WHERE u.tenant_id=$1 AND u.id=$2 FOR UPDATE OF u`,
    [user.tenantId, user.id],
  );
  const row = result.rows[0] as
    | {role: AuthUser['role']; is_system_admin: boolean; permission_grants: unknown; permissions: unknown; site_ids: string[] | null}
    | undefined;
  if (!row) throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
  const grants = normalizePermissionGrants(row.permission_grants, row.permissions);
  const authorizationContext: AuthorizationContext = {
    userId: user.id,
    tenantId: user.tenantId,
    role: row.role,
    isSystemAdmin: row.is_system_admin === true,
    siteIds: row.site_ids ?? [],
    grants,
  };
  const allowedScopes = options.allowedScopes ?? WATCHBOOK_SCOPES;
  const scope = effectivePermissionScope(grants, permission, authorizationContext);
  const allowed =
    canUsePermission(authorizationContext, permission, allowedScopes) &&
    scope !== null &&
    (options.allowOwn === true || scope !== 'own') &&
    canAccessResource(authorizationContext, scope, {tenantId: user.tenantId, siteId: siteId ?? null});
  if (!allowed) throw httpError(403, 'Kein Zugriff auf Objekt', 'WATCHBOOK_FORBIDDEN');
  return {
    user: {...user, role: row.role, isSystemAdmin: row.is_system_admin === true, permissionGrants: grants, siteIds: row.site_ids ?? []},
    grants,
    scope: scope!,
    permission,
    authorizationContext,
  };
}

/** Maßnahmen-Zuweisungen dürfen nie außerhalb des Eintrags-Scopes liegen. */
export async function authorizeMeasureAssignee(
  req: Express.Request,
  entrySiteId: string | null,
  assignedUserId: string | null | undefined,
  client: QueryClient,
): Promise<void> {
  if (!assignedUserId) return;
  const context = resolveWatchbookScope(req, 'measure');
  let allowed = false;
  if (context.scope === 'own') {
    allowed = assignedUserId === context.user.id;
  } else if (context.scope === 'site') {
    if (entrySiteId && context.authorizationContext.siteIds.includes(entrySiteId)) {
      const result = await client.query(
        'SELECT 1 FROM user_sites WHERE tenant_id=$1 AND user_id=$2 AND site_id=$3',
        [context.user.tenantId, assignedUserId, entrySiteId],
      );
      allowed = (result.rowCount ?? 0) > 0;
    }
  } else {
    const result = await client.query('SELECT 1 FROM users WHERE tenant_id=$1 AND id=$2', [context.user.tenantId, assignedUserId]);
    allowed = (result.rowCount ?? 0) > 0;
  }
  if (!allowed) {
    await auditWatchbookDenial(req, 'watchbook.access.denied', {
      action: 'measure',
      reason: 'assignee_scope_denied',
      siteId: entrySiteId,
    }).catch(() => undefined);
    throw Object.assign(httpError(403, 'Kein Zugriff auf den zugewiesenen Bearbeiter', 'WATCHBOOK_FORBIDDEN'), {auditReason: 'assignee_scope_denied'});
  }
}
