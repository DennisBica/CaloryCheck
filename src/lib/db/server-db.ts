import { createClient, type Client, type InStatement } from '@libsql/client';
import {
  CentralTablesSyncSchema, CustomRecipeSchema, FoodItemSchema, FoodLogEntrySchema,
  PinnedFoodSchema, SyncTombstoneSchema, UserGoalsSchema, WeightLogEntrySchema,
} from './backup';
import type {
  CustomRecipe, FoodItem, FoodLogEntry, PinnedFood,
  SyncTableName, SyncTombstone, UserGoals, WeightLogEntry,
} from '@/types/nutrition';

export type CentralTableName = SyncTableName;
export type ServerDbMode = 'turso-cloud' | 'local-sqlite' | 'vercel-ephemeral';
export const TOMBSTONE_RETENTION_MS = 90 * 86_400_000;
const SHORTCUT_SYNC_METADATA_KEY = 'shortcut_last_sync_at';

export interface ServerDbStatus { configured: boolean; mode: ServerDbMode; label: string; }
export interface ShortcutSyncStatus { connected: boolean; lastSyncedAt: string | null; }
export interface CentralTablesPayload {
  foodLogs: FoodLogEntry[]; foodsCache: FoodItem[]; customRecipes: CustomRecipe[];
  userGoals: UserGoals[]; weightLogs: WeightLogEntry[]; pinnedFoods: PinnedFood[];
  tombstones: SyncTombstone[];
}
export interface CentralTableCounts {
  foodLogs: number; foodsCache: number; customRecipes: number; userGoals: number;
  weightLogs: number; pinnedFoods: number; tombstones?: number;
}
export interface AllCentralTablesResult { tables: CentralTablesPayload; counts: CentralTableCounts; }
export interface TableMutationInput {
  table: CentralTableName; op: 'put' | 'delete' | 'clear';
  values?: unknown[]; keys?: string[]; deletedAt?: number;
}

