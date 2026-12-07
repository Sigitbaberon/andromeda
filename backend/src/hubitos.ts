// Hubitos API client (Connect protocol over HTTPS).
// Base: https://api.hubitos.ai
// Every endpoint URL below is written out in full, never truncated.
// No token is ever sent to the browser: tokens live only in the server-side
// SQLite database (encrypted) and in Authorization headers to Hubitos.
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { RESULT_DIR, decryptSecret, encryptSecret, getAccountRow, upsertAccount } from "./db.js";
import type { BillingSummary, BillingSummaryParsed, ReferralSignupBatch, ReferralSummary, VideoToolQuote, VideoToolResult } from "./types.js";

export const HUBITOS_BASE = "https://api.hubitos.ai";

// AuthService — full endpoint URLs
export const AUTH_START_EMAIL_REGISTRATION_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/StartEmailRegistration";
export const AUTH_VERIFY_EMAIL_REGISTRATION_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/VerifyEmailRegistration";
export const AUTH_REGISTER_WITH_EMAIL_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/RegisterWithEmail";
export const AUTH_LOGIN_WITH_EMAIL_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/LoginWithEmail";
export const AUTH_LOGOUT_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/Logout";
export const AUTH_REFRESH_TOKEN_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/RefreshToken";
export const AUTH_ME_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/Me";
export const AUTH_LIST_OAUTH_PROVIDERS_URL = "https://api.hubitos.ai/hubitos.api.v1.AuthService/ListOAuthProviders";
// BillingService — full endpoint URL
export const BILLING_GET_BILLING_SUMMARY_URL = "https://api.hubitos.ai/hubitos.api.v1.BillingService/GetBillingSummary";
// DriveService — full endpoint URLs
export const DRIVE_PRESIGN_UPLOAD_URL = "https://api.hubitos.ai/hubitos.api.v1.DriveService/PresignUpload";
export const DRIVE_COMMIT_UPLOAD_URL = "https://api.hubitos.ai/hubitos.api.v1.DriveService/CommitUpload";
// VideoStudioService — full endpoint URL
export const VIDEO_STUDIO_SAVE_PRESENTER_PROFILE_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoStudioService/SavePresenterProfile";
// VideoToolService — full endpoint URLs
export const VIDEO_TOOL_QUOTE_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/QuoteVideoTool";
export const VIDEO_TOOL_START_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/StartVideoTool";
export const VIDEO_TOOL_GET_URL = "https://api.hubitos.ai/hubitos.api.v1.VideoToolService/GetVideoTool";
// ReferralService — full endpoint URLs
export const REFERRAL_GET_REFERRAL_SUMMARY_URL = "https://api.hubitos.ai/hubitos.api.v1.ReferralService/GetReferralSummary";
export const REFERRAL_CAPTURE_REFERRAL_URL = "https://api.hubitos.ai/hubitos.api.v1.ReferralService/CaptureReferral";

export const VIDEO_TOOL_KIND_SWAP_PERSON = "VIDEO_TOOL_KIND_SWAP_PERSON";

