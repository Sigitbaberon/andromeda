// Orchestrates post-registration referral code retrieval, Mail.tm bonus account
// registration with OTP polling, and real Hubitos GetBillingSummary synchronization.
// Never fabricates or locally mints Hubitos credits.
import {
  getAccountRow,
  insertBillingSnapshot,
  insertReferralRun,
  latestBillingSnapshot,
  newId,
  nowIso,
  recordBillingHistoryEntry,
  setAccountBalance,
  setAccountReferralInfo,
  updateReferralRun,
} from "./db.js";
import { HubitosClient, HubitosError, extractBillingBalance } from "./hubitos.js";
import {
  MailTmError,
  generateBonusDisplayName,
  generateRandomPassword,
  pollForOtp,
  provisionTempInbox,
} from "./mailtm.js";
import type {
  BillingSyncStatus,
  ReferralRun,
  ReferralRunItem,
  ReferralSignupBatch,
  ReferralSummary,
} from "./types.js";

export const REFERRAL_BONUS_PER_ACCOUNT = 100;

function findNestedTicket(obj: unknown): string | null {
  if (typeof obj !== "object" || obj === null) return null;
  const rec = obj as Record<string, unknown>;
  for (const k of ["registrationTicket", "registration_ticket", "ticket"]) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  for (const v of Object.values(rec)) {
    const found = findNestedTicket(v);
    if (found) return found;
  }
  return null;
}

function errorMessage(err: unknown): string {
  if (err instanceof HubitosError || err instanceof MailTmError || err instanceof Error) {
    return err.message;
  }
  return "Terjadi kesalahan yang tidak diketahui";
}

