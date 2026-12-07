// Mail.tm API client (https://api.mail.tm).
// Used solely on the server for temporary email registration and OTP extraction.
// Mail.tm passwords and bearer tokens are kept strictly in server memory during
// the registration run and are NEVER persisted in logs or returned to the browser.
import { randomBytes } from "node:crypto";

export const MAILTM_BASE = "https://api.mail.tm";
export const MAILTM_DOMAINS_URL = "https://api.mail.tm/domains";
export const MAILTM_ACCOUNTS_URL = "https://api.mail.tm/accounts";
export const MAILTM_TOKEN_URL = "https://api.mail.tm/token";
export const MAILTM_MESSAGES_URL = "https://api.mail.tm/messages";

export interface MailTmDomain {
  id: string;
  domain: string;
  isActive?: boolean;
  isPrivate?: boolean;
}

export interface MailTmMessageSummary {
  id: string;
  from?: { address?: string; name?: string };
  subject?: string;
  intro?: string;
  createdAt?: string;
}

export interface MailTmMessageDetail extends MailTmMessageSummary {
  text?: string;
  html?: string[] | string;
}

export class MailTmError extends Error {
  status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

function extractMembers<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (Array.isArray(rec["hydra:member"])) return rec["hydra:member"] as T[];
    if (Array.isArray(rec.member)) return rec.member as T[];
    if (Array.isArray(rec.items)) return rec.items as T[];
  }
  return [];
}