const HUBITOS_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  Accept: "*/*",
  "Accept-Language": "id-ID,en-ID;q=0.9",
  Origin: "https://app.hubitos.ai",
  Referer: "https://app.hubitos.ai/",
  "connect-protocol-version": "1",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-site",
  "User-Agent": "Mozilla/5.0 (Android 15; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0",
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class HubitosError extends Error {
  status: number;
  body: string;
  constructor(message: string, status = 0, body = "") {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function pickToken(data: Record<string, unknown>): {
  accessToken: string | null;
  refreshToken: string | null;
  deviceToken: string | null;
} {
  const candidates: Record<string, unknown>[] = [data];
  for (const key of ["token", "tokens", "auth", "session", "data", "result"]) {
    const val = data[key];
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>;
      candidates.push(rec);
      for (const subKey of ["token", "tokens", "auth", "session"]) {
        const sub = rec[subKey];
        if (sub && typeof sub === "object" && !Array.isArray(sub)) {
          candidates.push(sub as Record<string, unknown>);
        }
      }
    }
  }

  let accessToken: string | null = null;
  let refreshToken: string | null = null;
  let deviceToken: string | null = null;

  for (const obj of candidates) {
    if (!accessToken) {
      const v = obj.accessToken ?? obj.access_token ?? obj.jwt ?? obj.idToken;
      if (typeof v === "string" && v.trim()) accessToken = v.trim();
    }
    if (!refreshToken) {
      const v = obj.refreshToken ?? obj.refresh_token;
      if (typeof v === "string" && v.trim()) refreshToken = v.trim();
    }
    if (!deviceToken) {
      const v = obj.deviceToken ?? obj.device_token;
      if (typeof v === "string" && v.trim()) deviceToken = v.trim();
    }
  }
  return { accessToken, refreshToken, deviceToken };
}

function findDeepString(obj: unknown, keys: string[]): string | null {
  if (typeof obj !== "object" || obj === null) return null;
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  for (const v of Object.values(rec)) {
    const found = findDeepString(v, keys);
    if (found) return found;
  }
  return null;
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return null;
}

const IGNORED_BILLING_SECTIONS = new Set([
  "signIn",
  "sign_in",
  "meters",
  "limits",
  "creditPackEligibility",
  "credit_pack_eligibility",
  "socialAccountLimits",
  "social_account_limits",
  "paymentProviders",
  "payment_providers",
  "subscriptionManagement",
]);

function findDeepNumeric(root: unknown, keys: string[]): { value: number; field: string } | null {
  if (typeof root !== "object" || root === null) return null;
  const queue: unknown[] = [root];
  const visited = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (typeof current !== "object" || current === null || visited.has(current)) continue;
    visited.add(current);

    if (Array.isArray(current)) {
      for (const item of current) queue.push(item);
      continue;
    }

    const rec = current as Record<string, unknown>;
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(rec, k)) {
        const num = toFiniteNumber(rec[k]);
        if (num !== null) return { value: num, field: k };
      }
    }
    for (const [k, v] of Object.entries(rec)) {
      if (IGNORED_BILLING_SECTIONS.has(k)) continue;
      if (typeof v === "object" && v !== null) queue.push(v);
    }
  }
  return null;
}

const BILLING_BALANCE_KEYS = [
  "balanceCredits",
  "balance_credits",
  "availableCredits",
  "available_credits",
  "creditBalance",
  "credit_balance",
  "walletBalance",
  "wallet_balance",
  "totalCredits",
  "total_credits",
  "remainingCredits",
  "remaining_credits",
  "credits",
  "balance",
  "saldo",
];

const BILLING_USED_KEYS = [
  "periodConsumedCredits",
  "period_consumed_credits",
  "creditsUsed",
  "credits_used",
  "usedCredits",
  "used_credits",
  "totalUsed",
  "total_used",
  "spentCredits",
  "spent_credits",
];

export function extractReferralSignupBatches(summary: unknown): ReferralSignupBatch[] {
  if (!summary || typeof summary !== "object") return [];
  const topRec = summary as Record<string, unknown>;
  const batches: ReferralSignupBatch[] = [];

  const collectFromArray = (arr: unknown[], creditClass: string | null) => {
    for (const rawBatch of arr) {
      if (!rawBatch || typeof rawBatch !== "object") continue;
      const b = rawBatch as Record<string, unknown>;
      const source = String(b.source ?? b.grantSource ?? b.kind ?? b.type ?? "").trim();
      if (!source || !source.toLowerCase().includes("referral_signup")) continue;
      const remaining = toFiniteNumber(
        b.remainingCredits ?? b.remaining_credits ?? b.credits ?? b.balance ?? b.amount,
      );
      if (remaining === null) continue;
      const grantedAt =
        typeof b.grantedAt === "string"
          ? b.grantedAt
          : typeof b.granted_at === "string"
            ? b.granted_at
            : typeof b.createdAt === "string"
              ? b.createdAt
              : null;
      batches.push({
        id: String(b.id ?? b.batchId ?? ""),
        source,
        remainingCredits: remaining,
        grantedAt,
        creditClass,
      });
    }
  };

  if (Array.isArray(topRec.balances)) {
    for (const entry of topRec.balances) {
      if (!entry || typeof entry !== "object") continue;
      const bucket = entry as Record<string, unknown>;
      const creditClass = typeof bucket.creditClass === "string" ? bucket.creditClass : null;
      if (Array.isArray(bucket.batches)) {
        collectFromArray(bucket.batches, creditClass);
      }
    }
  }
  if (Array.isArray(topRec.batches)) {
    collectFromArray(topRec.batches, null);
  }
  if (Array.isArray(topRec.creditBatches)) {
    collectFromArray(topRec.creditBatches, null);
  }

  batches.sort((a, b) => {
    const ta = a.grantedAt ? Date.parse(a.grantedAt) || 0 : 0;
    const tb = b.grantedAt ? Date.parse(b.grantedAt) || 0 : 0;
    return tb - ta;
  });
  return batches;
}