function parseSnapshotRaw(rawJson: string | null | undefined): Record<string, unknown> | null {
  if (!rawJson) return null;
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function syncAccountReferralAndBilling(
  email: string,
  opts?: { recordSyncIfChanged?: boolean; syncReason?: string },
): Promise<{
  referral: ReferralSummary | null;
  referralError: string | null;
  balance: number | null;
  withdrawableReferralCredits: number | null;
  rewardFrozenCredits: number | null;
  creditsUsed: number | null;
  matchedField: string | null;
  referralSignupBatchCount: number;
  referralSignupBatchTotal: number;
  referralSignupBatches: ReferralSignupBatch[];
  billingStatus: BillingSyncStatus;
  billingError: string | null;
}> {
  const prevAccount = getAccountRow(email);
  const prevSnapshot = latestBillingSnapshot(email);
  const prevSnapshotParsed = parseSnapshotRaw(prevSnapshot?.rawJson);
  const prevParsed = prevSnapshotParsed ? extractBillingBalance(prevSnapshotParsed) : null;
  const prevBalance = prevAccount?.balance ?? prevSnapshot?.balance ?? null;

  const client = new HubitosClient(email);
  let referral: ReferralSummary | null = null;
  let referralError: string | null = null;
  let balance: number | null = null;
  let withdrawableReferralCredits: number | null = null;
  let rewardFrozenCredits: number | null = null;
  let creditsUsed: number | null = null;
  let matchedField: string | null = null;
  let referralSignupBatchCount = 0;
  let referralSignupBatchTotal = 0;
  let referralSignupBatches: ReferralSignupBatch[] = [];
  let billingStatus: BillingSyncStatus = "empty";
  let billingError: string | null = null;

  try {
    referral = await client.getReferralSummary();
    setAccountReferralInfo(email, referral.referralCode, referral.inviteLink);
  } catch (err) {
    referral = null;
    referralError = errorMessage(err);
  }

  try {
    const billing = await client.getBillingSummary();
    const extracted = extractBillingBalance(billing);
    balance = extracted.balance;
    withdrawableReferralCredits = extracted.withdrawableReferralCredits;
    rewardFrozenCredits = extracted.rewardFrozenCredits;
    creditsUsed = extracted.creditsUsed;
    matchedField = extracted.matchedField;
    referralSignupBatchCount = extracted.referralSignupBatchCount;
    referralSignupBatchTotal = extracted.referralSignupBatchTotal;
    referralSignupBatches = extracted.referralSignupBatches;

    if (balance !== null) {
      billingStatus = "ok";
      setAccountBalance(email, balance);
    } else {
      billingStatus = "empty";
      setAccountBalance(email, null);
      const keys = Object.keys(billing ?? {});
      billingError =
        keys.length === 0
          ? "GetBillingSummary mengembalikan respons kosong (tidak ada data saldo)."
          : `Respons GetBillingSummary tidak memuat field saldo yang dikenali (field tersedia: ${keys.slice(0, 8).join(", ")}).`;
    }
    insertBillingSnapshot(email, balance, creditsUsed, billing);

    if (opts?.recordSyncIfChanged && billingStatus === "ok" && balance !== null) {
      const balanceChanged = prevBalance === null || prevBalance !== balance;
      const batchChanged =
        prevParsed !== null &&
        (prevParsed.referralSignupBatchCount !== referralSignupBatchCount ||
          prevParsed.referralSignupBatchTotal !== referralSignupBatchTotal);
      const withdrawableChanged =
        prevParsed !== null &&
        prevParsed.withdrawableReferralCredits !== withdrawableReferralCredits;

      if (balanceChanged || batchChanged || withdrawableChanged) {
        const delta = prevBalance !== null ? Number((balance - prevBalance).toFixed(4)) : 0;
        const ts = nowIso();
        const detailLog = [
          `[${ts}] ${opts.syncReason ?? "Sinkronisasi GetBillingSummary Hubitos"} untuk ${email}`,
          `balanceCredits: ${prevBalance ?? "—"} → ${balance} kredit (perubahan: ${delta >= 0 ? "+" : ""}${delta})`,
          `withdrawableReferralCredits: ${withdrawableReferralCredits ?? "—"} kredit`,
          `Batch referral_signup: ${referralSignupBatchCount} batch (total sisa ${referralSignupBatchTotal} kredit)`,
          creditsUsed !== null ? `periodConsumedCredits: ${creditsUsed} kredit` : "",
        ]
          .filter(Boolean)
          .join("\n");

        recordBillingHistoryEntry({
          accountEmail: email,
          kind: "billing_sync",
          amount: delta,
          balanceBefore: prevBalance,
          balanceAfter: balance,
          note:
            prevBalance === null
              ? `Sinkronisasi awal GetBillingSummary (${balance} kredit • ${referralSignupBatchCount} batch referral_signup)`
              : `Sinkronisasi GetBillingSummary (${prevBalance} → ${balance} kredit • ${referralSignupBatchCount} batch referral_signup)`,
          detailLog,
        });
      }
    }
  } catch (err) {
    billingStatus = "error";
    setAccountBalance(email, null);
    billingError = `GetBillingSummary gagal: ${errorMessage(err)}`;
  }

  return {
    referral,
    referralError,
    balance,
    withdrawableReferralCredits,
    rewardFrozenCredits,
    creditsUsed,
    matchedField,
    referralSignupBatchCount,
    referralSignupBatchTotal,
    referralSignupBatches,
    billingStatus,
    billingError,
  };
}

async function executeReferralBonusRun(
  runId: string,
  params: {
    accountEmail: string;
    referralCode: string;
    inviteLink: string | null;
    bonusCount: number;
    displayNamePrefix?: string;
  },
): Promise<void> {
  const logs: string[] = [
    `[${nowIso()}] Memulai proses referral bonus Mail.tm untuk ${params.accountEmail}`,
    `Kode referral: ${params.referralCode}${params.inviteLink ? ` (${params.inviteLink})` : ""}`,
    `Target akun bonus: ${params.bonusCount} • Bonus tetap Hubitos: ${REFERRAL_BONUS_PER_ACCOUNT} kredit/akun`,
  ];
  const items: ReferralRunItem[] = Array.from({ length: params.bonusCount }, (_, i) => ({
    index: i + 1,
    email: "",
    displayName: "",
    status: "pending",
    otpReceived: false,
  }));

  const pushLog = (line: string) => {
    logs.push(line);
    updateReferralRun(runId, { logs, items });
  };

  let successCount = 0;
  let failedCount = 0;

  try {
    const beforeSync = await syncAccountReferralAndBilling(params.accountEmail);
    const beforeBalance = beforeSync.billingStatus === "ok" ? beforeSync.balance : null;
    const beforeBatchIds = new Set(beforeSync.referralSignupBatches.map((b) => b.id).filter(Boolean));
    logs.push(
      `Saldo Hubitos awal (GetBillingSummary): balanceCredits = ${beforeBalance ?? "—"} • withdrawableReferralCredits = ${beforeSync.withdrawableReferralCredits ?? "—"} • Batch referral_signup = ${beforeSync.referralSignupBatchCount} (${beforeSync.referralSignupBatchTotal} kredit)`,
    );
    updateReferralRun(runId, { logs, items });

    for (let i = 0; i < params.bonusCount; i++) {
      const idx = i + 1;
      const item = items[i];
      item.status = "running";
      item.displayName = generateBonusDisplayName(params.displayNamePrefix);
      updateReferralRun(runId, { items });

      try {
        if (i > 0) {
          pushLog(`[#${idx}] Menunggu 2.2 detik sebelum membuat akun Mail.tm berikutnya…`);
          await new Promise((r) => setTimeout(r, 2_200));
        }
        pushLog(`[#${idx}] Membuat inbox sementara Mail.tm…`);
        const inbox = await provisionTempInbox({
          onLog: (msg) => pushLog(`[#${idx}] ${msg}`),
        });
        item.email = inbox.address;
        pushLog(`[#${idx}] Inbox Mail.tm siap: ${inbox.address}`);

        const bonusClient = new HubitosClient(inbox.address, {
          persistTokens: false,
        });

        pushLog(`[#${idx}] Memanggil ListOAuthProviders untuk x-device-token asli…`);
        await bonusClient.listOAuthProviders();
        if (bonusClient.getDeviceToken()) {
          pushLog(`[#${idx}] x-device-token diterima dari Hubitos.`);
        }

        pushLog(`[#${idx}] Memanggil CaptureReferral (${params.referralCode})…`);
        const captured = await bonusClient.captureReferral(params.referralCode);
        if (captured.contextToken) {
          pushLog(`[#${idx}] referralContextToken diterima dari CaptureReferral.`);
        }

        pushLog(`[#${idx}] Memulai StartEmailRegistration untuk ${inbox.address}…`);
        await bonusClient.startEmailRegistration(inbox.address);

        pushLog(`[#${idx}] Menunggu OTP 4-8 digit di inbox Mail.tm…`);
        const otp = await pollForOtp(inbox.token, { timeoutMs: 90_000, intervalMs: 3_000 });
        item.otpReceived = true;
        pushLog(`[#${idx}] OTP diterima untuk ${inbox.address}. Memverifikasi…`);

        const verifyData = await bonusClient.verifyEmailRegistration(inbox.address, otp.code);
        const ticket = findNestedTicket(verifyData);
        if (!ticket) {
          throw new Error("VerifyEmailRegistration tidak mengembalikan registrationTicket");
        }

        const bonusPassword = generateRandomPassword(16);
        pushLog(`[#${idx}] Menyelesaikan RegisterWithEmail (${item.displayName})…`);
        await bonusClient.registerWithEmail(
          inbox.address,
          bonusPassword,
          ticket,
          item.displayName,
          captured.contextToken,
        );

        item.status = "success";
        successCount += 1;
        pushLog(`[#${idx}] Berhasil mendaftarkan akun bonus ${inbox.address}.`);
      } catch (err) {
        item.status = "failed";
        item.error = errorMessage(err);
        failedCount += 1;
        pushLog(`[#${idx}] Gagal: ${item.error}`);
      }

      const liveBonus = successCount * REFERRAL_BONUS_PER_ACCOUNT;
      updateReferralRun(runId, {
        successCount,
        failedCount,
        calculatedBonus: liveBonus,
        items,
        logs,
      });
    }

    const calculatedBonus = successCount * REFERRAL_BONUS_PER_ACCOUNT;
    logs.push(
      `Estimasi bonus referral tetap: ${successCount} berhasil × ${REFERRAL_BONUS_PER_ACCOUNT} = ${calculatedBonus} kredit.`,
    );
    logs.push("Mengambil saldo asli terbaru dari POST GetBillingSummary Hubitos…");

    const synced = await syncAccountReferralAndBilling(params.accountEmail);
    const afterBalance = synced.billingStatus === "ok" ? synced.balance : null;
    const realDelta =
      beforeBalance !== null && afterBalance !== null
        ? Number((afterBalance - beforeBalance).toFixed(4))
        : 0;
    const newBatches = synced.referralSignupBatches.filter((b) => b.id && !beforeBatchIds.has(b.id));

    if (synced.billingStatus === "ok" && afterBalance !== null) {
      logs.push(
        `GetBillingSummary (Hubitos): balanceCredits = ${afterBalance} kredit (sebelumnya: ${beforeBalance ?? "—"}, perubahan: ${realDelta >= 0 ? "+" : ""}${realDelta} kredit).`,
      );
      logs.push(
        `withdrawableReferralCredits = ${synced.withdrawableReferralCredits ?? "—"} kredit • Batch referral_signup: ${synced.referralSignupBatchCount} batch (total sisa ${synced.referralSignupBatchTotal} kredit, batch baru terdeteksi: ${newBatches.length}).`,
      );
    } else if (synced.billingError) {
      logs.push(`Sinkronisasi GetBillingSummary: ${synced.billingError}`);
    }

    recordBillingHistoryEntry({
      accountEmail: params.accountEmail,
      kind: "referral_auto",
      amount: realDelta,
      balanceBefore: beforeBalance,
      balanceAfter: afterBalance,
      successCount,
      nominalPerAccount: REFERRAL_BONUS_PER_ACCOUNT,
      note:
        afterBalance !== null
          ? `Referral Mail.tm (${successCount}/${params.bonusCount} berhasil • estimasi ${calculatedBonus} kredit) • Saldo Hubitos: ${beforeBalance ?? "—"} → ${afterBalance} kredit`
          : `Referral Mail.tm (${successCount}/${params.bonusCount} berhasil • estimasi ${calculatedBonus} kredit) • GetBillingSummary belum tersedia`,
      detailLog: logs.join("\n"),
      runId,
    });
    logs.push("Riwayat proses referral & hasil sinkronisasi GetBillingSummary tersimpan.");

    const finalStatus =
      successCount === params.bonusCount
        ? "success"
        : successCount > 0
          ? "partial"
          : "failed";

    updateReferralRun(runId, {
      successCount,
      failedCount,
      calculatedBonus,
      status: finalStatus,
      logs,
      items,
      finishedAt: nowIso(),
    });
  } catch (err) {
    const msg = errorMessage(err);
    const calculatedBonus = successCount * REFERRAL_BONUS_PER_ACCOUNT;
    logs.push(`Proses referral berhenti karena kesalahan: ${msg}`);
    updateReferralRun(runId, {
      successCount,
      failedCount,
      calculatedBonus,
      status: "failed",
      error: msg,
      logs,
      items,
      finishedAt: nowIso(),
    });
  }
}

export function startReferralBonusRun(params: {
  accountEmail: string;
  referralCode: string;
  inviteLink: string | null;
  bonusCount: number;
  displayNamePrefix?: string;
}): ReferralRun {
  const now = nowIso();
  const run: ReferralRun = {
    id: newId("ref_"),
    accountEmail: params.accountEmail.toLowerCase(),
    referralCode: params.referralCode,
    inviteLink: params.inviteLink,
    requestedCount: params.bonusCount,
    nominalPerAccount: REFERRAL_BONUS_PER_ACCOUNT,
    successCount: 0,
    failedCount: 0,
    calculatedBonus: 0,
    status: "running",
    logs: [`[${now}] Menyiapkan antrean referral bonus (${params.bonusCount} akun • ${REFERRAL_BONUS_PER_ACCOUNT} kredit/akun)…`],
    items: [],
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
  };
  insertReferralRun(run);
  void executeReferralBonusRun(run.id, params);
  return run;
}