function randomAlphaNum(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Generate an alphanumeric-only password (12 chars: upper + lower + digit) for Mail.tm. */
export function generateMailTmPassword(length = 12): string {
  const safeLen = Math.max(10, Math.min(14, length));
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const all = lower + upper + digits;
  const bytes = randomBytes(safeLen);
  const chars: string[] = [
    lower[bytes[0] % lower.length],
    upper[bytes[1] % upper.length],
    digits[bytes[2] % digits.length],
  ];
  for (let i = 3; i < safeLen; i++) {
    chars.push(all[bytes[i] % all.length]);
  }
  const shuffleBytes = randomBytes(chars.length);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleBytes[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

/** Generate a high-entropy random password per Hubitos account (never hardcoded). */
export function generateRandomPassword(length = 16): string {
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const digits = "23456789";
  const symbols = "!@#$%^&*";
  const all = lower + upper + digits + symbols;
  const bytes = randomBytes(length);
  const chars: string[] = [
    lower[bytes[0] % lower.length],
    upper[bytes[1] % upper.length],
    digits[bytes[2] % digits.length],
    symbols[bytes[3] % symbols.length],
  ];
  for (let i = 4; i < length; i++) {
    chars.push(all[bytes[i] % all.length]);
  }
  // Fisher-Yates shuffle using randomBytes
  const shuffleBytes = randomBytes(chars.length);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = shuffleBytes[i] % (i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join("");
}

/** Generate a unique random display name (or sanitized prefix + random suffix). */
export function generateBonusDisplayName(prefix?: string): string {
  const cleanPrefix = (prefix ?? "")
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .trim()
    .slice(0, 18);
  const suffix = randomAlphaNum(6);
  return cleanPrefix ? `${cleanPrefix}-${suffix}` : `Member-${suffix}`;
}

function parseJsonSafe(text: string): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function formatMailTmHttpError(action: string, status: number, text: string): string {
  const data = parseJsonSafe(text);
  const detail =
    (data["hydra:description"] as string | undefined) ??
    (data.detail as string | undefined) ??
    (data.message as string | undefined) ??
    (data.error as string | undefined) ??
    (text ? text.slice(0, 220) : "");
  const suffix = detail ? ` — ${detail}` : "";
  return `${action} (HTTP ${status})${suffix}`;
}

function parseRetryAfterMs(res: Response, attempt: number): number {
  const raw = res.headers.get("retry-after");
  if (raw) {
    const sec = Number(raw.trim());
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(15_000, Math.max(1_500, Math.round(sec * 1_000)));
    }
  }
  const base = 2_500 * Math.pow(2, attempt); // 2.5s, 5s, 10s
  const jitter = randomBytes(1)[0] * 3; // 0..765ms
  return Math.min(15_000, base + jitter);
}

async function fetchMailTmWithRetry(
  url: string,
  init: RequestInit,
  opts: { action: string; maxRetries?: number; onLog?: (msg: string) => void },
): Promise<{ res: Response; text: string }> {
  const maxRetries = opts.maxRetries ?? 3;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, init);
    const text = await res.text();
    if (res.status === 429 && attempt < maxRetries) {
      const waitMs = parseRetryAfterMs(res, attempt);
      const errDetail = formatMailTmHttpError(opts.action, res.status, text);
      opts.onLog?.(`${errDetail}. Retry ke-${attempt + 1}/${maxRetries} setelah ${(waitMs / 1000).toFixed(1)} dtk…`);
      await sleep(waitMs);
      continue;
    }
    return { res, text };
  }
  throw new MailTmError(`${opts.action} gagal setelah ${maxRetries} kali percobaan ulang (429)`, 429);
}

export async function getMailTmDomains(onLog?: (msg: string) => void): Promise<MailTmDomain[]> {
  const { res, text } = await fetchMailTmWithRetry(
    MAILTM_DOMAINS_URL,
    { method: "GET", headers: { Accept: "application/json" } },
    { action: "Gagal mengambil domain Mail.tm", onLog },
  );
  if (!res.ok) {
    throw new MailTmError(formatMailTmHttpError("Gagal mengambil domain Mail.tm", res.status, text), res.status);
  }
  let parsed: unknown = {};
  try {
    parsed = text ? (JSON.parse(text) as unknown) : {};
  } catch {
    parsed = {};
  }
  return extractMembers<MailTmDomain>(parsed).filter(
    (d) => typeof d.domain === "string" && d.isActive !== false && d.isPrivate !== true,
  );
}

export async function createMailTmAccount(
  address: string,
  password: string,
  onLog?: (msg: string) => void,
): Promise<{ id: string; address: string }> {
  const cleanAddress = address.trim().toLowerCase();
  const { res, text } = await fetchMailTmWithRetry(
    MAILTM_ACCOUNTS_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ address: cleanAddress, password }),
    },
    { action: "Gagal membuat akun Mail.tm", maxRetries: 3, onLog },
  );
  const data = parseJsonSafe(text);
  if (!res.ok) {
    throw new MailTmError(formatMailTmHttpError("Gagal membuat akun Mail.tm", res.status, text), res.status);
  }
  return {
    id: String(data.id ?? ""),
    address: String(data.address ?? cleanAddress).trim().toLowerCase(),
  };
}

export async function getMailTmToken(
  address: string,
  password: string,
  onLog?: (msg: string) => void,
): Promise<string> {
  const cleanAddress = address.trim().toLowerCase();
  const maxCredRetries = 2;
  for (let attempt = 0; attempt <= maxCredRetries; attempt++) {
    const { res, text } = await fetchMailTmWithRetry(
      MAILTM_TOKEN_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ address: cleanAddress, password }),
      },
      { action: "Gagal mengambil token Mail.tm", maxRetries: 3, onLog },
    );
    const data = parseJsonSafe(text);
    if (res.ok && typeof data.token === "string" && data.token) {
      return data.token;
    }
    const errText = formatMailTmHttpError("Gagal mengambil token Mail.tm", res.status, text);
    if (res.status === 401 && attempt < maxCredRetries) {
      onLog?.(`${errText}. Menunggu sinkronisasi akun Mail.tm lalu coba lagi…`);
      await sleep(700);
      continue;
    }
    throw new MailTmError(errText, res.status);
  }
  throw new MailTmError("Gagal mengambil token Mail.tm", 401);
}