export function extractBillingBalance(summary: BillingSummary): BillingSummaryParsed {
  const referralSignupBatches = extractReferralSignupBatches(summary);
  const referralSignupBatchCount = referralSignupBatches.length;
  const referralSignupBatchTotal = Number(
    referralSignupBatches.reduce((sum, b) => sum + b.remainingCredits, 0).toFixed(4),
  );

  const topRec = summary && typeof summary === "object" ? (summary as Record<string, unknown>) : null;
  const withdrawableDirect = topRec
    ? toFiniteNumber(topRec.withdrawableReferralCredits ?? topRec.withdrawable_referral_credits)
    : null;
  const withdrawableDeep =
    withdrawableDirect !== null
      ? withdrawableDirect
      : findDeepNumeric(summary, ["withdrawableReferralCredits", "withdrawable_referral_credits"])?.value ?? null;

  const frozenDirect = topRec
    ? toFiniteNumber(topRec.rewardFrozenCredits ?? topRec.reward_frozen_credits)
    : null;
  const frozenDeep =
    frozenDirect !== null
      ? frozenDirect
      : findDeepNumeric(summary, ["rewardFrozenCredits", "reward_frozen_credits"])?.value ?? null;

  const foundUsed = findDeepNumeric(summary, BILLING_USED_KEYS);
  const creditsUsed = foundUsed ? foundUsed.value : null;

  if (topRec) {
    for (const k of BILLING_BALANCE_KEYS) {
      if (Object.prototype.hasOwnProperty.call(topRec, k)) {
        const num = toFiniteNumber(topRec[k]);
        if (num !== null) {
          return {
            balance: num,
            withdrawableReferralCredits: withdrawableDeep,
            rewardFrozenCredits: frozenDeep,
            creditsUsed,
            matchedField: k,
            referralSignupBatchCount,
            referralSignupBatchTotal,
            referralSignupBatches,
          };
        }
      }
    }

    if (Array.isArray(topRec.balances)) {
      let sum = 0;
      let hasAny = false;
      for (const entry of topRec.balances) {
        if (entry && typeof entry === "object") {
          const item = entry as Record<string, unknown>;
          const rem = toFiniteNumber(item.remainingCredits ?? item.balance ?? item.credits);
          if (rem !== null) {
            sum += rem;
            hasAny = true;
          }
        }
      }
      if (hasAny) {
        return {
          balance: Number(sum.toFixed(4)),
          withdrawableReferralCredits: withdrawableDeep,
          rewardFrozenCredits: frozenDeep,
          creditsUsed,
          matchedField: "balances[].remainingCredits",
          referralSignupBatchCount,
          referralSignupBatchTotal,
          referralSignupBatches,
        };
      }
    }
  }

  const foundBalance = findDeepNumeric(summary, BILLING_BALANCE_KEYS);
  return {
    balance: foundBalance ? foundBalance.value : null,
    withdrawableReferralCredits: withdrawableDeep,
    rewardFrozenCredits: frozenDeep,
    creditsUsed,
    matchedField: foundBalance ? foundBalance.field : null,
    referralSignupBatchCount,
    referralSignupBatchTotal,
    referralSignupBatches,
  };
}

function quoteCredits(q: VideoToolQuote): number {
  const v = q.totalCredits ?? q.credits ?? q.price;
  return typeof v === "number" ? v : 0;
}

export interface HubitosClientOptions {
  persistTokens?: boolean;
  deviceToken?: string | null;
}

/** Per-account client. Tokens are loaded from / saved to the DB, never exposed. */
export class HubitosClient {
  readonly email: string;
  private readonly persistTokens: boolean;
  private accessToken: string | null = null;
  private refreshTokenValue: string | null = null;
  private deviceTokenValue: string | null = null;

