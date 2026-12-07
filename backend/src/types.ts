// Shared types for the Motion Control backend.
// Tokens and passwords are NEVER included in API responses. The public
// shapes below are the only shapes the frontend ever receives.

export type JobStatus = "queued" | "running" | "success" | "failed";
export type UploadKind = "video" | "image";
export type ReferralRunStatus = "running" | "success" | "partial" | "failed";
export type BalanceTransactionKind = "referral_auto" | "manual_add" | "billing_sync";

export interface ReferralSignupBatch {
  id: string;
  source: string;
  remainingCredits: number;
  grantedAt: string | null;
  creditClass: string | null;
}

export interface BillingSummaryParsed {
  balance: number | null;
  withdrawableReferralCredits: number | null;
  rewardFrozenCredits: number | null;
  creditsUsed: number | null;
  matchedField: string | null;
  referralSignupBatchCount: number;
  referralSignupBatchTotal: number;
  referralSignupBatches: ReferralSignupBatch[];
}

export interface Account {
  email: string;
  displayName: string | null;
  balance: number | null;
  referralCode: string | null;
  inviteLink: string | null;
  isActive: boolean;
  isOwner: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

/** Internal row — includes encrypted credentials and tokens. Never serialise. */
export interface AccountRow {
  email: string;
  passwordEnc: string;
  accessTokenEnc: string | null;
  refreshTokenEnc: string | null;
  deviceTokenEnc: string | null;
  displayName: string | null;
  balance: number | null;
  referralCode: string | null;
  inviteLink: string | null;
  isActive: number;
  isOwner: number;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface WebSession {
  id: string;
  accountEmail: string;
  createdAt: string;
  expiresAt: string;
}

export interface Job {
  id: string;
  accountEmail: string;
  filename: string;
  kind: string;
  status: JobStatus;
  progress: number;
  quoteCredits: number | null;
  costCredits: number | null;
  runId: string | null;
  resultPath: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface JobRow {
  id: string;
  accountEmail: string;
  filename: string;
  kind: string;
  status: string;
  progress: number;
  quoteCredits: number | null;
  costCredits: number | null;
  runId: string | null;
  resultPath: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export interface Character {
  id: string;
  accountEmail: string | null;
  name: string;
  photoPath: string;
  createdAt: string;
}

export interface Upload {
  id: string;
  accountEmail: string;
  kind: UploadKind;
  filename: string;
  originalName: string;
  path: string;
  size: number;
  mime: string;
  createdAt: string;
}

export interface BillingSnapshot {
  id: number;
  accountEmail: string;
  balance: number | null;
  creditsUsed: number | null;
  rawJson: string | null;
  snapshotAt: string;
}

export interface AdminSession {
  id: string;
  createdAt: string;
  expiresAt: string;
  lastIp: string | null;
}

export interface AdminLog {
  id: number;
  action: string;
  target: string | null;
  detail: string | null;
  ip: string | null;
  createdAt: string;
}

export interface ReferralSummary {
  accountEmail: string;
  referralCode: string | null;
  inviteLink: string | null;
  promoBalance: number | null;
  totalEarned: number | null;
  activeInvitations: number | null;
  raw: unknown;
}

export interface ReferralRunItem {
  index: number;
  email: string;
  displayName: string;
  status: "pending" | "running" | "success" | "failed";
  otpReceived: boolean;
  error?: string;
}

export interface ReferralRun {
  id: string;
  accountEmail: string;
  referralCode: string;
  inviteLink: string | null;
  requestedCount: number;
  nominalPerAccount: number;
  successCount: number;
  failedCount: number;
  calculatedBonus: number;
  status: ReferralRunStatus;
  logs: string[];
  items: ReferralRunItem[];
  error: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export type BillingSyncStatus = "ok" | "empty" | "error";

export interface BalanceTransaction {
  id: string;
  accountEmail: string;
  kind: BalanceTransactionKind;
  amount: number;
  successCount: number | null;
  nominalPerAccount: number | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  note: string | null;
  detailLog: string | null;
  runId: string | null;
  createdAt: string;
}

/** Hubitos billing summary (subset we use). */
export interface BillingSummary {
  balance?: number;
  credits?: number;
  creditsUsed?: number;
  totalUsed?: number;
  [key: string]: unknown;
}

export interface VideoToolQuote {
  credits?: number;
  totalCredits?: number;
  price?: number;
  [key: string]: unknown;
}

export interface VideoToolResult {
  status?: string;
  state?: string;
  progress?: number;
  resultUrl?: string;
  videoUrl?: string;
  downloadUrl?: string;
  outputUrl?: string;
  error?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ApiError {
  error: string;
}

export function toPublicAccount(row: AccountRow): Account {
  return {
    email: row.email,
    displayName: row.displayName,
    balance: row.balance,
    referralCode: row.referralCode ?? null,
    inviteLink: row.inviteLink ?? null,
    isActive: row.isActive === 1,
    isOwner: row.isOwner === 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastLoginAt: row.lastLoginAt,
  };
}

export function toPublicJob(row: JobRow): Job {
  return {
    id: row.id,
    accountEmail: row.accountEmail,
    filename: row.filename,
    kind: row.kind,
    status: row.status as JobStatus,
    progress: row.progress,
    quoteCredits: row.quoteCredits,
    costCredits: row.costCredits,
    runId: row.runId,
    resultPath: row.resultPath,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    finishedAt: row.finishedAt,
  };
}
