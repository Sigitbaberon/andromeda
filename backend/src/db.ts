// SQLite storage (node:sqlite / DatabaseSync - no native deps).
// Layout: <backend>/data/motion-control.db, uploads under <backend>/uploads,
// results under <backend>/hasil_output/hasil_<run_id>.mp4
import { DatabaseSync } from "node:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AccountRow,
  AdminLog,
  AdminSession,
  BalanceTransaction,
  BalanceTransactionKind,
  BillingSnapshot,
  Character,
  JobRow,
  ReferralRun,
  ReferralRunItem,
  ReferralRunStatus,
  Upload,
  WebSession,
} from "./types.js";

export const BACKEND_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
export const DATA_DIR = join(BACKEND_DIR, "data");
export const UPLOAD_DIR = join(BACKEND_DIR, "uploads");
export const RESULT_DIR = join(BACKEND_DIR, "hasil_output");
mkdirSync(DATA_DIR, { recursive: true });
mkdirSync(UPLOAD_DIR, { recursive: true });
mkdirSync(RESULT_DIR, { recursive: true });

const DB_PATH = join(DATA_DIR, "motion-control.db");
export const db = new DatabaseSync(DB_PATH);

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  email TEXT PRIMARY KEY,
  password_enc TEXT NOT NULL,
  access_token_enc TEXT,
  refresh_token_enc TEXT,
  device_token_enc TEXT,
  display_name TEXT,
  balance REAL,
  recorded_balance REAL NOT NULL DEFAULT 0,
  referral_code TEXT,
  invite_link TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  is_owner INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  filename TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'swap-person',
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  quote_credits REAL,
  cost_credits REAL,
  run_id TEXT,
  result_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  account_email TEXT,
  name TEXT NOT NULL,
  photo_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  path TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_email TEXT NOT NULL,
  balance REAL,
  credits_used REAL,
  raw_json TEXT,
  snapshot_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_ip TEXT
);
CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- Tiket pendaftaran dari VerifyEmailRegistration. Tiket ini WAJIB dipakai
-- RegisterWithEmail sebagai registrationTicket; kode verifikasi saja tidak
-- cukup. Disimpan terenkripsi, hanya di server, dan dihapus setelah dipakai.
CREATE TABLE IF NOT EXISTS pending_registrations (
  email TEXT PRIMARY KEY,
  ticket_enc TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS referral_runs (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  referral_code TEXT NOT NULL,
  invite_link TEXT,
  requested_count INTEGER NOT NULL,
  nominal_per_account REAL NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  calculated_bonus REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'running',
  logs_json TEXT NOT NULL DEFAULT '[]',
  items_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS balance_transactions (
  id TEXT PRIMARY KEY,
  account_email TEXT NOT NULL,
  kind TEXT NOT NULL,
  amount REAL NOT NULL,
  success_count INTEGER,
  nominal_per_account REAL,
  balance_before REAL,
  balance_after REAL,
  note TEXT,
  detail_log TEXT,
  run_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_account ON jobs(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);
CREATE INDEX IF NOT EXISTS idx_uploads_account ON uploads(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_referral_runs_account ON referral_runs(account_email, created_at);
CREATE INDEX IF NOT EXISTS idx_balance_tx_account ON balance_transactions(account_email, created_at);
`);

// Safe migrations for existing SQLite databases
const accountColumns = new Set(
  (db.prepare("PRAGMA table_info(accounts)").all() as Array<{ name: string }>).map((c) => c.name),
);
if (!accountColumns.has("device_token_enc")) {
  db.exec("ALTER TABLE accounts ADD COLUMN device_token_enc TEXT");
}
if (!accountColumns.has("recorded_balance")) {
  db.exec("ALTER TABLE accounts ADD COLUMN recorded_balance REAL NOT NULL DEFAULT 0");
}
if (!accountColumns.has("referral_code")) {
  db.exec("ALTER TABLE accounts ADD COLUMN referral_code TEXT");
}
if (!accountColumns.has("invite_link")) {
  db.exec("ALTER TABLE accounts ADD COLUMN invite_link TEXT");
}
const balanceTxColumns = new Set(
  (db.prepare("PRAGMA table_info(balance_transactions)").all() as Array<{ name: string }>).map((c) => c.name),
);
if (!balanceTxColumns.has("detail_log")) {
  db.exec("ALTER TABLE balance_transactions ADD COLUMN detail_log TEXT");
}
const pendingRegColumns = new Set(
  (db.prepare("PRAGMA table_info(pending_registrations)").all() as Array<{ name: string }>).map((c) => c.name),
);
if (!pendingRegColumns.has("device_token_enc")) {
  db.exec("ALTER TABLE pending_registrations ADD COLUMN device_token_enc TEXT");
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix = ""): string {
  return prefix + Date.now().toString(36) + randomBytes(8).toString("hex");
}

// ---------------------------------------------------------------------------
// Row mappers (SQLite snake_case -> TypeScript camelCase)
// ---------------------------------------------------------------------------
type RawRow = Record<string, unknown>;

function mapAccountRow(r: RawRow): AccountRow {
  return {
    email: String(r.email ?? ""),
    passwordEnc: String(r.password_enc ?? ""),
    accessTokenEnc: (r.access_token_enc as string | null) ?? null,
    refreshTokenEnc: (r.refresh_token_enc as string | null) ?? null,
    deviceTokenEnc: (r.device_token_enc as string | null) ?? null,
    displayName: (r.display_name as string | null) ?? null,
    balance: typeof r.balance === "number" ? r.balance : null,
    referralCode: (r.referral_code as string | null) ?? null,
    inviteLink: (r.invite_link as string | null) ?? null,
    isActive: Number(r.is_active ?? 1),
    isOwner: Number(r.is_owner ?? 0),
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    lastLoginAt: (r.last_login_at as string | null) ?? null,
  };
}

function mapWebSession(r: RawRow): WebSession {
  return {
    id: String(r.id ?? ""),
    accountEmail: String(r.account_email ?? ""),
    createdAt: String(r.created_at ?? ""),
    expiresAt: String(r.expires_at ?? ""),
  };
}

function mapJobRow(r: RawRow): JobRow {
  return {
    id: String(r.id ?? ""),
    accountEmail: String(r.account_email ?? ""),
    filename: String(r.filename ?? ""),
    kind: String(r.kind ?? "swap-person"),
    status: String(r.status ?? "queued"),
    progress: Number(r.progress ?? 0),
    quoteCredits: typeof r.quote_credits === "number" ? r.quote_credits : null,
    costCredits: typeof r.cost_credits === "number" ? r.cost_credits : null,
    runId: (r.run_id as string | null) ?? null,
    resultPath: (r.result_path as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}

function mapCharacter(r: RawRow): Character {
  return {
    id: String(r.id ?? ""),
    accountEmail: (r.account_email as string | null) ?? null,
    name: String(r.name ?? ""),
    photoPath: String(r.photo_path ?? ""),
    createdAt: String(r.created_at ?? ""),
  };
}

function mapUpload(r: RawRow): Upload {
  return {
    id: String(r.id ?? ""),
    accountEmail: String(r.account_email ?? ""),
    kind: (r.kind as Upload["kind"]) ?? "video",
    filename: String(r.filename ?? ""),
    originalName: String(r.original_name ?? ""),
    path: String(r.path ?? ""),
    size: Number(r.size ?? 0),
    mime: String(r.mime ?? ""),
    createdAt: String(r.created_at ?? ""),
  };
}

function mapBillingSnapshot(r: RawRow): BillingSnapshot {
  return {
    id: Number(r.id ?? 0),
    accountEmail: String(r.account_email ?? ""),
    balance: typeof r.balance === "number" ? r.balance : null,
    creditsUsed: typeof r.credits_used === "number" ? r.credits_used : null,
    rawJson: (r.raw_json as string | null) ?? null,
    snapshotAt: String(r.snapshot_at ?? ""),
  };
}

function mapAdminSession(r: RawRow): AdminSession {
  return {
    id: String(r.id ?? ""),
    createdAt: String(r.created_at ?? ""),
    expiresAt: String(r.expires_at ?? ""),
    lastIp: (r.last_ip as string | null) ?? null,
  };
}

function mapAdminLog(r: RawRow): AdminLog {
  return {
    id: Number(r.id ?? 0),
    action: String(r.action ?? ""),
    target: (r.target as string | null) ?? null,
    detail: (r.detail as string | null) ?? null,
    ip: (r.ip as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
  };
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapReferralRun(r: RawRow): ReferralRun {
  return {
    id: String(r.id ?? ""),
    accountEmail: String(r.account_email ?? ""),
    referralCode: String(r.referral_code ?? ""),
    inviteLink: (r.invite_link as string | null) ?? null,
    requestedCount: Number(r.requested_count ?? 0),
    nominalPerAccount: Number(r.nominal_per_account ?? 0),
    successCount: Number(r.success_count ?? 0),
    failedCount: Number(r.failed_count ?? 0),
    calculatedBonus: Number(r.calculated_bonus ?? 0),
    status: String(r.status ?? "running") as ReferralRunStatus,
    logs: safeJsonParse<string[]>(r.logs_json, []),
    items: safeJsonParse<ReferralRunItem[]>(r.items_json, []),
    error: (r.error as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
    finishedAt: (r.finished_at as string | null) ?? null,
  };
}

function mapBalanceTransaction(r: RawRow): BalanceTransaction {
  return {
    id: String(r.id ?? ""),
    accountEmail: String(r.account_email ?? ""),
    kind: String(r.kind ?? "manual_add") as BalanceTransactionKind,
    amount: Number(r.amount ?? 0),
    successCount: typeof r.success_count === "number" ? r.success_count : null,
    nominalPerAccount: typeof r.nominal_per_account === "number" ? r.nominal_per_account : null,
    balanceBefore: typeof r.balance_before === "number" ? r.balance_before : null,
    balanceAfter: typeof r.balance_after === "number" ? r.balance_after : null,
    note: (r.note as string | null) ?? null,
    detailLog: (r.detail_log as string | null) ?? null,
    runId: (r.run_id as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
  };
}

// ---------------------------------------------------------------------------
// Reversible encryption for stored Hubitos credentials/tokens.
// The key lives ONLY on this server: env MOTION_CONTROL_SECRET (32-byte hex /
// base64 / utf8) or a generated file at data/secret.key (created once, never
// committed, never sent anywhere). Passwords/tokens are never logged or
// returned to the browser.
// ---------------------------------------------------------------------------
function loadEncryptionKey(): Buffer {
  const env = process.env.MOTION_CONTROL_SECRET;
  if (env) {
    const buf = /^[0-9a-fA-F]{64}$/.test(env)
      ? Buffer.from(env, "hex")
      : Buffer.from(env, "utf8");
    if (buf.length >= 32) return buf.subarray(0, 32);
    const padded = Buffer.alloc(32);
    buf.copy(padded);
    return padded;
  }
  const keyPath = join(DATA_DIR, "secret.key");
  if (existsSync(keyPath)) return readFileSync(keyPath);
  const key = randomBytes(32);
  writeFileSync(keyPath, key, { mode: 0o600 });
  return key;
}
const ENC_KEY = loadEncryptionKey();

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptSecret(enc: string): string {
  const buf = Buffer.from(enc, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const data = buf.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", ENC_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

// ---------------------------------------------------------------------------
// Settings helpers
// ---------------------------------------------------------------------------
export function getSetting(key: string): string | null {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row ? row.value : null;
}
export function setSetting(key: string, value: string): void {
  db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
export function deleteSetting(key: string): void {
  db.prepare("DELETE FROM settings WHERE key = ?").run(key);
}

// ---------------------------------------------------------------------------
// Pending registration tickets & device tokens (Start -> Verify -> Register)
// ---------------------------------------------------------------------------
export function savePendingRegistrationDeviceToken(email: string, deviceToken: string): void {
  const lower = email.toLowerCase();
  const enc = encryptSecret(deviceToken);
  db.prepare(
    "INSERT INTO pending_registrations(email, ticket_enc, device_token_enc, created_at) VALUES (?, '', ?, ?) ON CONFLICT(email) DO UPDATE SET device_token_enc = excluded.device_token_enc, created_at = excluded.created_at",
  ).run(lower, enc, nowIso());
}
export function saveRegistrationTicket(email: string, ticket: string, deviceToken?: string | null): void {
  const lower = email.toLowerCase();
  const ticketEnc = encryptSecret(ticket);
  const devEnc = deviceToken ? encryptSecret(deviceToken) : null;
  db.prepare(
    "INSERT INTO pending_registrations(email, ticket_enc, device_token_enc, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET ticket_enc = excluded.ticket_enc, device_token_enc = COALESCE(excluded.device_token_enc, pending_registrations.device_token_enc), created_at = excluded.created_at",
  ).run(lower, ticketEnc, devEnc, nowIso());
}
export function getPendingRegistration(email: string): { ticket: string | null; deviceToken: string | null } {
  const row = db
    .prepare("SELECT ticket_enc, device_token_enc FROM pending_registrations WHERE email = ?")
    .get(email.toLowerCase()) as { ticket_enc?: string | null; device_token_enc?: string | null } | undefined;
  if (!row) return { ticket: null, deviceToken: null };
  let ticket: string | null = null;
  let deviceToken: string | null = null;
  if (row.ticket_enc) {
    try { ticket = decryptSecret(row.ticket_enc); } catch { ticket = null; }
  }
  if (row.device_token_enc) {
    try { deviceToken = decryptSecret(row.device_token_enc); } catch { deviceToken = null; }
  }
  return { ticket, deviceToken };
}
export function getRegistrationTicket(email: string): string | null {
  return getPendingRegistration(email).ticket;
}
export function deleteRegistrationTicket(email: string): void {
  db.prepare("DELETE FROM pending_registrations WHERE email = ?").run(email.toLowerCase());
}

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------
export function getAccountRow(email: string): AccountRow | undefined {
  const row = db.prepare("SELECT * FROM accounts WHERE email = ?").get(email.toLowerCase()) as RawRow | undefined;
  return row ? mapAccountRow(row) : undefined;
}
export function listAccountRows(): AccountRow[] {
  const rows = db.prepare("SELECT * FROM accounts ORDER BY created_at ASC").all() as RawRow[];
  return rows.map(mapAccountRow);
}
export function upsertAccount(row: Partial<AccountRow> & { email: string }): void {
  const existing = getAccountRow(row.email);
  const now = nowIso();
  if (existing) {
    db.prepare(
      "UPDATE accounts SET password_enc = COALESCE(?, password_enc), access_token_enc = COALESCE(?, access_token_enc), refresh_token_enc = COALESCE(?, refresh_token_enc), device_token_enc = COALESCE(?, device_token_enc), display_name = COALESCE(?, display_name), balance = COALESCE(?, balance), referral_code = COALESCE(?, referral_code), invite_link = COALESCE(?, invite_link), is_active = COALESCE(?, is_active), is_owner = COALESCE(?, is_owner), last_login_at = COALESCE(?, last_login_at), updated_at = ? WHERE email = ?",
    ).run(
      row.passwordEnc ?? null,
      row.accessTokenEnc ?? null,
      row.refreshTokenEnc ?? null,
      row.deviceTokenEnc ?? null,
      row.displayName ?? null,
      row.balance ?? null,
      row.referralCode ?? null,
      row.inviteLink ?? null,
      row.isActive ?? null,
      row.isOwner ?? null,
      row.lastLoginAt ?? null,
      now,
      row.email.toLowerCase(),
    );
  } else {
    db.prepare(
      "INSERT INTO accounts (email, password_enc, access_token_enc, refresh_token_enc, device_token_enc, display_name, balance, referral_code, invite_link, is_active, is_owner, created_at, updated_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      row.email.toLowerCase(),
      row.passwordEnc ?? "",
      row.accessTokenEnc ?? null,
      row.refreshTokenEnc ?? null,
      row.deviceTokenEnc ?? null,
      row.displayName ?? null,
      row.balance ?? null,
      row.referralCode ?? null,
      row.inviteLink ?? null,
      row.isActive ?? 1,
      row.isOwner ?? 0,
      now,
      now,
      row.lastLoginAt ?? null,
    );
  }
}
export function deleteAccount(email: string): void {
  const lower = email.toLowerCase();
  db.prepare("DELETE FROM web_sessions WHERE account_email = ?").run(lower);
  db.prepare("DELETE FROM accounts WHERE email = ?").run(lower);
}
export function setAccountActive(email: string, active: boolean): void {
  db.prepare("UPDATE accounts SET is_active = ?, updated_at = ? WHERE email = ?").run(active ? 1 : 0, nowIso(), email.toLowerCase());
}
export function setAccountBalance(email: string, balance: number | null): void {
  db.prepare("UPDATE accounts SET balance = ?, updated_at = ? WHERE email = ?").run(balance, nowIso(), email.toLowerCase());
}
export function clearAccountTokensAndBalance(email: string): void {
  db.prepare(
    "UPDATE accounts SET access_token_enc = NULL, refresh_token_enc = NULL, balance = NULL, updated_at = ? WHERE email = ?",
  ).run(nowIso(), email.toLowerCase());
}
export function setAccountReferralInfo(email: string, referralCode: string | null, inviteLink: string | null): void {
  db.prepare("UPDATE accounts SET referral_code = ?, invite_link = ?, updated_at = ? WHERE email = ?").run(
    referralCode,
    inviteLink,
    nowIso(),
    email.toLowerCase(),
  );
}

// ---------------------------------------------------------------------------
// Web sessions (HttpOnly cookie)
// ---------------------------------------------------------------------------
export function createWebSession(email: string, hours = 24 * 7): WebSession {
  const id = newId("ws_");
  const now = new Date();
  const expires = new Date(now.getTime() + hours * 3600_000);
  db.prepare("INSERT INTO web_sessions(id, account_email, created_at, expires_at) VALUES (?, ?, ?, ?)").run(
    id, email.toLowerCase(), now.toISOString(), expires.toISOString());
  return { id, accountEmail: email.toLowerCase(), createdAt: now.toISOString(), expiresAt: expires.toISOString() };
}
export function getWebSession(id: string): WebSession | undefined {
  const raw = db.prepare("SELECT * FROM web_sessions WHERE id = ?").get(id) as RawRow | undefined;
  if (!raw) return undefined;
  const row = mapWebSession(raw);
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    db.prepare("DELETE FROM web_sessions WHERE id = ?").run(id);
    return undefined;
  }
  return row;
}
export function deleteWebSession(id: string): void {
  db.prepare("DELETE FROM web_sessions WHERE id = ?").run(id);
}

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------
export function insertJob(row: JobRow): void {
  db.prepare("INSERT INTO jobs (id, account_email, filename, kind, status, progress, quote_credits, cost_credits, run_id, result_path, error, created_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    row.id, row.accountEmail, row.filename, row.kind, row.status, row.progress, row.quoteCredits, row.costCredits,
    row.runId, row.resultPath, row.error, row.createdAt, row.updatedAt, row.finishedAt);
}
export function getJobRow(id: string): JobRow | undefined {
  const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as RawRow | undefined;
  return row ? mapJobRow(row) : undefined;
}
export function listJobRows(accountEmail?: string, limit = 100): JobRow[] {
  if (accountEmail) {
    const rows = db.prepare("SELECT * FROM jobs WHERE account_email = ? ORDER BY created_at DESC LIMIT ?").all(accountEmail.toLowerCase(), limit) as RawRow[];
    return rows.map(mapJobRow);
  }
  const rows = db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit) as RawRow[];
  return rows.map(mapJobRow);
}
export function updateJob(id: string, patch: Partial<JobRow>): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [k, v] of Object.entries(patch)) {
    if (k === "id") continue;
    fields.push(k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()) + " = ?");
    values.push(v as string | number | null);
  }
  fields.push("updated_at = ?");
  values.push(nowIso());
  db.prepare("UPDATE jobs SET " + fields.join(", ") + " WHERE id = ?").run(...values, id);
}
export function deleteJob(id: string): void {
  db.prepare("DELETE FROM jobs WHERE id = ?").run(id);
}

// ---------------------------------------------------------------------------
// Characters / uploads / billing snapshots / admin
// ---------------------------------------------------------------------------
export function listCharacters(accountEmail?: string): Character[] {
  if (accountEmail) {
    const rows = db.prepare("SELECT * FROM characters WHERE account_email = ? ORDER BY created_at DESC").all(accountEmail.toLowerCase()) as RawRow[];
    return rows.map(mapCharacter);
  }
  const rows = db.prepare("SELECT * FROM characters ORDER BY created_at DESC").all() as RawRow[];
  return rows.map(mapCharacter);
}
export function getCharacter(id: string): Character | undefined {
  const row = db.prepare("SELECT * FROM characters WHERE id = ?").get(id) as RawRow | undefined;
  return row ? mapCharacter(row) : undefined;
}
export function insertCharacter(c: Character): void {
  db.prepare("INSERT INTO characters(id, account_email, name, photo_path, created_at) VALUES (?, ?, ?, ?, ?)").run(
    c.id, c.accountEmail, c.name, c.photoPath, c.createdAt);
}
export function updateCharacter(id: string, name: string): void {
  db.prepare("UPDATE characters SET name = ? WHERE id = ?").run(name, id);
}
export function deleteCharacter(id: string): void {
  db.prepare("DELETE FROM characters WHERE id = ?").run(id);
}

export function insertUpload(u: Upload): void {
  db.prepare("INSERT INTO uploads(id, account_email, kind, filename, original_name, path, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    u.id, u.accountEmail, u.kind, u.filename, u.originalName, u.path, u.size, u.mime, u.createdAt);
}
export function getUpload(id: string): Upload | undefined {
  const row = db.prepare("SELECT * FROM uploads WHERE id = ?").get(id) as RawRow | undefined;
  return row ? mapUpload(row) : undefined;
}
export function listUploads(accountEmail: string): Upload[] {
  const rows = db.prepare("SELECT * FROM uploads WHERE account_email = ? ORDER BY created_at DESC").all(accountEmail.toLowerCase()) as RawRow[];
  return rows.map(mapUpload);
}
export function deleteUploadsForAccount(accountEmail: string): Upload[] {
  const rows = listUploads(accountEmail);
  db.prepare("DELETE FROM uploads WHERE account_email = ?").run(accountEmail.toLowerCase());
  return rows;
}

export function insertBillingSnapshot(accountEmail: string, balance: number | null, creditsUsed: number | null, raw: unknown): void {
  db.prepare("INSERT INTO billing_snapshots(account_email, balance, credits_used, raw_json, snapshot_at) VALUES (?, ?, ?, ?, ?)").run(
    accountEmail.toLowerCase(), balance, creditsUsed, raw ? JSON.stringify(raw) : null, nowIso());
}
export function latestBillingSnapshot(accountEmail: string): BillingSnapshot | undefined {
  const row = db.prepare("SELECT * FROM billing_snapshots WHERE account_email = ? ORDER BY snapshot_at DESC LIMIT 1").get(accountEmail.toLowerCase()) as RawRow | undefined;
  return row ? mapBillingSnapshot(row) : undefined;
}

export function createAdminSession(ip: string | null, hours = 6): AdminSession {
  const id = newId("adm_");
  const now = new Date();
  const expires = new Date(now.getTime() + hours * 3600_000);
  db.prepare("INSERT INTO admin_sessions(id, created_at, expires_at, last_ip) VALUES (?, ?, ?, ?)").run(
    id, now.toISOString(), expires.toISOString(), ip);
  return { id, createdAt: now.toISOString(), expiresAt: expires.toISOString(), lastIp: ip };
}
export function getAdminSession(id: string): AdminSession | undefined {
  const raw = db.prepare("SELECT * FROM admin_sessions WHERE id = ?").get(id) as RawRow | undefined;
  if (!raw) return undefined;
  const row = mapAdminSession(raw);
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    db.prepare("DELETE FROM admin_sessions WHERE id = ?").run(id);
    return undefined;
  }
  return row;
}
export function deleteAdminSession(id: string): void {
  db.prepare("DELETE FROM admin_sessions WHERE id = ?").run(id);
}
export function deleteOtherAdminSessions(keepId: string): number {
  const r = db.prepare("DELETE FROM admin_sessions WHERE id != ?").run(keepId);
  return Number(r.changes);
}
export function listAdminSessions(): AdminSession[] {
  const rows = db.prepare("SELECT * FROM admin_sessions ORDER BY created_at DESC").all() as RawRow[];
  return rows.map(mapAdminSession);
}

export function logAdmin(action: string, target: string | null, detail: string | null, ip: string | null): void {
  db.prepare("INSERT INTO admin_logs(action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?)").run(action, target, detail, ip, nowIso());
}
export function listAdminLogs(limit = 200): AdminLog[] {
  const rows = db.prepare("SELECT * FROM admin_logs ORDER BY created_at DESC LIMIT ?").all(limit) as RawRow[];
  return rows.map(mapAdminLog);
}
export function countFailedAdminLogins(sinceIso: string): number {
  const row = db.prepare("SELECT COUNT(*) AS c FROM admin_logs WHERE action = 'admin.login.failed' AND created_at >= ?").get(sinceIso) as { c: number };
  return row.c;
}

// ---------------------------------------------------------------------------
// Referral runs & balance ledger
// ---------------------------------------------------------------------------
export function insertReferralRun(run: ReferralRun): void {
  db.prepare(
    "INSERT INTO referral_runs (id, account_email, referral_code, invite_link, requested_count, nominal_per_account, success_count, failed_count, calculated_bonus, status, logs_json, items_json, error, created_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    run.id,
    run.accountEmail.toLowerCase(),
    run.referralCode,
    run.inviteLink,
    run.requestedCount,
    run.nominalPerAccount,
    run.successCount,
    run.failedCount,
    run.calculatedBonus,
    run.status,
    JSON.stringify(run.logs),
    JSON.stringify(run.items),
    run.error,
    run.createdAt,
    run.updatedAt,
    run.finishedAt,
  );
}

export function updateReferralRun(
  id: string,
  patch: Partial<{
    successCount: number;
    failedCount: number;
    calculatedBonus: number;
    status: ReferralRunStatus;
    logs: string[];
    items: ReferralRunItem[];
    error: string | null;
    finishedAt: string | null;
  }>,
): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.successCount !== undefined) { fields.push("success_count = ?"); values.push(patch.successCount); }
  if (patch.failedCount !== undefined) { fields.push("failed_count = ?"); values.push(patch.failedCount); }
  if (patch.calculatedBonus !== undefined) { fields.push("calculated_bonus = ?"); values.push(patch.calculatedBonus); }
  if (patch.status !== undefined) { fields.push("status = ?"); values.push(patch.status); }
  if (patch.logs !== undefined) { fields.push("logs_json = ?"); values.push(JSON.stringify(patch.logs)); }
  if (patch.items !== undefined) { fields.push("items_json = ?"); values.push(JSON.stringify(patch.items)); }
  if (patch.error !== undefined) { fields.push("error = ?"); values.push(patch.error); }
  if (patch.finishedAt !== undefined) { fields.push("finished_at = ?"); values.push(patch.finishedAt); }
  fields.push("updated_at = ?");
  values.push(nowIso());
  db.prepare("UPDATE referral_runs SET " + fields.join(", ") + " WHERE id = ?").run(...values, id);
}

export function getReferralRun(id: string): ReferralRun | undefined {
  const row = db.prepare("SELECT * FROM referral_runs WHERE id = ?").get(id) as RawRow | undefined;
  return row ? mapReferralRun(row) : undefined;
}

export function listReferralRuns(accountEmail: string, limit = 25): ReferralRun[] {
  const rows = db
    .prepare("SELECT * FROM referral_runs WHERE account_email = ? ORDER BY created_at DESC LIMIT ?")
    .all(accountEmail.toLowerCase(), limit) as RawRow[];
  return rows.map(mapReferralRun);
}

export function insertBalanceTransaction(tx: BalanceTransaction): void {
  db.prepare(
    "INSERT INTO balance_transactions (id, account_email, kind, amount, success_count, nominal_per_account, balance_before, balance_after, note, detail_log, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    tx.id,
    tx.accountEmail.toLowerCase(),
    tx.kind,
    tx.amount,
    tx.successCount,
    tx.nominalPerAccount,
    tx.balanceBefore,
    tx.balanceAfter,
    tx.note,
    tx.detailLog,
    tx.runId,
    tx.createdAt,
  );
}

export function listBalanceTransactions(accountEmail: string, limit = 50): BalanceTransaction[] {
  const rows = db
    .prepare("SELECT * FROM balance_transactions WHERE account_email = ? ORDER BY created_at DESC LIMIT ?")
    .all(accountEmail.toLowerCase(), limit) as RawRow[];
  return rows.map(mapBalanceTransaction);
}

/** Record an audit/history entry reflecting real Hubitos GetBillingSummary changes (never fabricates credits). */
export function recordBillingHistoryEntry(params: {
  accountEmail: string;
  kind: BalanceTransactionKind;
  amount: number;
  balanceBefore: number | null;
  balanceAfter: number | null;
  successCount?: number | null;
  nominalPerAccount?: number | null;
  note?: string | null;
  detailLog?: string | null;
  runId?: string | null;
}): BalanceTransaction {
  const email = params.accountEmail.toLowerCase();
  const tx: BalanceTransaction = {
    id: newId("bal_"),
    accountEmail: email,
    kind: params.kind,
    amount: params.amount,
    successCount: params.successCount ?? null,
    nominalPerAccount: params.nominalPerAccount ?? null,
    balanceBefore: params.balanceBefore,
    balanceAfter: params.balanceAfter,
    note: params.note ?? null,
    detailLog: params.detailLog ?? null,
    runId: params.runId ?? null,
    createdAt: nowIso(),
  };
  insertBalanceTransaction(tx);
  return tx;
}