  constructor(email: string, opts: HubitosClientOptions = {}) {
    this.email = email.toLowerCase();
    this.persistTokens = opts.persistTokens !== false;

    if (opts.deviceToken && !UUID_RE.test(opts.deviceToken)) {
      this.deviceTokenValue = opts.deviceToken;
    }

    if (this.persistTokens) {
      const row = getAccountRow(this.email);
      if (row?.accessTokenEnc) {
        try { this.accessToken = decryptSecret(row.accessTokenEnc); } catch { this.accessToken = null; }
      }
      if (row?.refreshTokenEnc) {
        try { this.refreshTokenValue = decryptSecret(row.refreshTokenEnc); } catch { this.refreshTokenValue = null; }
      }
      if (!this.deviceTokenValue && row?.deviceTokenEnc) {
        try {
          const decoded = decryptSecret(row.deviceTokenEnc);
          if (decoded && !UUID_RE.test(decoded)) {
            this.deviceTokenValue = decoded;
          }
        } catch {
          this.deviceTokenValue = null;
        }
      }
    }
  }

  getDeviceToken(): string | null {
    return this.deviceTokenValue;
  }

  hasAccessToken(): boolean {
    return Boolean(this.accessToken);
  }

  hasUsableAuth(): boolean {
    return Boolean(this.accessToken || this.refreshTokenValue || this.getStoredPassword());
  }

  private saveTokens(access: string | null, refresh: string | null, device?: string | null): void {
    if (access) this.accessToken = access;
    if (refresh) this.refreshTokenValue = refresh;
    if (device && !UUID_RE.test(device)) this.deviceTokenValue = device;
    if (!this.persistTokens || !getAccountRow(this.email)) return;
    upsertAccount({
      email: this.email,
      accessTokenEnc: access ? encryptSecret(access) : undefined,
      refreshTokenEnc: refresh ? encryptSecret(refresh) : undefined,
      deviceTokenEnc: device && !UUID_RE.test(device) ? encryptSecret(device) : undefined,
    });
  }

  private getStoredPassword(): string | null {
    if (!this.persistTokens) return null;
    const row = getAccountRow(this.email);
    if (!row?.passwordEnc) return null;
    try { return decryptSecret(row.passwordEnc); } catch { return null; }
  }

  /** Obtain a genuine server-issued Hubitos x-device-token JWT if none is cached. */
  async ensureDeviceToken(): Promise<string | null> {
    if (this.deviceTokenValue && !UUID_RE.test(this.deviceTokenValue)) {
      return this.deviceTokenValue;
    }
    try {
      await this.call(AUTH_LIST_OAUTH_PROVIDERS_URL, {}, { auth: false, retry: false, skipEnsureDevice: true });
    } catch {
      /* abaikan jika gagal; request berikutnya tetap lanjut tanpa memalsukan device token */
    }
    return this.deviceTokenValue;
  }

  /** Low-level Connect call. Auto-refreshes on 401/403, falls back to LoginWithEmail. */
  async call(
    url: string,
    body: Record<string, unknown>,
    opts: { auth?: boolean; retry?: boolean; skipEnsureDevice?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const auth = opts.auth !== false;
    if (!this.deviceTokenValue && !opts.skipEnsureDevice && url !== AUTH_LIST_OAUTH_PROVIDERS_URL) {
      await this.ensureDeviceToken();
    }

    if (auth && !this.accessToken) {
      const recovered = (await this.tryRefresh()) || (await this.tryRelogin());
      if (!recovered || !this.accessToken) {
        throw new HubitosError("Sesi Hubitos tidak memiliki token aktif. Silakan masuk ulang.", 401);
      }
    }

    const headers: Record<string, string> = { ...HUBITOS_HEADERS };
    if (this.deviceTokenValue) headers["x-device-token"] = this.deviceTokenValue;
    if (auth && this.accessToken) headers.authorization = "Bearer " + this.accessToken;

    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const respDeviceToken = res.headers.get("x-device-token");
    if (respDeviceToken && respDeviceToken.trim()) {
      this.saveTokens(null, null, respDeviceToken.trim());
    }

    const text = await res.text();
    let data: Record<string, unknown> = {};
    try { data = text ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && auth && opts.retry !== false) {
        // 1) Try RefreshToken, 2) fall back to LoginWithEmail with stored password.
        if (await this.tryRefresh()) return this.call(url, body, { auth, retry: false, skipEnsureDevice: true });
        if (await this.tryRelogin()) return this.call(url, body, { auth, retry: false, skipEnsureDevice: true });
      }
      const msg = (data.message as string) || (data.error as string) || ("Hubitos request failed: " + res.status);
      throw new HubitosError(msg, res.status, text);
    }
    return data;
  }