const SQL_TABLE_MAP: Record<CentralTableName, string> = {
  foodLogs: 'food_logs', foodsCache: 'foods_cache', customRecipes: 'custom_recipes',
  userGoals: 'user_goals', weightLogs: 'weight_logs', pinnedFoods: 'pinned_foods',
};
const DATA_TABLE_NAMES: CentralTableName[] = ['foodLogs', 'foodsCache', 'customRecipes', 'userGoals', 'weightLogs', 'pinnedFoods'];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS food_logs (id TEXT PRIMARY KEY, date TEXT NOT NULL, meal_slot TEXT NOT NULL, food_id TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_food_logs_date ON food_logs(date);
CREATE TABLE IF NOT EXISTS foods_cache (id TEXT PRIMARY KEY, barcode TEXT, source TEXT NOT NULL, name TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_foods_cache_barcode ON foods_cache(barcode);
CREATE TABLE IF NOT EXISTS custom_recipes (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS user_goals (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS weight_logs (id TEXT PRIMARY KEY, date TEXT NOT NULL, recorded_at TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_weight_logs_date_recorded ON weight_logs(date DESC, recorded_at DESC, created_at DESC);
CREATE TABLE IF NOT EXISTS pinned_foods (id TEXT PRIMARY KEY, kind TEXT NOT NULL, ref_id TEXT NOT NULL, pinned_at INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tombstones (id TEXT PRIMARY KEY, table_name TEXT NOT NULL, record_id TEXT NOT NULL, deleted_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_tombstones_table_record ON tombstones(table_name, record_id);
CREATE INDEX IF NOT EXISTS idx_tombstones_deleted_at ON tombstones(deleted_at);
CREATE TABLE IF NOT EXISTS server_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
`;

let cachedClient: Client | null = null;
let cachedConfigKey: string | null = null;
let schemaReadyPromise: Promise<void> | null = null;

function resolveConnectionConfig(): { url: string; authToken?: string; status: ServerDbStatus } {
  const rawUrl = process.env.TURSO_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || process.env.DATABASE_AUTH_TOKEN?.trim();
  if (rawUrl) {
    const isLocal = rawUrl.startsWith('file:') || rawUrl === ':memory:';
    return {
      url: rawUrl, authToken: authToken || undefined,
      status: isLocal
        ? { configured: true, mode: 'local-sqlite', label: 'Local SQLite' }
        : { configured: true, mode: 'turso-cloud', label: 'Turso Cloud (libSQL)' },
    };
  }
  if (process.env.NODE_ENV === 'test') {
    return { url: ':memory:', status: { configured: true, mode: 'local-sqlite', label: 'Local SQLite (Test Memory)' } };
  }
  if (process.env.VERCEL === '1') {
    return { url: 'file:/tmp/opencalory.db', status: { configured: false, mode: 'vercel-ephemeral', label: 'Ephemeral (/tmp) — Set TURSO_DATABASE_URL' } };
  }
  return { url: 'file:./opencalory.db', status: { configured: true, mode: 'local-sqlite', label: 'Local SQLite (opencalory.db)' } };
}

export function getLibsqlClient(): Client {
  const config = resolveConnectionConfig();
  const key = `${config.url}|${config.authToken ?? ''}`;
  if (!cachedClient || cachedConfigKey !== key) {
    cachedClient?.close();
    cachedClient = createClient({ url: config.url, authToken: config.authToken });
    cachedConfigKey = key;
    schemaReadyPromise = null;
  }
  return cachedClient;
}

export function resetServerDbForTests(): void {
  cachedClient?.close();
  cachedClient = null;
  cachedConfigKey = null;
  schemaReadyPromise = null;
}

export const getServerDbStatus = (): ServerDbStatus => resolveConnectionConfig().status;

export async function ensureServerSchema(): Promise<void> {
  const client = getLibsqlClient();
  if (!schemaReadyPromise) {
    schemaReadyPromise = client.executeMultiple(SCHEMA_SQL).catch((err) => { schemaReadyPromise = null; throw err; });
  }
  await schemaReadyPromise;
}

const getRecordTimestamp = (item: { updatedAt?: number; createdAt?: number; pinnedAt?: number }): number =>
  Math.max(item.updatedAt ?? 0, item.createdAt ?? 0, item.pinnedAt ?? 0);

function buildPreparedPut(table: CentralTableName, rawItem: unknown): { id: string; stmt: InStatement } {
  switch (table) {
    case 'foodLogs': {
      const i = FoodLogEntrySchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO food_logs (id, date, meal_slot, food_id, created_at, data) VALUES (?, ?, ?, ?, ?, ?)', args: [i.id, i.date, i.mealSlot ?? 'log', i.foodId, i.createdAt, JSON.stringify(i)] } };
    }
    case 'foodsCache': {
      const i = FoodItemSchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO foods_cache (id, barcode, source, name, updated_at, data) VALUES (?, ?, ?, ?, ?, ?)', args: [i.id, i.barcode ?? null, i.source, i.name, i.updatedAt, JSON.stringify(i)] } };
    }
    case 'customRecipes': {
      const i = CustomRecipeSchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO custom_recipes (id, name, created_at, data) VALUES (?, ?, ?, ?)', args: [i.id, i.name, i.createdAt, JSON.stringify(i)] } };
    }
    case 'userGoals': {
      const i = UserGoalsSchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO user_goals (id, updated_at, data) VALUES (?, ?, ?)', args: [i.id, i.updatedAt, JSON.stringify(i)] } };
    }
    case 'weightLogs': {
      const i = WeightLogEntrySchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO weight_logs (id, date, recorded_at, created_at, updated_at, data) VALUES (?, ?, ?, ?, ?, ?)', args: [i.id, i.date, i.recordedAt, i.createdAt, i.updatedAt, JSON.stringify(i)] } };
    }
    case 'pinnedFoods': {
      const i = PinnedFoodSchema.parse(rawItem);
      return { id: i.id, stmt: { sql: 'INSERT OR REPLACE INTO pinned_foods (id, kind, ref_id, pinned_at, data) VALUES (?, ?, ?, ?, ?)', args: [i.id, i.kind, i.refId, i.pinnedAt, JSON.stringify(i)] } };
    }
  }
}

const buildTombstoneUpsertStatement = (t: SyncTombstone): InStatement => ({
  sql: 'INSERT INTO tombstones (id, table_name, record_id, deleted_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(tombstones.deleted_at, excluded.deleted_at)',
  args: [`${t.tableName}:${t.recordId}`, t.tableName, t.recordId, t.deletedAt],
});

function parseJsonRows<T>(rows: Array<Record<string, unknown>>, schema: { parse: (v: unknown) => T }): T[] {
  const out: T[] = [];
  for (const row of rows) if (typeof row.data === 'string') out.push(schema.parse(JSON.parse(row.data)));
  return out;
}

function collectTombstones(target: Map<string, SyncTombstone>, list: SyncTombstone[], cutoff: number): void {
  for (const t of list) {
    if (t.deletedAt < cutoff) continue;
    const key = `${t.tableName}:${t.recordId}`;
    const prev = target.get(key);
    if (!prev || t.deletedAt > prev.deletedAt) target.set(key, { ...t, id: key });
  }
}

export async function getAllCentralTables(): Promise<AllCentralTablesResult> {
  await ensureServerSchema();
  const client = getLibsqlClient();
  const cutoff = Date.now() - TOMBSTONE_RETENTION_MS;
  const [foodLogsRes, foodsCacheRes, customRecipesRes, userGoalsRes, weightLogsRes, pinnedFoodsRes, tombstonesRes] =
    await Promise.all([
      client.execute('SELECT data FROM food_logs ORDER BY created_at ASC'),
      client.execute('SELECT data FROM foods_cache ORDER BY updated_at DESC'),
      client.execute('SELECT data FROM custom_recipes ORDER BY created_at ASC'),
      client.execute('SELECT data FROM user_goals ORDER BY updated_at DESC'),
      client.execute('SELECT data FROM weight_logs ORDER BY date DESC, recorded_at DESC, created_at DESC'),
      client.execute('SELECT data FROM pinned_foods ORDER BY pinned_at DESC'),
      client.execute({ sql: 'SELECT id, table_name, record_id, deleted_at FROM tombstones WHERE deleted_at >= ? ORDER BY deleted_at DESC', args: [cutoff] }),
    ]);

  const foodLogs = parseJsonRows(foodLogsRes.rows as Array<Record<string, unknown>>, FoodLogEntrySchema) as FoodLogEntry[];
  const foodsCache = parseJsonRows(foodsCacheRes.rows as Array<Record<string, unknown>>, FoodItemSchema) as FoodItem[];
  const customRecipes = parseJsonRows(customRecipesRes.rows as Array<Record<string, unknown>>, CustomRecipeSchema) as CustomRecipe[];
  const userGoals = parseJsonRows(userGoalsRes.rows as Array<Record<string, unknown>>, UserGoalsSchema) as UserGoals[];
  const weightLogs = parseJsonRows(weightLogsRes.rows as Array<Record<string, unknown>>, WeightLogEntrySchema) as WeightLogEntry[];
  const pinnedFoods = parseJsonRows(pinnedFoodsRes.rows as Array<Record<string, unknown>>, PinnedFoodSchema) as PinnedFood[];
  const tombstones: SyncTombstone[] = [];
  for (const r of tombstonesRes.rows as Array<Record<string, unknown>>) {
    if (typeof r.id === 'string' && typeof r.table_name === 'string' && typeof r.record_id === 'string') {
      tombstones.push(SyncTombstoneSchema.parse({ id: r.id, tableName: r.table_name, recordId: r.record_id, deletedAt: Number(r.deleted_at) }));
    }
  }
  return {
    tables: { foodLogs, foodsCache, customRecipes, userGoals, weightLogs, pinnedFoods, tombstones },
    counts: { foodLogs: foodLogs.length, foodsCache: foodsCache.length, customRecipes: customRecipes.length, userGoals: userGoals.length, weightLogs: weightLogs.length, pinnedFoods: pinnedFoods.length, tombstones: tombstones.length },
  };
}

export async function getWeightLogById(id: string): Promise<WeightLogEntry | null> {
  await ensureServerSchema();
  const res = await getLibsqlClient().execute({ sql: 'SELECT data FROM weight_logs WHERE id = ? LIMIT 1', args: [id] });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  return row && typeof row.data === 'string' ? WeightLogEntrySchema.parse(JSON.parse(row.data)) : null;
}

export async function getLatestWeightLog(
  date?: string,
  options?: { excludeSources?: Array<WeightLogEntry['source']> }
): Promise<WeightLogEntry | null> {
  await ensureServerSchema();
  const excludeList = options?.excludeSources?.length ? Array.from(new Set(options.excludeSources)) : [];
  const excludeSet = excludeList.length > 0 ? new Set(excludeList) : null;
  const where: string[] = [];
  const args: string[] = [];
  if (date) { where.push('date = ?'); args.push(date); }
  if (excludeList.length > 0) {
    where.push(`(json_extract(data, '$.source') IS NULL OR json_extract(data, '$.source') NOT IN (${excludeList.map(() => '?').join(', ')}))`);
    args.push(...excludeList);
  }
  const whereSql = where.length > 0 ? ` WHERE ${where.join(' AND ')}` : '';
  const orderSql = date ? 'ORDER BY recorded_at DESC, created_at DESC' : 'ORDER BY date DESC, recorded_at DESC, created_at DESC';
  const res = await getLibsqlClient().execute({ sql: `SELECT data FROM weight_logs${whereSql} ${orderSql} LIMIT 1`, args });
  for (const r of res.rows as Array<Record<string, unknown>>) {
    if (typeof r.data !== 'string') continue;
    const entry = WeightLogEntrySchema.parse(JSON.parse(r.data));
    if (!excludeSet?.has(entry.source)) return entry;
  }
  return null;
}

export async function recordShortcutSyncTimestamp(isoTimestamp = new Date().toISOString()): Promise<void> {
  await ensureServerSchema();
  await getLibsqlClient().execute({
    sql: 'INSERT INTO server_metadata (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    args: [SHORTCUT_SYNC_METADATA_KEY, isoTimestamp, Date.now()],
  });
}

export async function getShortcutSyncStatus(): Promise<ShortcutSyncStatus> {
  await ensureServerSchema();
  const res = await getLibsqlClient().execute({ sql: 'SELECT value FROM server_metadata WHERE key = ? LIMIT 1', args: [SHORTCUT_SYNC_METADATA_KEY] });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  const lastSyncedAt = row && typeof row.value === 'string' && row.value.trim() ? row.value.trim() : null;
  return { connected: lastSyncedAt !== null, lastSyncedAt };
}

export async function applyTableMutation(input: TableMutationInput): Promise<void> {
  await ensureServerSchema();
  const client = getLibsqlClient();
  const sqlTable = SQL_TABLE_MAP[input.table];
  if (!sqlTable) throw new Error(`Unsupported table: ${String(input.table)}`);

  if (input.op === 'clear') {
    await client.batch([`DELETE FROM ${sqlTable}`, { sql: 'DELETE FROM tombstones WHERE table_name = ?', args: [input.table] }], 'write');
    return;
  }
  if (input.op === 'delete') {
    const keys = (input.keys ?? []).filter((k) => typeof k === 'string' && k.length > 0);
    if (keys.length === 0) return;
    const deletedAt = typeof input.deletedAt === 'number' && Number.isFinite(input.deletedAt) ? input.deletedAt : Date.now();
    const stmts: InStatement[] = [];
    for (const key of keys) {
      stmts.push({ sql: `DELETE FROM ${sqlTable} WHERE id = ?`, args: [key] });
      stmts.push(buildTombstoneUpsertStatement({ id: `${input.table}:${key}`, tableName: input.table, recordId: key, deletedAt }));
    }
    await client.batch(stmts, 'write');
    return;
  }
  if (input.op === 'put') {
    const values = input.values ?? [];
    if (values.length === 0) return;
    const existingGoals = new Map<string, number>();
    if (input.table === 'userGoals') {
      const res = await client.execute('SELECT id, updated_at FROM user_goals');
      for (const r of res.rows as Array<Record<string, unknown>>) {
        if (typeof r.id === 'string') existingGoals.set(r.id, Number(r.updated_at ?? 0));
      }
    }
    const stmts: InStatement[] = [];
    for (const raw of values) {
      if (input.table === 'userGoals') {
        const g = UserGoalsSchema.parse(raw);
        const prevTs = existingGoals.get(g.id);
        if (prevTs !== undefined && prevTs > g.updatedAt && g.updatedAt === 0) continue;
        const p = buildPreparedPut('userGoals', g);
        stmts.push(p.stmt, { sql: 'DELETE FROM tombstones WHERE id = ?', args: [`userGoals:${p.id}`] });
      } else {
        const p = buildPreparedPut(input.table, raw);
        stmts.push(p.stmt, { sql: 'DELETE FROM tombstones WHERE id = ?', args: [`${input.table}:${p.id}`] });
      }
    }
    if (stmts.length > 0) await client.batch(stmts, 'write');
    return;
  }
  throw new Error(`Unsupported operation: ${String(input.op)}`);
}

export async function syncCentralTables(incomingTables: unknown, mode: 'merge' | 'replace'): Promise<AllCentralTablesResult> {
  await ensureServerSchema();
  const client = getLibsqlClient();
  const tables = CentralTablesSyncSchema.parse(incomingTables ?? {});
  const cutoff = Date.now() - TOMBSTONE_RETENTION_MS;
  const stmts: InStatement[] = [];

  if (mode === 'replace') {
    stmts.push(...DATA_TABLE_NAMES.map((t) => `DELETE FROM ${SQL_TABLE_MAP[t]}`), 'DELETE FROM tombstones');
    for (const t of DATA_TABLE_NAMES) for (const item of tables[t]) stmts.push(buildPreparedPut(t, item).stmt);
    const active = new Map<string, SyncTombstone>();
    collectTombstones(active, tables.tombstones, cutoff);
    for (const tomb of active.values()) stmts.push(buildTombstoneUpsertStatement(tomb));
  } else {
    const existing = await getAllCentralTables();
    const mergedTombstones = new Map<string, SyncTombstone>();
    collectTombstones(mergedTombstones, existing.tables.tombstones, cutoff);
    collectTombstones(mergedTombstones, tables.tombstones, cutoff);

    const survivingUpdatedAt = { userGoals: new Map<string, number>(), weightLogs: new Map<string, number>(), foodsCache: new Map<string, number>() };
    for (const t of DATA_TABLE_NAMES) {
      for (const row of existing.tables[t]) {
        const key = `${t}:${row.id}`;
        const tomb = mergedTombstones.get(key);
        const ts = getRecordTimestamp(row);
        if (tomb && ts < tomb.deletedAt) { stmts.push({ sql: `DELETE FROM ${SQL_TABLE_MAP[t]} WHERE id = ?`, args: [row.id] }); continue; }
        if (tomb && ts >= tomb.deletedAt) mergedTombstones.delete(key);
        if (t === 'userGoals' || t === 'weightLogs' || t === 'foodsCache') survivingUpdatedAt[t].set(row.id, (row as { updatedAt: number }).updatedAt);
      }
    }
    for (const t of DATA_TABLE_NAMES) {
      for (const row of tables[t]) {
        const key = `${t}:${row.id}`;
        const tomb = mergedTombstones.get(key);
        const ts = getRecordTimestamp(row);
        if (tomb && ts < tomb.deletedAt) continue;
        if (tomb && ts >= tomb.deletedAt) mergedTombstones.delete(key);
        if (t === 'userGoals' || t === 'weightLogs' || t === 'foodsCache') {
          const prev = survivingUpdatedAt[t].get(row.id);
          const inc = (row as { updatedAt: number }).updatedAt;
          if (prev !== undefined && (t === 'userGoals' ? inc <= prev : inc < prev)) continue;
          survivingUpdatedAt[t].set(row.id, inc);
        }
        stmts.push(buildPreparedPut(t, row).stmt);
      }
    }
    stmts.push('DELETE FROM tombstones');
    for (const tomb of mergedTombstones.values()) stmts.push(buildTombstoneUpsertStatement(tomb));
  }

  if (stmts.length > 0) await client.batch(stmts, 'write');
  return getAllCentralTables();
}