export async function listMailTmMessages(token: string): Promise<MailTmMessageSummary[]> {
  const { res, text } = await fetchMailTmWithRetry(
    MAILTM_MESSAGES_URL,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    },
    { action: "Gagal membaca pesan Mail.tm", maxRetries: 2 },
  );
  if (!res.ok) {
    throw new MailTmError(formatMailTmHttpError("Gagal membaca pesan Mail.tm", res.status, text), res.status);
  }
  let parsed: unknown = {};
  try {
    parsed = text ? (JSON.parse(text) as unknown) : {};
  } catch {
    parsed = {};
  }
  return extractMembers<MailTmMessageSummary>(parsed);
}

export async function getMailTmMessage(token: string, id: string): Promise<MailTmMessageDetail> {
  const url = `${MAILTM_MESSAGES_URL}/${encodeURIComponent(id)}`;
  const { res, text } = await fetchMailTmWithRetry(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    },
    { action: "Gagal mengambil detail pesan Mail.tm", maxRetries: 2 },
  );
  if (!res.ok) {
    throw new MailTmError(formatMailTmHttpError("Gagal mengambil detail pesan Mail.tm", res.status, text), res.status);
  }
  try {
    return JSON.parse(text) as MailTmMessageDetail;
  } catch {
    throw new MailTmError("Format pesan Mail.tm tidak valid");
  }
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract a 4-8 digit OTP code from Mail.tm text/html message bodies. */
export function extractOtpCode(textBody?: string, htmlBody?: string[] | string): string | null {
  const htmlStr = Array.isArray(htmlBody) ? htmlBody.join("\n") : (htmlBody ?? "");
  const candidates = [textBody ?? "", stripHtml(htmlStr)].filter(Boolean);

  for (const source of candidates) {
    const keywordMatch = source.match(
      /(?:otp|kode|code|verifikasi|verification|pin)[^0-9]{0,40}\b(\d{4,8})\b/i,
    );
    if (keywordMatch?.[1]) return keywordMatch[1];
  }

  for (const source of candidates) {
    const sixDigit = source.match(/\b(\d{6})\b/);
    if (sixDigit?.[1]) return sixDigit[1];
  }

  for (const source of candidates) {
    const allMatches = source.match(/\b\d{4,8}\b/g);
    if (allMatches && allMatches.length > 0) {
      const nonYear = allMatches.find((m) => !/^20[2-3]\d$/.test(m));
      return nonYear ?? allMatches[0];
    }
  }

  return null;
}

export async function provisionTempInbox(opts?: { onLog?: (msg: string) => void }): Promise<{
  address: string;
  password: string;
  token: string;
  domain: string;
}> {
  const domains = await getMailTmDomains(opts?.onLog);
  if (domains.length === 0) {
    throw new MailTmError("Tidak ada domain aktif Mail.tm yang tersedia");
  }
  const chosen = domains[0].domain.trim().toLowerCase();
  const localPart = `mc.${randomAlphaNum(10)}`;
  const address = `${localPart}@${chosen}`;
  const password = generateMailTmPassword(12);

  const created = await createMailTmAccount(address, password, opts?.onLog);
  // Jeda 600ms setelah POST /accounts sebelum POST /token agar akun siap di server Mail.tm
  await sleep(600);

  const token = await getMailTmToken(created.address, password, opts?.onLog);
  return { address: created.address, password, token, domain: chosen };
}

export async function pollForOtp(
  token: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<{ code: string; messageId: string; subject: string }> {
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const intervalMs = opts.intervalMs ?? 3_000;
  const deadline = Date.now() + timeoutMs;
  const seenIds = new Set<string>();

  while (Date.now() < deadline) {
    const messages = await listMailTmMessages(token);
    for (const msg of messages) {
      if (!msg.id || seenIds.has(msg.id)) continue;
      const detail = await getMailTmMessage(token, msg.id);
      const otp = extractOtpCode(detail.text, detail.html);
      if (otp) {
        return {
          code: otp,
          messageId: msg.id,
          subject: detail.subject ?? msg.subject ?? "",
        };
      }
      seenIds.add(msg.id);
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(intervalMs, remaining));
  }

  throw new MailTmError("Timeout menunggu kode OTP di inbox Mail.tm");
}