  async tryRefresh(): Promise<boolean> {
    if (!this.refreshTokenValue) return false;
    try {
      const data = await this.call(AUTH_REFRESH_TOKEN_URL, { refreshToken: this.refreshTokenValue }, { auth: false, retry: false });
      const t = pickToken(data);
      if (!t.accessToken) return false;
      this.saveTokens(t.accessToken, t.refreshToken, t.deviceToken);
      return true;
    } catch { return false; }
  }

  async tryRelogin(): Promise<boolean> {
    const password = this.getStoredPassword();
    if (!password) return false;
    try {
      const data = await this.call(AUTH_LOGIN_WITH_EMAIL_URL, { email: this.email, password }, { auth: false, retry: false });
      const t = pickToken(data);
      if (!t.accessToken) return false;
      this.saveTokens(t.accessToken, t.refreshToken, t.deviceToken);
      return true;
    } catch { return false; }
  }

  // -- AuthService -----------------------------------------------------------
  async listOAuthProviders(): Promise<Record<string, unknown>> {
    return this.call(AUTH_LIST_OAUTH_PROVIDERS_URL, {}, { auth: false, skipEnsureDevice: true });
  }
  async startEmailRegistration(email: string): Promise<Record<string, unknown>> {
    return this.call(AUTH_START_EMAIL_REGISTRATION_URL, { email }, { auth: false });
  }
  async verifyEmailRegistration(email: string, code: string): Promise<Record<string, unknown>> {
    return this.call(AUTH_VERIFY_EMAIL_REGISTRATION_URL, { email, code }, { auth: false });
  }
  async registerWithEmail(
    email: string,
    password: string,
    ticket: string,
    displayName: string,
    referralContextToken?: string | null,
  ): Promise<{
    accessToken: string | null;
    refreshToken: string | null;
    deviceToken: string | null;
    displayName: string | null;
    data: Record<string, unknown>;
  }> {
    const payload: Record<string, unknown> = {
      registrationTicket: ticket,
      password,
      displayName,
    };
    if (referralContextToken) {
      payload.referralContextToken = referralContextToken;
    }
    const data = await this.call(AUTH_REGISTER_WITH_EMAIL_URL, payload, { auth: false });
    let t = pickToken(data);
    if (t.accessToken) {
      this.accessToken = t.accessToken;
      if (t.refreshToken) this.refreshTokenValue = t.refreshToken;
      if (t.deviceToken) this.deviceTokenValue = t.deviceToken;
      if (this.persistTokens && getAccountRow(this.email)) {
        this.saveTokens(t.accessToken, t.refreshToken, t.deviceToken);
      }
    } else if (this.persistTokens) {
      try {
        const loggedIn = await this.call(AUTH_LOGIN_WITH_EMAIL_URL, { email, password }, { auth: false, retry: false });
        t = pickToken(loggedIn);
        if (t.accessToken) {
          this.accessToken = t.accessToken;
          if (t.refreshToken) this.refreshTokenValue = t.refreshToken;
          if (t.deviceToken) this.deviceTokenValue = t.deviceToken;
        }
      } catch {
        /* biarkan caller menangani jika login pasca-registrasi juga belum mengembalikan token */
      }
    }
    const userObj = (data.user && typeof data.user === "object" ? data.user : null) as Record<string, unknown> | null;
    const resolvedName = typeof userObj?.displayName === "string" && userObj.displayName.trim() ? userObj.displayName.trim() : displayName;
    return { ...t, deviceToken: t.deviceToken ?? this.deviceTokenValue, displayName: resolvedName, data };
  }
  async loginWithEmail(
    email: string,
    password: string,
  ): Promise<{
    accessToken: string | null;
    refreshToken: string | null;
    deviceToken: string | null;
    displayName: string | null;
    data: Record<string, unknown>;
  }> {
    const data = await this.call(AUTH_LOGIN_WITH_EMAIL_URL, { email, password }, { auth: false });
    const t = pickToken(data);
    if (t.accessToken) this.saveTokens(t.accessToken, t.refreshToken, t.deviceToken);
    const userObj = (data.user && typeof data.user === "object" ? data.user : null) as Record<string, unknown> | null;
    const resolvedName = typeof userObj?.displayName === "string" && userObj.displayName.trim() ? userObj.displayName.trim() : null;
    return { ...t, deviceToken: t.deviceToken ?? this.deviceTokenValue, displayName: resolvedName, data };
  }
  async logout(): Promise<void> {
    if (!this.accessToken && !this.deviceTokenValue) return;
    await this.call(AUTH_LOGOUT_URL, {}, { auth: Boolean(this.accessToken), retry: false, skipEnsureDevice: true });
    this.accessToken = null;
    this.refreshTokenValue = null;
  }
  async refreshToken(): Promise<boolean> {
    return this.tryRefresh();
  }
  async me(): Promise<Record<string, unknown>> {
    return this.call(AUTH_ME_URL, {});
  }

  // -- BillingService --------------------------------------------------------
  async getBillingSummary(): Promise<BillingSummary> {
    const data = await this.call(BILLING_GET_BILLING_SUMMARY_URL, {});
    return data as BillingSummary;
  }

  // -- DriveService ----------------------------------------------------------
  async presignUpload(filename: string, contentType: string, size: number): Promise<Record<string, unknown>> {
    return this.call(DRIVE_PRESIGN_UPLOAD_URL, { filename, fileName: filename, contentType, size });
  }
  async commitUpload(uploadId: string, key?: string): Promise<Record<string, unknown>> {
    return this.call(DRIVE_COMMIT_UPLOAD_URL, { uploadId, key });
  }

  /** PUT a local file to a presigned R2 URL, then commit it with Hubitos. */
  async uploadFileToDrive(localPath: string, filename: string, contentType: string, size: number): Promise<Record<string, unknown>> {
    const presign = await this.presignUpload(filename, contentType, size);
    const uploadUrl = (presign.uploadUrl ?? presign.presignedUrl ?? presign.url) as string | undefined;
    const uploadId = (presign.uploadId ?? presign.id ?? presign.key) as string | undefined;
    const key = (presign.key as string | undefined) ?? undefined;
    if (!uploadUrl || !uploadId) throw new HubitosError("PresignUpload did not return an upload URL / id");
    const { readFile } = await import("node:fs/promises");
    const bytes = await readFile(localPath);
    const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": contentType }, body: bytes });
    if (!put.ok) throw new HubitosError("PUT to presigned R2 URL failed: " + put.status, put.status);
    return this.commitUpload(uploadId, key);
  }

  // -- VideoStudioService ----------------------------------------------------
  async savePresenterProfile(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(VIDEO_STUDIO_SAVE_PRESENTER_PROFILE_URL, input);
  }

  // -- VideoToolService ------------------------------------------------------
  async quoteVideoTool(input: Record<string, unknown>): Promise<VideoToolQuote> {
    const data = await this.call(VIDEO_TOOL_QUOTE_URL, input);
    return data as VideoToolQuote;
  }
  async startVideoTool(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(VIDEO_TOOL_START_URL, input);
  }
  async getVideoTool(runId: string): Promise<VideoToolResult> {
    const data = await this.call(VIDEO_TOOL_GET_URL, { runId, id: runId });
    return data as VideoToolResult;
  }

  /**
   * Full swap-person run: quote -> balance check -> start -> poll.
   * Balance check rejects before Start when balance < quote.
   * Polls GetVideoTool every 10s, max 20 minutes (120 polls).
   * On success downloads the result to hasil_output/hasil_<run_id>.mp4
   * and returns its absolute path.
   */
  async runSwapPerson(input: {
    videoFileId?: string | null;
    imageFileId?: string | null;
    presenterProfileId?: string | null;
    [key: string]: unknown;
  }, onProgress?: (p: number, status: string) => void): Promise<{ runId: string; resultPath: string; costCredits: number }> {
    const quoteInput: Record<string, unknown> = { kind: VIDEO_TOOL_KIND_SWAP_PERSON };
    for (const [k, v] of Object.entries(input)) if (v !== null && v !== undefined) quoteInput[k] = v;
    const quote = await this.quoteVideoTool(quoteInput);
    const cost = quoteCredits(quote);
    const billing = await this.getBillingSummary();
    const { balance } = extractBillingBalance(billing);
    if (balance !== null && cost > 0 && balance < cost) {
      throw new HubitosError("Saldo tidak cukup: saldo " + balance + ", dibutuhkan " + cost + " kredit.");
    }
    const started = await this.startVideoTool(quoteInput);
    const runId = (started.runId ?? started.id ?? started.toolRunId) as string | undefined;
    if (!runId) throw new HubitosError("StartVideoTool did not return a run id");
    const resultPath = await this.pollUntilDone(runId, onProgress);
    return { runId, resultPath, costCredits: cost };
  }

  async pollUntilDone(runId: string, onProgress?: (p: number, status: string) => void): Promise<string> {
    const maxPolls = 120; // 120 x 10s = 20 minutes
    for (let i = 0; i < maxPolls; i++) {
      const res = await this.getVideoTool(runId);
      const status = String(res.status ?? res.state ?? "").toLowerCase();
      const progress = typeof res.progress === "number" ? res.progress : 0;
      if (onProgress) onProgress(progress, status);
      if (status.includes("success") || status.includes("complete") || status.includes("done")) {
        const url = (res.resultUrl ?? res.videoUrl ?? res.downloadUrl ?? res.outputUrl) as string | undefined;
        if (!url) throw new HubitosError("Video selesai tetapi Hubitos tidak mengembalikan URL hasil");
        return this.downloadResult(runId, url);
      }
      if (status.includes("fail") || status.includes("error") || status.includes("cancel")) {
        throw new HubitosError((res.error as string) || (res.message as string) || "VideoTool gagal: " + status);
      }
      await new Promise((r) => setTimeout(r, 10_000));
    }
    throw new HubitosError("VideoTool timeout setelah 20 menit polling");
  }

  async downloadResult(runId: string, url: string): Promise<string> {
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new HubitosError("Gagal mengunduh hasil video: " + res.status, res.status);
    const outPath = join(RESULT_DIR, "hasil_" + runId + ".mp4");
    const stream = createWriteStream(outPath);
    await pipeline(res.body as unknown as NodeJS.ReadableStream, stream);
    return outPath;
  }

  // -- ReferralService -------------------------------------------------------
  async captureReferral(code: string): Promise<{ contextToken: string | null; data: Record<string, unknown> }> {
    const data = await this.call(REFERRAL_CAPTURE_REFERRAL_URL, { code }, { auth: false });
    const contextToken = findDeepString(data, ["referralContextToken", "contextToken", "referral_context_token", "context_token", "token"]);
    return { contextToken, data };
  }

  async getReferralSummary(): Promise<ReferralSummary> {
    const data = await this.call(REFERRAL_GET_REFERRAL_SUMMARY_URL, {});
    const d = data as Record<string, unknown>;
    const inner = (d.data && typeof d.data === "object" ? d.data : {}) as Record<string, unknown>;
    const summary = ((inner.summary ?? d.summary ?? inner.referral ?? d.referral ?? {}) as Record<string, unknown>);
    const pick = (k: string): unknown => summary[k] ?? inner[k] ?? d[k] ?? null;
    const referralCode =
      (summary.code as string | undefined) ??
      (summary.referralCode as string | undefined) ??
      (d.referralCode as string | undefined) ??
      (d.code as string | undefined) ??
      findDeepString(data, ["code", "referralCode", "referral_code"]) ??
      null;
    const rawLink = (pick("inviteLink") ?? pick("inviteUrl") ?? pick("referralLink")) as string | null;
    const inviteLink = rawLink || (referralCode ? `https://app.hubitos.ai/?ref=${encodeURIComponent(referralCode)}` : null);
    return {
      accountEmail: this.email,
      referralCode,
      inviteLink,
      promoBalance: toFiniteNumber(pick("promoBalance")) ?? null,
      totalEarned: toFiniteNumber(pick("totalEarned")) ?? null,
      activeInvitations: toFiniteNumber(pick("activeInvitations")) ?? null,
      raw: data,
    };
  }
}
