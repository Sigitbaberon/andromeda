import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  formatBytes,
  formatDate,
  formatDuration,
  normaliseStatus,
} from './api';
import type {
  Account,
  AdminAccountRow,
  AdminLogEntry,
  AdminReferralRow,
  AdminSecurityInfo,
  AdminStats,
  BalanceTransaction,
  BillingSyncStatus,
  Character,
  Job,
  MeResponse,
  MyReferralSummary,
  ReferralRun,
  ReferralSignupBatch,
} from './api';

type Page = 'buat' | 'riwayat' | 'akun' | 'karakter' | 'panduan' | 'admin';
type Theme = 'system' | 'light' | 'dark';
type AdminTab = 'statistik' | 'akun' | 'job' | 'referral' | 'log' | 'keamanan';
type RegisterStep = 1 | 2 | 3;

const NAV: { id: Page; label: string; icon: string }[] = [
  { id: 'buat', label: 'Buat Video', icon: '🎬' },
  { id: 'riwayat', label: 'Riwayat', icon: '🕘' },
  { id: 'akun', label: 'Akun', icon: '👤' },
  { id: 'karakter', label: 'Karakter', icon: '🧑' },
  { id: 'panduan', label: 'Panduan', icon: '📖' },
];

const PAGE_TITLE: Record<Page, string> = {
  buat: 'Buat Video',
  riwayat: 'Riwayat & Hasil',
  akun: 'Akun & Saldo',
  karakter: 'Karakter',
  panduan: 'Panduan',
  admin: 'Dashboard Admin',
};

const ADMIN_TABS: { id: AdminTab; label: string }[] = [
  { id: 'statistik', label: 'Statistik' },
  { id: 'akun', label: 'Akun' },
  { id: 'job', label: 'Job' },
  { id: 'referral', label: 'Referral' },
  { id: 'log', label: 'Log' },
  { id: 'keamanan', label: 'Keamanan' },
];

function loadCharacters(): Character[] {
  try {
    return JSON.parse(localStorage.getItem('mc_characters') ?? '[]') as Character[];
  } catch {
    return [];
  }
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('Gagal membaca file'));
    r.readAsDataURL(file);
  });
}

/** Unggah dengan progres nyata (XMLHttpRequest) — tetap hanya ke /api. */
function uploadWithProgress(
  path: string,
  file: File,
  onProgress: (pct: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`Unggah gagal (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Unggah gagal: tidak dapat terhubung ke server'));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

function downloadCsv(filename: string, rows: string[][]): void {
  const csv = rows
    .map((r) => r.map((c) => `"${String(c).split('"').join('""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [page, setPage] = useState<Page>('buat');
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('mc_theme') as Theme) || 'system',
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [me, setMe] = useState<MeResponse | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [characters, setCharacters] = useState<Character[]>(loadCharacters);
  const [toast, setToast] = useState('');

  // --- Admin tersembunyi: menu admin TIDAK ditampilkan untuk pengguna biasa. ---
  const [isAdmin, setIsAdmin] = useState(
    () => localStorage.getItem('mc_admin') === '1',
  );
  const [adminTab, setAdminTab] = useState<AdminTab>('statistik');
  const [showAdminLogin, setShowAdminLogin] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminBusy, setAdminBusy] = useState(false);
  // Mode setup admin (pertama kali): buktikan kepemilikan akun tersimpan,
  // lalu buat kata sandi admin. Null = belum dicek ke server.
  const [adminNeedsSetup, setAdminNeedsSetup] = useState<boolean | null>(null);
  const [setupEmail, setSetupEmail] = useState('');
  const [setupAccountPassword, setSetupAccountPassword] = useState('');
  const [setupAdminPassword, setSetupAdminPassword] = useState('');
  const [setupAdminPassword2, setSetupAdminPassword2] = useState('');
  const logoTaps = useRef<number[]>([]);

  // --- Buat Video ---
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [videoMeta, setVideoMeta] = useState<{ duration: number; width: number; height: number } | null>(null);
  const [videoUploaded, setVideoUploaded] = useState(false);
  const [photoUploaded, setPhotoUploaded] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [running, setRunning] = useState(false);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [jobLog, setJobLog] = useState<string[]>([]);

  // --- Riwayat ---
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'Semua' | 'Berjalan' | 'Selesai' | 'Gagal'>('Semua');
  const [sort, setSort] = useState<'terbaru' | 'terlama' | 'nama'>('terbaru');

  // --- Akun: daftar & masuk ---
  const [regStep, setRegStep] = useState<RegisterStep>(1);
  const [regEmail, setRegEmail] = useState('');
  const [regCode, setRegCode] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regName, setRegName] = useState('');
  const [autoRefEnabled, setAutoRefEnabled] = useState(true);
  const [autoRefCount, setAutoRefCount] = useState('1');
  const [autoRefPrefix, setAutoRefPrefix] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [balance, setBalance] = useState<number | null>(null);
  const [withdrawableCredits, setWithdrawableCredits] = useState<number | null>(null);
  const [referralSignupBatchCount, setReferralSignupBatchCount] = useState<number>(0);
  const [referralSignupBatchTotal, setReferralSignupBatchTotal] = useState<number>(0);
  const [referralSignupBatches, setReferralSignupBatches] = useState<ReferralSignupBatch[]>([]);
  const [billingStatus, setBillingStatus] = useState<BillingSyncStatus | null>(null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingMatchedField, setBillingMatchedField] = useState<string | null>(null);
  const [billingCreditsUsed, setBillingCreditsUsed] = useState<number | null>(null);

  // --- Referral bonus Mail.tm & Riwayat Saldo ---
  const [myReferral, setMyReferral] = useState<MyReferralSummary | null>(null);
  const [referralError, setReferralError] = useState<string | null>(null);
  const [referralRuns, setReferralRuns] = useState<ReferralRun[]>([]);
  const [activeReferralRun, setActiveReferralRun] = useState<ReferralRun | null>(null);
  const [bonusCountInput, setBonusCountInput] = useState('2');
  const [bonusPrefixInput, setBonusPrefixInput] = useState('');
  const [referralBusy, setReferralBusy] = useState(false);
  const [balanceTransactions, setBalanceTransactions] = useState<BalanceTransaction[]>([]);
  const [expandedTxId, setExpandedTxId] = useState<string | null>(null);
  const [balanceBusy, setBalanceBusy] = useState(false);

  // --- Karakter ---
  const [charName, setCharName] = useState('');
  const [charFile, setCharFile] = useState<File | null>(null);
  const [editingCharId, setEditingCharId] = useState('');
  const [editingCharName, setEditingCharName] = useState('');

  // --- Admin data ---
  const [adminStats, setAdminStats] = useState<AdminStats | null>(null);
  const [adminAccounts, setAdminAccounts] = useState<AdminAccountRow[]>([]);
  const [adminJobs, setAdminJobs] = useState<Job[]>([]);
  const [adminReferral, setAdminReferral] = useState<AdminReferralRow[]>([]);
  const [adminLog, setAdminLog] = useState<AdminLogEntry[]>([]);
  const [adminSecurity, setAdminSecurity] = useState<AdminSecurityInfo | null>(null);
  const [refSearch, setRefSearch] = useState('');
  const [refSort, setRefSort] = useState<'email' | 'earned' | 'invites'>('email');
  const [adminAccountFilter, setAdminAccountFilter] = useState<'semua' | 'aktif' | 'nonaktif'>('semua');
  const [adminJobSearch, setAdminJobSearch] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');
  const [oldAdminPassword, setOldAdminPassword] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3500);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('mc_theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('mc_characters', JSON.stringify(characters));
  }, [characters]);

  const clearSessionState = useCallback((errorMsg?: string) => {
    setMe(null);
    setBalance(null);
    setWithdrawableCredits(null);
    setReferralSignupBatchCount(0);
    setReferralSignupBatchTotal(0);
    setReferralSignupBatches([]);
    setBillingStatus(errorMsg ? 'error' : null);
    setBillingError(errorMsg ?? null);
    setBillingMatchedField(null);
    setBillingCreditsUsed(null);
    setMyReferral(null);
    setReferralError(null);
    setReferralRuns([]);
    setActiveReferralRun(null);
    setBalanceTransactions([]);
    setExpandedTxId(null);
  }, []);

  const applyMeSnapshot = useCallback((data: MeResponse) => {
    setMe(data);
    setBillingStatus(data.billingStatus ?? null);
    setBillingError(data.billingError ?? data.sessionError ?? null);
    setBillingMatchedField(data.matchedField ?? null);
    setBillingCreditsUsed(data.creditsUsed ?? null);
    if (data.billingStatus === 'ok' && typeof data.balance === 'number') {
      setBalance(data.balance);
      setWithdrawableCredits(
        typeof data.withdrawableReferralCredits === 'number' ? data.withdrawableReferralCredits : null,
      );
      setReferralSignupBatchCount(data.referralSignupBatchCount ?? 0);
      setReferralSignupBatchTotal(data.referralSignupBatchTotal ?? 0);
      setReferralSignupBatches(data.referralSignupBatches ?? []);
    } else {
      setBalance(null);
      setWithdrawableCredits(null);
      setReferralSignupBatchCount(0);
      setReferralSignupBatchTotal(0);
      setReferralSignupBatches([]);
    }
    if (data.referralCode) {
      setReferralError(null);
      setMyReferral((prev) => ({
        referralCode: data.referralCode ?? null,
        inviteLink: data.inviteLink ?? null,
        promoBalance: prev?.promoBalance ?? null,
        totalEarned: prev?.totalEarned ?? null,
        activeInvitations: prev?.activeInvitations ?? null,
      }));
    }
  }, []);

  const refreshAccountExtras = useCallback(async (refreshBilling = false) => {
    try {
      const [bal, runs] = await Promise.all([
        api.balanceHistory(refreshBilling),
        api.listReferralRuns(),
      ]);
      if (bal.billingStatus !== undefined) {
        setBillingStatus(bal.billingStatus);
        setBillingError(bal.billingError ?? null);
        setBillingMatchedField(bal.matchedField ?? null);
        setBillingCreditsUsed(bal.creditsUsed ?? null);
        setBalance(bal.billingStatus === 'ok' && typeof bal.balance === 'number' ? bal.balance : null);
        setWithdrawableCredits(
          bal.billingStatus === 'ok' && typeof bal.withdrawableReferralCredits === 'number'
            ? bal.withdrawableReferralCredits
            : null,
        );
      } else if (typeof bal.balance === 'number') {
        setBalance(bal.balance);
        setWithdrawableCredits(
          typeof bal.withdrawableReferralCredits === 'number' ? bal.withdrawableReferralCredits : null,
        );
      }
      if (typeof bal.referralSignupBatchCount === 'number') {
        setReferralSignupBatchCount(bal.referralSignupBatchCount);
      }
      if (typeof bal.referralSignupBatchTotal === 'number') {
        setReferralSignupBatchTotal(bal.referralSignupBatchTotal);
      }
      if (Array.isArray(bal.referralSignupBatches)) {
        setReferralSignupBatches(bal.referralSignupBatches);
      }
      setBalanceTransactions(bal.transactions);
      setReferralRuns(runs);
      if (runs.length > 0) {
        setActiveReferralRun((prev) => {
          if (!prev) return runs[0];
          const matched = runs.find((r) => r.id === prev.id);
          return matched ?? runs[0];
        });
      }
      if (bal.account?.referralCode) {
        setMyReferral((prev) => ({
          referralCode: bal.account?.referralCode ?? prev?.referralCode ?? null,
          inviteLink: bal.account?.inviteLink ?? prev?.inviteLink ?? null,
          promoBalance: prev?.promoBalance ?? null,
          totalEarned: prev?.totalEarned ?? null,
          activeInvitations: prev?.activeInvitations ?? null,
          account: bal.account,
        }));
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearSessionState(e.message);
      }
    }
  }, [clearSessionState]);

  const refreshMe = useCallback(async () => {
    try {
      const data = await api.me();
      applyMeSnapshot(data);
      await refreshAccountExtras(false);
    } catch (e) {
      clearSessionState(e instanceof ApiError && e.status === 401 ? e.message : undefined);
    }
  }, [applyMeSnapshot, clearSessionState, refreshAccountExtras]);

  const refreshJobs = useCallback(async () => {
    try {
      setJobs(await api.listJobs());
    } catch {
      /* backend belum berjalan — riwayat tetap menampilkan data lokal yang ada */
    }
  }, []);

  const refreshAccounts = useCallback(async () => {
    try {
      setAccounts(await api.listAccounts());
    } catch {
      /* abaikan: daftar akun hanya tersedia saat backend berjalan */
    }
  }, []);

  useEffect(() => {
    void refreshMe();
    void refreshJobs();
    void refreshAccounts();
  }, [refreshMe, refreshJobs, refreshAccounts]);

  // Saat berpindah ke halaman Akun & Saldo, validasi sesi & segarkan GetBillingSummary + riwayat saldo.
  useEffect(() => {
    if (page === 'akun') {
      void refreshMe();
    }
  }, [page, refreshMe]);

  // Polling proses referral Mail.tm yang sedang berjalan (tiap 2 detik).
  const activeRunId = activeReferralRun?.id ?? '';
  const activeRunStatus = activeReferralRun?.status ?? '';
  useEffect(() => {
    if (!activeRunId || activeRunStatus !== 'running') return;
    const t = window.setInterval(async () => {
      try {
        const updated = await api.getReferralRun(activeRunId);
        setActiveReferralRun(updated);
        setReferralRuns((prev) => [updated, ...prev.filter((r) => r.id !== updated.id)]);
        if (updated.status !== 'running') {
          await refreshMe();
          showToast(
            updated.calculatedBonus > 0
              ? `Referral selesai (${updated.successCount}/${updated.requestedCount} berhasil) • estimasi ${updated.calculatedBonus} kredit`
              : `Referral selesai (${updated.successCount}/${updated.requestedCount} berhasil)`,
          );
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          clearSessionState(e.message);
        }
      }
    }, 2000);
    return () => window.clearInterval(t);
  }, [activeRunId, activeRunStatus, clearSessionState, refreshMe, showToast]);

  // Polling saldo + riwayat setiap 30 detik saat ada job berjalan.
  useEffect(() => {
    const hasRunning = jobs.some((j) => normaliseStatus(j.status) === 'Berjalan');
    if (!hasRunning) return;
    const t = window.setInterval(() => void refreshJobs(), 5000);
    return () => window.clearInterval(t);
  }, [jobs, refreshJobs]);

  // Polling satu job yang sedang berjalan (tiap 3 detik).
  useEffect(() => {
    if (!activeJob) return;
    const status = normaliseStatus(activeJob.status);
    if (status === 'Selesai' || status === 'Gagal') return;
    const t = window.setInterval(async () => {
      try {
        const j = await api.getJob(activeJob.run_id || activeJob.id);
        setActiveJob(j);
        if (j.log) setJobLog(j.log);
        if (normaliseStatus(j.status) === 'Selesai' || normaliseStatus(j.status) === 'Gagal') {
          void refreshJobs();
          void refreshMe();
        }
      } catch {
        /* polling berhenti diam-diam; pengguna bisa cek Riwayat */
      }
    }, 3000);
    return () => window.clearInterval(t);
  }, [activeJob, refreshJobs, refreshMe]);

  /** Ketuk logo 7 kali dalam 3 detik untuk membuka login admin. */
  const onLogoTap = () => {
    const now = Date.now();
    logoTaps.current = [...logoTaps.current, now].filter((t) => now - t < 3000);
    if (logoTaps.current.length >= 7) {
      logoTaps.current = [];
      void api.adminStatus()
        .then((s) => setAdminNeedsSetup(!s.setup))
        .catch(() => setAdminNeedsSetup(false));
      setShowAdminLogin(true);
    }
  };

  const goPage = (p: Page) => {
    setPage(p);
    setSidebarOpen(false);
  };

  // ---------- Buat Video ----------
  const onVideoChange = async (file: File | undefined) => {
    if (!file) return;
    setVideoFile(file);
    setVideoUrl(URL.createObjectURL(file));
    setVideoUploaded(false);
    setVideoMeta(null);
    setUploading(true);
    setUploadPct(0);
    try {
      await uploadWithProgress('/upload/video', file, setUploadPct);
      setVideoUploaded(true);
      showToast('Video referensi berhasil diunggah');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unggah video gagal');
    } finally {
      setUploading(false);
    }
  };

  const onPhotoChange = async (file: File | undefined) => {
    if (!file) return;
    setPhotoFile(file);
    setPhotoUrl(URL.createObjectURL(file));
    setPhotoUploaded(false);
    setUploading(true);
    setUploadPct(0);
    try {
      await uploadWithProgress('/upload/image', file, setUploadPct);
      setPhotoUploaded(true);
      showToast('Foto karakter berhasil diunggah');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Unggah foto gagal');
    } finally {
      setUploading(false);
    }
  };

  const useCharacter = (c: Character) => {
    setPhotoUrl(c.photoDataUrl);
    setPhotoUploaded(false);
    // Ubah data URL karakter menjadi File agar bisa diunggah ulang ke server.
    fetch(c.photoDataUrl)
      .then((r) => r.blob())
      .then((b) => {
        const f = new File([b], `${c.name}.png`, { type: b.type || 'image/png' });
        setPhotoFile(f);
        showToast(`Foto karakter “${c.name}” dipakai`);
      })
      .catch(() => showToast('Gagal memakai foto karakter'));
    setPage('buat');
  };

  const savePhotoInUse = async () => {
    if (!photoFile && !photoUrl) {
      showToast('Belum ada foto yang dipakai');
      return;
    }
    const name = window.prompt('Nama karakter:', 'Karakter Baru');
    if (!name) return;
    try {
      const dataUrl = photoFile ? await fileToDataUrl(photoFile) : photoUrl;
      const c: Character = {
        id: `char-${Date.now()}`,
        name: name.trim(),
        photoDataUrl: dataUrl,
        createdAt: new Date().toISOString(),
      };
      setCharacters((prev) => [c, ...prev]);
      showToast(`Karakter “${c.name}” tersimpan`);
    } catch {
      showToast('Gagal menyimpan karakter');
    }
  };

  const ready = Boolean(videoFile && photoFile && videoUploaded && photoUploaded);
  const checklist = [
    { label: 'Video referensi dipilih', ok: Boolean(videoFile) },
    { label: 'Foto karakter dipilih', ok: Boolean(photoFile) },
    { label: 'Video referensi terunggah ke server', ok: videoUploaded },
    { label: 'Foto karakter terunggah ke server', ok: photoUploaded },
    {
      label: !me
        ? 'Belum masuk ke akun Hubitos'
        : balance === null
          ? 'Saldo Hubitos belum tersedia'
          : `Saldo tersedia: ${balance} kredit`,
      ok: Boolean(me) && (balance === null || balance > 0),
    },
  ];

  const runSwap = async () => {
    if (!ready || running) return;
    setRunning(true);
    setJobLog(['Memulai SWAP_PERSON…', 'Mengirim permintaan ke server…']);
    try {
      const job = await api.runJob();
      setActiveJob(job);
      setJobLog((prev) => [...prev, `Job dibuat: ${job.run_id || job.id}`, 'Menunggu proses di server…']);
      setPage('riwayat');
      showToast('Job SWAP_PERSON dimulai');
      void refreshJobs();
    } catch (e) {
      setJobLog((prev) => [...prev, `Gagal: ${e instanceof Error ? e.message : 'tidak diketahui'}`]);
      showToast(e instanceof Error ? e.message : 'Gagal menjalankan job');
    } finally {
      setRunning(false);
    }
  };

  // ---------- Akun ----------
  const doRegisterStart = async () => {
    if (!regEmail.includes('@')) return showToast('Masukkan alamat email yang valid');
    setAuthBusy(true);
    try {
      await api.registerStart(regEmail.trim());
      setRegStep(2);
      showToast('Kode verifikasi dikirim ke email Anda');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Gagal mengirim kode');
    } finally {
      setAuthBusy(false);
    }
  };

  const doRegisterVerify = async () => {
    if (regCode.trim().length < 4) return showToast('Masukkan kode verifikasi');
    setAuthBusy(true);
    try {
      await api.registerVerify(regEmail.trim(), regCode.trim());
      setRegStep(3);
      showToast('Kode benar — buat kata sandi Anda');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Kode salah atau kedaluwarsa');
    } finally {
      setAuthBusy(false);
    }
  };

  const doRegisterComplete = async () => {
    if (regPassword.length < 6) return showToast('Kata sandi minimal 6 karakter');
    if (!regName.trim()) return showToast('Isi nama tampilan');
    const parsedBonusCount = autoRefEnabled ? Number(autoRefCount) : 0;
    if (autoRefEnabled && (!Number.isInteger(parsedBonusCount) || parsedBonusCount < 1 || parsedBonusCount > 20)) {
      return showToast('Jumlah akun bonus harus 1–20');
    }
    setAuthBusy(true);
    try {
      const res = await api.registerComplete(regEmail.trim(), regCode.trim(), regPassword, regName.trim(), {
        autoReferralCount: parsedBonusCount,
        displayNamePrefix: autoRefPrefix.trim() || undefined,
      });
      applyMeSnapshot(res.account);
      setRegStep(1);
      setRegPassword('');
      setRegCode('');
      if (res.referralRun) {
        setActiveReferralRun(res.referralRun);
      }
      await refreshAccounts();
      await refreshAccountExtras(false);
      if (res.referralRunError) {
        showToast(`Akun terdaftar, namun referral otomatis tertunda: ${res.referralRunError}`);
      } else if (res.referralRun) {
        showToast('Akun terdaftar & proses referral bonus Mail.tm otomatis dimulai');
      } else {
        showToast('Pendaftaran berhasil — selamat datang di Motion Control');
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Pendaftaran gagal');
    } finally {
      setAuthBusy(false);
    }
  };

  const doLogin = async () => {
    if (!loginEmail.includes('@') || !loginPassword) return showToast('Isi email dan kata sandi');
    setAuthBusy(true);
    try {
      const data = await api.login(loginEmail.trim(), loginPassword);
      applyMeSnapshot(data);
      setLoginPassword('');
      await refreshAccounts();
      await refreshAccountExtras(false);
      showToast(`Masuk sebagai ${data.email}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Masuk gagal');
    } finally {
      setAuthBusy(false);
    }
  };

  const doLogout = async () => {
    try {
      await api.logout();
    } catch {
      /* tetap keluar di sisi klien */
    }
    clearSessionState();
    showToast('Anda sudah keluar');
  };

  const switchAccount = async (email: string) => {
    try {
      const data = await api.switchAccount(email);
      applyMeSnapshot(data);
      await refreshAccountExtras(false);
      showToast(`Akun aktif: ${email}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        clearSessionState(e.message);
      }
      showToast(e instanceof Error ? e.message : 'Gagal mengganti akun');
    }
  };

  const doRefreshBilling = async () => {
    setBalanceBusy(true);
    try {
      const b = await api.billing();
      const liveBal = b.billingStatus === 'ok' && typeof b.balance === 'number' ? b.balance : null;
      setBalance(liveBal);
      setWithdrawableCredits(
        b.billingStatus === 'ok' && typeof b.withdrawableReferralCredits === 'number'
          ? b.withdrawableReferralCredits
          : null,
      );
      setReferralSignupBatchCount(b.referralSignupBatchCount ?? 0);
      setReferralSignupBatchTotal(b.referralSignupBatchTotal ?? 0);
      setReferralSignupBatches(b.referralSignupBatches ?? []);
      setBillingStatus(b.billingStatus ?? null);
      setBillingError(b.billingError ?? null);
      setBillingMatchedField(b.matchedField ?? null);
      setBillingCreditsUsed(b.creditsUsed ?? null);
      await refreshAccountExtras(false);
      if (b.billingStatus === 'ok' && liveBal !== null) {
        showToast(`Saldo Hubitos diperbarui: ${liveBal} kredit`);
      } else {
        showToast(b.billingError ?? 'Respons GetBillingSummary kosong');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal memperbarui saldo';
      if (e instanceof ApiError && e.status === 401) {
        clearSessionState(msg);
      } else {
        setBalance(null);
        setWithdrawableCredits(null);
        setReferralSignupBatchCount(0);
        setReferralSignupBatchTotal(0);
        setReferralSignupBatches([]);
        setBillingStatus('error');
        setBillingError(msg);
      }
      showToast(msg);
    } finally {
      setBalanceBusy(false);
    }
  };

  const doFetchMyReferral = async () => {
    setReferralBusy(true);
    setReferralError(null);
    try {
      const ref = await api.myReferral();
      setMyReferral(ref);
      showToast(ref.referralCode ? `Kode referral: ${ref.referralCode}` : 'Kode referral belum tersedia');
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal mengambil kode referral';
      if (e instanceof ApiError && e.status === 401) {
        clearSessionState(msg);
      } else {
        setReferralError(msg);
      }
      showToast(msg);
    } finally {
      setReferralBusy(false);
    }
  };

  const doRunReferralBonus = async () => {
    const count = Number(bonusCountInput);
    if (!Number.isInteger(count) || count < 1 || count > 20) {
      return showToast('Jumlah akun bonus harus bilangan bulat 1–20');
    }
    setReferralBusy(true);
    setReferralError(null);
    try {
      const res = await api.runReferralBonus({
        bonusCount: count,
        displayNamePrefix: bonusPrefixInput.trim() || undefined,
      });
      setActiveReferralRun(res.run);
      setReferralRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      showToast(`Proses referral ${count} akun Mail.tm dimulai (estimasi ${count * 100} kredit)`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Gagal menjalankan referral bonus';
      if (e instanceof ApiError && e.status === 401) {
        clearSessionState(msg);
      } else {
        setReferralError(msg);
      }
      showToast(msg);
    } finally {
      setReferralBusy(false);
    }
  };

  const deleteSavedAccount = async (email: string) => {
    if (!window.confirm(`Hapus akun tersimpan ${email}? Akun ini tidak bisa dipakai lagi di perangkat ini.`)) return;
    try {
      await api.deleteAccount(email);
    } catch {
      /* hapus dari daftar lokal bila backend belum menyediakan endpoint hapus */
    }
    setAccounts((prev) => prev.filter((a) => a.email !== email));
    if (me?.email === email) {
      clearSessionState();
    }
    showToast('Akun tersimpan dihapus');
  };

  // ---------- Karakter ----------
  const saveCharacter = async () => {
    if (!charName.trim()) return showToast('Isi nama karakter');
    if (!charFile) return showToast('Pilih foto karakter dulu');
    try {
      const dataUrl = await fileToDataUrl(charFile);
      const c: Character = {
        id: `char-${Date.now()}`,
        name: charName.trim(),
        photoDataUrl: dataUrl,
        createdAt: new Date().toISOString(),
      };
      setCharacters((prev) => [c, ...prev]);
      setCharName('');
      setCharFile(null);
      showToast(`Karakter “${c.name}” tersimpan`);
    } catch {
      showToast('Gagal menyimpan karakter');
    }
  };

  const renameCharacter = (id: string) => {
    if (!editingCharName.trim()) return showToast('Nama tidak boleh kosong');
    setCharacters((prev) => prev.map((c) => (c.id === id ? { ...c, name: editingCharName.trim() } : c)));
    setEditingCharId('');
    showToast('Nama karakter diubah');
  };

  const deleteCharacter = (c: Character) => {
    if (!window.confirm(`Hapus karakter “${c.name}”? Tindakan ini tidak bisa dibatalkan.`)) return;
    setCharacters((prev) => prev.filter((x) => x.id !== c.id));
    showToast('Karakter dihapus');
  };

  // ---------- Riwayat (turunan) ----------
  const filteredJobs = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = jobs.filter((j) => {
      const status = normaliseStatus(j.status);
      if (filter !== 'Semua' && status !== filter) return false;
      if (!q) return true;
      const hay = `${j.run_id} ${j.id} ${j.filename ?? ''} ${j.video_filename ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
    list = [...list].sort((a, b) => {
      if (sort === 'nama') return (a.filename ?? a.run_id).localeCompare(b.filename ?? b.run_id);
      const ta = new Date(a.created_at ?? '').getTime() || 0;
      const tb = new Date(b.created_at ?? '').getTime() || 0;
      return sort === 'terbaru' ? tb - ta : ta - tb;
    });
    return list;
  }, [jobs, search, filter, sort]);

  const jobStats = useMemo(() => {
    const sukses = jobs.filter((j) => normaliseStatus(j.status) === 'Selesai').length;
    const gagal = jobs.filter((j) => normaliseStatus(j.status) === 'Gagal').length;
    const kredit = jobs.reduce((s, j) => s + (j.credits_used ?? j.kredit ?? 0), 0);
    return { total: jobs.length, sukses, gagal, kredit };
  }, [jobs]);

  const copyJobId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      showToast('ID job disalin');
    } catch {
      showToast(id);
    }
  };

  const deleteJob = async (job: Job) => {
    const id = job.run_id || job.id;
    if (!window.confirm(`Hapus job ${id}?`)) return;
    try {
      await api.deleteJob(id);
    } catch {
      /* hapus lokal bila backend menolak */
    }
    setJobs((prev) => prev.filter((j) => (j.run_id || j.id) !== id));
    showToast('Job dihapus');
  };

  // ---------- Admin ----------
  const loadAdminData = useCallback(async () => {
    try {
      const [s, acc, jb, ref, lg, sec] = await Promise.all([
        api.adminStats(),
        api.adminAccounts(),
        api.adminJobs(),
        api.adminReferral(),
        api.adminLog(),
        api.adminSecurity(),
      ]);
      setAdminStats(s);
      setAdminAccounts(acc);
      setAdminJobs(jb);
      setAdminReferral(ref);
      setAdminLog(lg);
      setAdminSecurity(sec);
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Gagal memuat data admin');
    }
  }, [showToast]);

  useEffect(() => {
    if (isAdmin && page === 'admin') void loadAdminData();
  }, [isAdmin, page, loadAdminData]);

  const doAdminLogin = async () => {
    if (!adminPassword) return showToast('Masukkan kata sandi admin');
    setAdminBusy(true);
    try {
      await api.adminLogin(adminPassword);
      setIsAdmin(true);
      localStorage.setItem('mc_admin', '1');
      setShowAdminLogin(false);
      setAdminPassword('');
      setPage('admin');
      showToast('Masuk sebagai admin');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Kata sandi admin salah');
    } finally {
      setAdminBusy(false);
    }
  };

  const doAdminSetup = async () => {
    if (!setupEmail || !setupAccountPassword || !setupAdminPassword) return showToast('Isi semua kolom setup admin');
    if (setupAdminPassword.length < 8) return showToast('Kata sandi admin minimal 8 karakter');
    if (setupAdminPassword !== setupAdminPassword2) return showToast('Ulangi kata sandi admin tidak sama');
    setAdminBusy(true);
    try {
      await api.adminSetup(setupEmail.trim(), setupAccountPassword, setupAdminPassword);
      setIsAdmin(true);
      localStorage.setItem('mc_admin', '1');
      setShowAdminLogin(false);
      setSetupAccountPassword(''); setSetupAdminPassword(''); setSetupAdminPassword2('');
      setPage('admin');
      showToast('Admin dibuat, masuk sebagai admin');
    } catch (e) {
      showToast(e instanceof Error ? e.message : 'Setup admin gagal');
    } finally {
      setAdminBusy(false);
    }
  };

  const doAdminLogout = async () => {
    try {
      await api.adminLogout();
    } catch {
      /* abaikan */
    }
    setIsAdmin(false);
    localStorage.removeItem('mc_admin');
    setPage('buat');
    showToast('Keluar dari admin');
  };

  const referralTotals = useMemo(() => {
    return {
      promo: adminReferral.reduce((s, r) => s + r.promo_balance, 0),
      earned: adminReferral.reduce((s, r) => s + r.total_earned, 0),
      invites: adminReferral.reduce((s, r) => s + r.active_invitations, 0),
    };
  }, [adminReferral]);

  const referralFiltered = useMemo(() => {
    const q = refSearch.trim().toLowerCase();
    let list = adminReferral.filter(
      (r) => !q || r.email.toLowerCase().includes(q) || r.referral_code.toLowerCase().includes(q),
    );
    list = [...list].sort((a, b) => {
      if (refSort === 'earned') return b.total_earned - a.total_earned;
      if (refSort === 'invites') return b.active_invitations - a.active_invitations;
      return a.email.localeCompare(b.email);
    });
    return list;
  }, [adminReferral, refSearch, refSort]);

  const exportReferralCsv = () => {
    downloadCsv('referral-motion-control.csv', [
      ['Email', 'Kode Referral', 'Link Undangan', 'Saldo Promo', 'Total Didapat', 'Undangan Aktif'],
      ...referralFiltered.map((r) => [
        r.email,
        r.referral_code,
        r.invite_link,
        String(r.promo_balance),
        String(r.total_earned),
        String(r.active_invitations),
      ]),
    ]);
    showToast('CSV referral diunduh');
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} disalin`);
    } catch {
      showToast(text);
    }
  };

  const activeJobProgress = activeJob?.progress ?? 0;
  const activeJobStatus = activeJob ? normaliseStatus(activeJob.status) : null;

  return (
    <div className="app">
      {sidebarOpen && <div className="overlay" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}
      <aside className={`sidebar ${sidebarCollapsed ? 'collapsed' : ''} ${sidebarOpen ? 'open' : ''}`}>
        <button type="button" className="logo" onClick={onLogoTap} title="Motion Control">
          <span className="logo-mark">MC</span>
          <span className="logo-text">
            Motion Control
            <small>Buat video karakter</small>
          </span>
        </button>
        <nav className="nav" aria-label="Menu utama">
          {NAV.map((n) => (
            <button
              key={n.id}
              type="button"
              className={`nav-item ${page === n.id ? 'active' : ''}`}
              onClick={() => goPage(n.id)}
            >
              <span className="nav-icon" aria-hidden="true">{n.icon}</span>
              <span className="nav-label">{n.label}</span>
            </button>
          ))}
          {isAdmin && (
            <>
              <div className="nav-section">Admin</div>
              <button
                type="button"
                className={`nav-item ${page === 'admin' ? 'active' : ''}`}
                onClick={() => goPage('admin')}
              >
                <span className="nav-icon" aria-hidden="true">🛡️</span>
                <span className="nav-label">Dashboard Admin</span>
              </button>
            </>
          )}
        </nav>
        <div className="sidebar-foot">
          <div>{me ? `Masuk sebagai ${me.email}` : 'Belum masuk'}</div>
          <div>Saldo: {me && billingStatus === 'ok' && balance !== null ? `${balance} kredit` : '—'}</div>
          <div className="small" style={{ marginTop: 6 }}>
            <button type="button" className="btn" onClick={() => setSidebarCollapsed((v) => !v)}>
              {sidebarCollapsed ? '› Buka' : '‹ Tutup'}
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button type="button" className="icon-btn menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Buka menu">
            ☰
          </button>
          <h1>{PAGE_TITLE[page]}</h1>
          <div className="theme-switch" role="group" aria-label="Tema tampilan">
            {(['system', 'light', 'dark'] as Theme[]).map((t) => (
              <button
                key={t}
                type="button"
                className={theme === t ? 'active' : ''}
                onClick={() => setTheme(t)}
              >
                {t === 'system' ? 'Sistem' : t === 'light' ? 'Terang' : 'Gelap'}
              </button>
            ))}
          </div>
          <button type="button" className="icon-btn" onClick={() => setSidebarCollapsed((v) => !v)} aria-label="Buka/tutup sidebar">
            {sidebarCollapsed ? '›' : '‹'}
          </button>
        </header>

        <main className="content">
          {page === 'buat' && (
            <>
              <div className="grid-2">
                <section className="card">
                  <h2>1. Video Referensi</h2>
                  <p className="muted small">Video gerakan yang akan diikuti karakter baru.</p>
                  <div className="upload-box">
                    <p>📹 Pilih video referensi</p>
                    <input
                      type="file"
                      accept="video/*"
                      onChange={(e) => void onVideoChange(e.target.files?.[0])}
                    />
                  </div>
                  {videoUrl && (
                    <div className="preview">
                      <video
                        src={videoUrl}
                        controls
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget;
                          setVideoMeta({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
                        }}
                      />
                    </div>
                  )}
                  {videoFile && (
                    <p className="small muted" style={{ marginTop: 8 }}>
                      {videoFile.name} • {formatBytes(videoFile.size)}
                      {videoMeta && (
                        <> • {formatDuration(videoMeta.duration)} • {videoMeta.width}×{videoMeta.height}</>
                      )}
                    </p>
                  )}
                </section>

                <section className="card">
                  <h2>2. Foto Karakter</h2>
                  <p className="muted small">Foto wajah/karakter pengganti. Ketuk satu karakter tersimpan untuk mengisi kotak ini.</p>
                  <div className="upload-box">
                    <p>🧑 Pilih foto karakter</p>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => void onPhotoChange(e.target.files?.[0])}
                    />
                  </div>
                  {photoUrl && (
                    <div className="preview">
                      <img src={photoUrl} alt="Foto karakter yang dipakai" />
                    </div>
                  )}
                  {photoFile && <p className="small muted" style={{ marginTop: 8 }}>{photoFile.name} • {formatBytes(photoFile.size)}</p>}
                  <div className="row" style={{ marginTop: 10 }}>
                    <button type="button" className="btn" onClick={() => void savePhotoInUse()} disabled={!photoFile && !photoUrl}>
                      💾 Simpan foto ini sebagai karakter
                    </button>
                  </div>
                  {characters.length > 0 && (
                    <div style={{ marginTop: 12 }}>
                      <p className="small"><b>Karakter tersimpan — ketuk untuk memakai:</b></p>
                      <div className="chip-row">
                        {characters.map((c) => (
                          <button key={c.id} type="button" className="chip" onClick={() => useCharacter(c)}>
                            {c.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              </div>

              {uploading && (
                <section className="card">
                  <p>Mengunggah… {uploadPct}%</p>
                  <div className="progress"><div style={{ width: `${uploadPct}%` }} /></div>
                </section>
              )}

              <section className="card">
                <h2>Kesiapan</h2>
                <ul className="checklist">
                  {checklist.map((c) => (
                    <li key={c.label} className={c.ok ? 'ok' : 'no'}>
                      {c.ok ? '✅' : '⬜'} {c.label}
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="btn primary btn-block"
                  disabled={!ready || running}
                  onClick={() => void runSwap()}
                >
                  {running ? 'Memulai…' : '▶ Jalankan SWAP_PERSON'}
                </button>
                {!ready && <p className="small muted">Tombol aktif setelah video dan foto terunggah.</p>}
              </section>

              {activeJob && (
                <section className="card">
                  <h2>Progres Job</h2>
                  <div className="row space-between">
                    <span><b>ID:</b> {activeJob.run_id || activeJob.id}</span>
                    {activeJobStatus && <span className={`badge ${activeJobStatus === 'Selesai' ? 'selesai' : activeJobStatus === 'Gagal' ? 'gagal' : 'berjalan'}`}>{activeJobStatus}</span>}
                  </div>
                  <div className="progress" style={{ marginTop: 10 }}>
                    <div style={{ width: `${Math.min(100, Math.max(0, activeJobProgress))}%` }} />
                  </div>
                  <p className="small muted">{activeJobProgress}%</p>
                  <div className="log">{jobLog.join('\n') || 'Menunggu log…'}</div>
                  {activeJobStatus === 'Selesai' && (
                    <div className="row" style={{ marginTop: 10 }}>
                      <a className="btn success" href={api.jobDownloadUrl(activeJob.run_id || activeJob.id)}>⬇ Unduh Hasil</a>
                      <button type="button" className="btn" onClick={() => goPage('riwayat')}>Lihat di Riwayat</button>
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {page === 'riwayat' && (
            <>
              <section className="card">
                <div className="grid-3">
                  <div className="stat"><b>{jobStats.total}</b><span>Total job</span></div>
                  <div className="stat"><b>{jobStats.sukses} / {jobStats.total || 0}</b><span>Berhasil</span></div>
                  <div className="stat"><b>{jobStats.kredit}</b><span>Kredit terpakai</span></div>
                </div>
              </section>
              <section className="card">
                <div className="row">
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 160 }}
                    placeholder="Cari nama file atau ID job…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <select className="input" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
                    <option value="terbaru">Terbaru</option>
                    <option value="terlama">Terlama</option>
                    <option value="nama">Nama A–Z</option>
                  </select>
                  <button type="button" className="btn" onClick={() => void refreshJobs()}>⟳ Muat ulang</button>
                </div>
                <div className="chip-row" style={{ marginTop: 10 }}>
                  {(['Semua', 'Berjalan', 'Selesai', 'Gagal'] as const).map((f) => (
                    <button key={f} type="button" className={`chip ${filter === f ? 'active' : ''}`} onClick={() => setFilter(f)}>
                      {f}
                    </button>
                  ))}
                </div>
              </section>
              {filteredJobs.length === 0 ? (
                <section className="card"><p className="muted">Belum ada job. Buat video pertama Anda di halaman Buat Video.</p></section>
              ) : (
                <section className="card">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>Job</th><th>Status</th><th>Dibuat</th><th>Aksi</th></tr>
                      </thead>
                      <tbody>
                        {filteredJobs.map((j) => {
                          const id = j.run_id || j.id;
                          const st = normaliseStatus(j.status);
                          return (
                            <tr key={id}>
                              <td>
                                <b>{j.filename ?? j.video_filename ?? id}</b>
                                <div className="small muted">{id}</div>
                                {j.error && <div className="small" style={{ color: 'var(--danger)' }}>{j.error}</div>}
                              </td>
                              <td>
                                <span className={`badge ${st === 'Selesai' ? 'selesai' : st === 'Gagal' ? 'gagal' : st === 'Menunggu' ? 'menunggu' : 'berjalan'}`}>{st}</span>
                                {typeof j.progress === 'number' && st === 'Berjalan' && <div className="small muted">{j.progress}%</div>}
                              </td>
                              <td>{formatDate(j.created_at)}</td>
                              <td>
                                <div className="row">
                                  <button type="button" className="btn" onClick={() => void copyJobId(id)}>Salin ID</button>
                                  {st === 'Selesai' && <a className="btn success" href={api.jobDownloadUrl(id)}>Unduh</a>}
                                  <button type="button" className="btn danger" onClick={() => void deleteJob(j)}>Hapus</button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'akun' && (
            <>
              <section className="card">
                <h2>Saldo</h2>
                {me ? (
                  <>
                    <div className="grid-3" style={{ marginBottom: 12 }}>
                      <div className="stat">
                        <b>{billingStatus === 'ok' && balance !== null ? `${balance} kredit` : '—'}</b>
                        <span>
                          Saldo Hubitos (balanceCredits)
                          {billingCreditsUsed !== null && ` • Terpakai: ${billingCreditsUsed}`}
                        </span>
                      </div>
                      <div className="stat">
                        <b>{billingStatus === 'ok' && withdrawableCredits !== null ? `${withdrawableCredits} kredit` : '—'}</b>
                        <span>
                          Referral Dapat Ditarik (withdrawableReferralCredits)
                          {billingStatus === 'ok' && ` • ${referralSignupBatchCount} batch referral_signup (${referralSignupBatchTotal} kredit)`}
                        </span>
                      </div>
                      <div className="stat">
                        <b>{myReferral?.referralCode ?? me.referralCode ?? '—'}</b>
                        <span>Kode Referral Akun</span>
                      </div>
                    </div>
                    {me.sessionValid === false && (
                      <p className="small" style={{ color: 'var(--danger)', marginTop: 0, marginBottom: 6 }}>
                        Status Sesi: Tidak valid / kedaluwarsa — {me.sessionError ?? 'Silakan masuk ulang.'}
                      </p>
                    )}
                    {billingStatus === 'ok' && balance !== null && (
                      <p className="small" style={{ color: 'var(--accent-2)', marginTop: 0, marginBottom: 8 }}>
                        Status Sesi &amp; GetBillingSummary: Tersinkron &amp; Aktif (HTTP 200 • {billingMatchedField ?? 'balanceCredits'} = {balance} kredit • withdrawableReferralCredits = {withdrawableCredits ?? 0} kredit • {referralSignupBatchCount} batch referral_signup)
                      </p>
                    )}
                    {(billingStatus === 'empty' || billingStatus === 'error') && (
                      <p
                        className="small"
                        style={{
                          color: billingStatus === 'error' ? 'var(--danger)' : 'var(--warn)',
                          marginTop: 0,
                          marginBottom: 8,
                        }}
                      >
                        Status GetBillingSummary: {billingError ?? 'Respons saldo kosong atau gagal dimuat.'}
                      </p>
                    )}
                    {billingStatus === null && (
                      <p className="small muted" style={{ marginTop: 0, marginBottom: 8 }}>
                        Status GetBillingSummary: Memeriksa data saldo dari server…
                      </p>
                    )}
                    <p className="muted small">
                      Akun aktif: <b>{me.display_name ?? me.displayName ?? me.email}</b> ({me.email})
                    </p>
                    <div className="row">
                      <button type="button" className="btn primary" disabled={balanceBusy} onClick={() => void doRefreshBilling()}>
                        ⟳ Perbarui Saldo
                      </button>
                      <button type="button" className="btn danger" onClick={() => void doLogout()}>Keluar</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="grid-3" style={{ marginBottom: 12 }}>
                      <div className="stat">
                        <b>—</b>
                        <span>Saldo Hubitos (balanceCredits)</span>
                      </div>
                      <div className="stat">
                        <b>—</b>
                        <span>Referral Dapat Ditarik</span>
                      </div>
                      <div className="stat">
                        <b>—</b>
                        <span>Kode Referral Akun</span>
                      </div>
                    </div>
                    <p className="small" style={{ color: billingError ? 'var(--danger)' : 'var(--muted)' }}>
                      Status Sesi: {billingError ? `Belum login / sesi tidak valid (${billingError})` : 'Belum login. Daftar atau masuk di bawah ini untuk mengambil saldo asli dari GetBillingSummary.'}
                    </p>
                  </>
                )}
              </section>

              {me && (
                <section className="card">
                  <div className="row space-between" style={{ marginBottom: 8 }}>
                    <h2>Referral Akun &amp; Auto Bonus Mail.tm</h2>
                    <button type="button" className="btn" disabled={referralBusy} onClick={() => void doFetchMyReferral()}>
                      ⟳ Ambil Kode Referral
                    </button>
                  </div>
                  <p className="small muted">
                    Mengambil kode referral akun melalui <code>GetReferralSummary</code>, mendaftarkan akun bonus via Mail.tm + verifikasi OTP, menghitung estimasi bonus tetap (<code>jumlah_berhasil × 100</code> kredit), lalu mengambil saldo asli terbaru dari <code>GetBillingSummary</code> Hubitos.
                  </p>
                  {referralError && (
                    <p className="small" style={{ color: 'var(--danger)', marginBottom: 8 }}>
                      Kesalahan Referral: {referralError}
                    </p>
                  )}

                  {(myReferral?.referralCode || me.referralCode) ? (
                    <div className="stat" style={{ marginBottom: 12 }}>
                      <div className="row space-between">
                        <div>
                          <div className="small muted">Kode Referral</div>
                          <b>{myReferral?.referralCode ?? me.referralCode}</b>
                        </div>
                        <div className="row">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => void copyText(String(myReferral?.referralCode ?? me.referralCode), 'Kode referral')}
                          >
                            Salin Kode
                          </button>
                          {(myReferral?.inviteLink ?? me.inviteLink) && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => void copyText(String(myReferral?.inviteLink ?? me.inviteLink), 'Link referral')}
                            >
                              Salin Link
                            </button>
                          )}
                        </div>
                      </div>
                      {(myReferral?.inviteLink ?? me.inviteLink) && (
                        <div className="small muted" style={{ marginTop: 6 }}>
                          Link: <code>{myReferral?.inviteLink ?? me.inviteLink}</code>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="small muted">Klik “Ambil Kode Referral” untuk memuat kode referral akun ini.</p>
                  )}

                  <div className="grid-2">
                    <label className="field"><span>Jumlah akun bonus (1–20)</span>
                      <input
                        className="input"
                        type="number"
                        min="1"
                        max="20"
                        value={bonusCountInput}
                        onChange={(e) => setBonusCountInput(e.target.value)}
                      />
                    </label>
                    <label className="field"><span>Awalan nama akun bonus (opsional)</span>
                      <input
                        className="input"
                        placeholder="Kosongkan untuk acak otomatis"
                        value={bonusPrefixInput}
                        onChange={(e) => setBonusPrefixInput(e.target.value)}
                      />
                    </label>
                  </div>
                  <p className="small muted" style={{ marginTop: 0, marginBottom: 10 }}>
                    Bonus referral tetap sistem: <b>100 kredit / akun</b> • Estimasi bonus:{' '}
                    <b>{Math.max(0, Math.min(20, Number(bonusCountInput) || 0)) * 100} kredit</b> (saldo aktual disinkronkan dari <code>GetBillingSummary</code> Hubitos).
                  </p>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={referralBusy || activeReferralRun?.status === 'running'}
                    onClick={() => void doRunReferralBonus()}
                  >
                    {activeReferralRun?.status === 'running' ? 'Proses Referral Berjalan…' : '▶ Jalankan Referral Bonus Mail.tm'}
                  </button>

                  {activeReferralRun && (
                    <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                      <div className="row space-between">
                        <div>
                          <b>Proses {activeReferralRun.id}</b>
                          <span className="small muted"> • Kode: <code>{activeReferralRun.referralCode}</code></span>
                        </div>
                        <span
                          className={`badge ${
                            activeReferralRun.status === 'success'
                              ? 'selesai'
                              : activeReferralRun.status === 'failed'
                                ? 'gagal'
                                : activeReferralRun.status === 'partial'
                                  ? 'menunggu'
                                  : 'berjalan'
                          }`}
                        >
                          {activeReferralRun.status === 'running'
                            ? 'Berjalan'
                            : activeReferralRun.status === 'success'
                              ? 'Selesai'
                              : activeReferralRun.status === 'partial'
                                ? 'Sebagian'
                                : 'Gagal'}
                        </span>
                      </div>
                      <div className="progress" style={{ marginTop: 8 }}>
                        <div
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                ((activeReferralRun.successCount + activeReferralRun.failedCount) /
                                  Math.max(1, activeReferralRun.requestedCount)) *
                                  100,
                              ),
                            )}%`,
                          }}
                        />
                      </div>
                      <p className="small muted" style={{ marginTop: 6 }}>
                        Berhasil: <b>{activeReferralRun.successCount}</b> / {activeReferralRun.requestedCount} • Gagal: {activeReferralRun.failedCount} • Estimasi bonus referral: <b>{activeReferralRun.successCount * 100}</b> kredit ({activeReferralRun.successCount} × 100)
                      </p>
                      {activeReferralRun.items.length > 0 && (
                        <div className="table-wrap" style={{ marginBottom: 10 }}>
                          <table>
                            <thead>
                              <tr><th>#</th><th>Email Mail.tm</th><th>Nama</th><th>OTP</th><th>Status</th></tr>
                            </thead>
                            <tbody>
                              {activeReferralRun.items.map((it) => (
                                <tr key={it.index}>
                                  <td>{it.index}</td>
                                  <td><code>{it.email || 'Menyiapkan…'}</code></td>
                                  <td>{it.displayName || '—'}</td>
                                  <td>{it.otpReceived ? 'Diterima' : '—'}</td>
                                  <td>
                                    <span className={`badge ${it.status === 'success' ? 'selesai' : it.status === 'failed' ? 'gagal' : it.status === 'running' ? 'berjalan' : 'menunggu'}`}>
                                      {it.status}
                                    </span>
                                    {it.error && <div className="small" style={{ color: 'var(--danger)' }}>{it.error}</div>}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <div className="log">{activeReferralRun.logs.join('\n')}</div>
                    </div>
                  )}
                </section>
              )}

              {me && (
                <section className="card">
                  <h2>Riwayat Saldo &amp; Referral</h2>

                  {referralSignupBatches.length > 0 && (
                    <div style={{ marginBottom: 14 }}>
                      <h3>Batch Kredit <code>referral_signup</code> (GetBillingSummary Hubitos)</h3>
                      <p className="small muted" style={{ marginTop: 0 }}>
                        Total {referralSignupBatchCount} batch aktif dari server Hubitos • Sisa total: <b>{referralSignupBatchTotal} kredit</b>
                        {withdrawableCredits !== null && ` • withdrawableReferralCredits: ${withdrawableCredits} kredit`}
                      </p>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Waktu Diberikan</th><th>ID Batch</th><th>Sumber</th><th>Sisa Kredit</th></tr>
                          </thead>
                          <tbody>
                            {referralSignupBatches.slice(0, 25).map((b, idx) => (
                              <tr key={b.id || idx}>
                                <td>{formatDate(b.grantedAt ?? undefined)}</td>
                                <td><code>{b.id || '—'}</code></td>
                                <td><span className="badge selesai">{b.source}</span></td>
                                <td><b>{b.remainingCredits} kredit</b></td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  <h3>Riwayat Sinkronisasi Saldo Hubitos</h3>
                  {balanceTransactions.length === 0 ? (
                    <p className="muted small">Belum ada riwayat sinkronisasi saldo atau proses referral.</p>
                  ) : (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr><th>Waktu</th><th>Jenis</th><th>Perubahan Hubitos</th><th>Saldo Hubitos</th><th>Catatan &amp; Log</th></tr>
                        </thead>
                        <tbody>
                          {balanceTransactions.map((tx) => {
                            const linkedRun = tx.runId ? referralRuns.find((r) => r.id === tx.runId) : undefined;
                            const logText = tx.detailLog ?? (linkedRun ? linkedRun.logs.join('\n') : '');
                            const isExpanded = expandedTxId === tx.id;
                            const deltaText =
                              tx.amount > 0 ? `+${tx.amount}` : tx.amount < 0 ? `${tx.amount}` : '0';
                            return (
                              <tr key={tx.id}>
                                <td>{formatDate(tx.createdAt)}</td>
                                <td>
                                  <span className={`badge ${tx.kind === 'referral_auto' ? 'selesai' : 'berjalan'}`}>
                                    {tx.kind === 'referral_auto' ? 'Referral Otomatis' : tx.kind === 'billing_sync' ? 'GetBillingSummary' : 'Catatan Lama'}
                                  </span>
                                  {tx.successCount !== null && (
                                    <div className="small muted">Estimasi: {tx.successCount * 100} kredit ({tx.successCount} × 100)</div>
                                  )}
                                </td>
                                <td><b>{deltaText} kredit</b></td>
                                <td>{tx.balanceBefore ?? '—'} → <b>{tx.balanceAfter ?? '—'}</b></td>
                                <td className="small">
                                  <div>{tx.note ?? '—'}</div>
                                  {logText && (
                                    <button
                                      type="button"
                                      className="btn"
                                      style={{ marginTop: 6, padding: '4px 9px', fontSize: 12 }}
                                      onClick={() => setExpandedTxId(isExpanded ? null : tx.id)}
                                    >
                                      {isExpanded ? 'Tutup Log' : 'Lihat Log Detail'}
                                    </button>
                                  )}
                                  {isExpanded && logText && (
                                    <div className="log" style={{ marginTop: 8 }}>{logText}</div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {referralRuns.length > 0 && (
                    <div style={{ marginTop: 14, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                      <h3>Riwayat Proses Referral Mail.tm</h3>
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr><th>Waktu</th><th>Kode Referral</th><th>Hasil</th><th>Estimasi Bonus (×100)</th><th>Aksi</th></tr>
                          </thead>
                          <tbody>
                            {referralRuns.map((r) => (
                              <tr key={r.id}>
                                <td>{formatDate(r.createdAt)}</td>
                                <td><code>{r.referralCode}</code></td>
                                <td>{r.successCount}/{r.requestedCount} ({r.status})</td>
                                <td>{r.successCount * 100} kredit</td>
                                <td>
                                  <button type="button" className="btn" onClick={() => setActiveReferralRun(r)}>
                                    Lihat Log
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </section>
              )}

              {!me && (
                <>
                  <section className="card">
                    <h2>Daftar Akun Baru</h2>
                    <p className="small muted">Langkah {regStep} dari 3: email → kode → kata sandi &amp; nama tampilan.</p>
                    {regStep === 1 && (
                      <>
                        <label className="field"><span>Email</span>
                          <input className="input" type="email" placeholder="nama@email.com" value={regEmail} onChange={(e) => setRegEmail(e.target.value)} />
                        </label>
                        <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterStart()}>Kirim Kode</button>
                      </>
                    )}
                    {regStep === 2 && (
                      <>
                        <p className="small">Kode dikirim ke <b>{regEmail}</b>.</p>
                        <label className="field"><span>Kode verifikasi</span>
                          <input className="input" inputMode="numeric" placeholder="123456" value={regCode} onChange={(e) => setRegCode(e.target.value)} />
                        </label>
                        <div className="row">
                          <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterVerify()}>Verifikasi Kode</button>
                          <button type="button" className="btn" onClick={() => setRegStep(1)}>Ubah email</button>
                        </div>
                      </>
                    )}
                    {regStep === 3 && (
                      <>
                        <label className="field"><span>Nama tampilan</span>
                          <input className="input" placeholder="Nama Anda" value={regName} onChange={(e) => setRegName(e.target.value)} />
                        </label>
                        <label className="field"><span>Kata sandi (minimal 6 karakter)</span>
                          <input className="input" type="password" value={regPassword} onChange={(e) => setRegPassword(e.target.value)} />
                        </label>
                        <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10, marginBottom: 12 }}>
                          <label className="row small" style={{ marginBottom: 8, cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={autoRefEnabled}
                              onChange={(e) => setAutoRefEnabled(e.target.checked)}
                            />
                            <b>Jalankan alur referral bonus Mail.tm otomatis setelah daftar</b>
                          </label>
                          {autoRefEnabled && (
                            <>
                              <div className="grid-2">
                                <label className="field"><span>Jumlah akun bonus (1–20)</span>
                                  <input className="input" type="number" min="1" max="20" value={autoRefCount} onChange={(e) => setAutoRefCount(e.target.value)} />
                                </label>
                                <label className="field"><span>Awalan nama bonus (opsional)</span>
                                  <input className="input" placeholder="Acak jika kosong" value={autoRefPrefix} onChange={(e) => setAutoRefPrefix(e.target.value)} />
                                </label>
                              </div>
                              <p className="small muted" style={{ marginTop: 4, marginBottom: 0 }}>
                                Bonus referral tetap: <b>100 kredit/akun</b> • Estimasi: <b>{Math.max(0, Math.min(20, Number(autoRefCount) || 0)) * 100} kredit</b> (saldo diverifikasi lewat <code>GetBillingSummary</code>).
                              </p>
                            </>
                          )}
                        </div>
                        <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doRegisterComplete()}>Buat Akun</button>
                      </>
                    )}
                  </section>

                  <section className="card">
                    <h2>Masuk</h2>
                    <label className="field"><span>Email</span>
                      <input className="input" type="email" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} />
                    </label>
                    <label className="field"><span>Kata sandi</span>
                      <input className="input" type="password" value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
                    </label>
                    <button type="button" className="btn primary" disabled={authBusy} onClick={() => void doLogin()}>Masuk</button>
                  </section>
                </>
              )}

              {accounts.length > 0 && (
                <section className="card">
                  <h2>Akun Tersimpan</h2>
                  <p className="small muted">Ketuk akun untuk mengganti akun aktif.</p>
                  {accounts.map((a) => (
                    <div key={a.email} className="row space-between" style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
                      <div>
                        <b>{a.display_name ?? a.displayName ?? a.email}</b>
                        <div className="small muted">{a.email}{me?.email === a.email ? ' • aktif' : ''}</div>
                      </div>
                      <div className="row">
                        <button type="button" className="btn" disabled={me?.email === a.email} onClick={() => void switchAccount(a.email)}>Pakai</button>
                        <button type="button" className="btn danger" onClick={() => void deleteSavedAccount(a.email)}>Hapus</button>
                      </div>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}

          {page === 'karakter' && (
            <>
              <section className="card">
                <h2>Simpan Karakter Baru</h2>
                <label className="field"><span>Nama karakter</span>
                  <input className="input" placeholder="Contoh: Budi" value={charName} onChange={(e) => setCharName(e.target.value)} />
                </label>
                <label className="field"><span>Foto karakter</span>
                  <input className="input" type="file" accept="image/*" onChange={(e) => setCharFile(e.target.files?.[0] ?? null)} />
                </label>
                {charFile && <p className="small muted">{charFile.name} • {formatBytes(charFile.size)}</p>}
                <button type="button" className="btn primary" onClick={() => void saveCharacter()}>💾 Simpan Karakter</button>
              </section>
              {characters.length === 0 ? (
                <section className="card"><p className="muted">Belum ada karakter tersimpan.</p></section>
              ) : (
                <section className="card">
                  <h2>Karakter Tersimpan ({characters.length})</h2>
                  <p className="small muted">Ketuk foto/nama untuk memakai karakter di Buat Video.</p>
                  <div className="char-grid">
                    {characters.map((c) => (
                      <div key={c.id} className="char-card">
                        <button type="button" style={{ border: 0, padding: 0, background: 'none', width: '100%' }} onClick={() => useCharacter(c)} title={`Pakai ${c.name}`}>
                          <img src={c.photoDataUrl} alt={c.name} />
                        </button>
                        <div className="char-body">
                          {editingCharId === c.id ? (
                            <>
                              <input className="input" value={editingCharName} onChange={(e) => setEditingCharName(e.target.value)} />
                              <div className="row" style={{ marginTop: 6 }}>
                                <button type="button" className="btn" onClick={() => renameCharacter(c.id)}>Simpan</button>
                                <button type="button" className="btn" onClick={() => setEditingCharId('')}>Batal</button>
                              </div>
                            </>
                          ) : (
                            <>
                              <b>{c.name}</b>
                              <div className="small muted">{formatDate(c.createdAt)}</div>
                              <div className="row" style={{ marginTop: 6 }}>
                                <button type="button" className="btn" onClick={() => { setEditingCharId(c.id); setEditingCharName(c.name); }}>Ubah nama</button>
                                <button type="button" className="btn danger" onClick={() => deleteCharacter(c)}>Hapus</button>
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}

          {page === 'panduan' && (
            <>
              <section className="card">
                <h2>Cara Menggunakan Motion Control</h2>
                <ol className="steps">
                  <li><b>Daftar atau masuk</b> di halaman Akun dengan email Anda (email → kode → kata sandi).</li>
                  <li><b>Siapkan video referensi</b> — video berisi gerakan yang ingin ditiru.</li>
                  <li><b>Siapkan foto karakter</b> — foto wajah/karakter pengganti, atau pilih dari Karakter tersimpan.</li>
                  <li><b>Jalankan SWAP_PERSON</b> di halaman Buat Video setelah semua checklist tercentang.</li>
                  <li><b>Pantau progres</b> di halaman yang sama, lalu <b>unduh hasilnya</b> di Riwayat &amp; Hasil.</li>
                </ol>
              </section>
              <section className="card">
                <h2>Pertanyaan Umum</h2>
                <details className="faq-item"><summary>Berapa lama proses video?</summary><p>Tergantung durasi dan antrean server. Progres dan log job ditampilkan selama proses berjalan; Anda bisa menutup halaman dan mengeceknya lagi di Riwayat.</p></details>
                <details className="faq-item"><summary>Format apa yang didukung?</summary><p>Video referensi: MP4, MOV, atau WebM. Foto karakter: JPG atau PNG, sebaiknya wajah terlihat jelas dan pencahayaan cukup.</p></details>
                <details className="faq-item"><summary>Berapa kredit yang dipakai per video?</summary><p>Biaya dihitung sebelum job dijalankan dan ditampilkan di saldo Anda. Job tidak dimulai bila saldo tidak mencukupi.</p></details>
                <details className="faq-item"><summary>Di mana hasil video saya?</summary><p>Di halaman Riwayat &amp; Hasil, pada baris job yang berstatus Selesai — ketuk tombol Unduh.</p></details>
                <details className="faq-item"><summary>Apakah foto karakter saya tersimpan?</summary><p>Ya, karakter yang Anda simpan tersimpan di perangkat ini dan bisa dipakai ulang dengan satu ketukan di Buat Video.</p></details>
                <details className="faq-item"><summary>Saya gagal masuk — apa yang harus dilakukan?</summary><p>Periksa kembali email dan kata sandi, lalu coba lagi. Bila lupa kata sandi, daftar ulang dengan email yang sama tidak akan menggantikan akun lama; hubungi pengelola aplikasi.</p></details>
              </section>
            </>
          )}

          {page === 'admin' && isAdmin && (
            <>
              <div className="tabs" role="tablist">
                {ADMIN_TABS.map((t) => (
                  <button key={t.id} type="button" className={`tab ${adminTab === t.id ? 'active' : ''}`} onClick={() => setAdminTab(t.id)}>
                    {t.label}
                  </button>
                ))}
                <button type="button" className="btn" onClick={() => void loadAdminData()}>⟳ Muat ulang</button>
                <button type="button" className="btn danger" onClick={() => void doAdminLogout()}>Keluar Admin</button>
              </div>

              {adminTab === 'statistik' && (
                <section className="card">
                  <h2>Statistik</h2>
                  {adminStats ? (
                    <>
                      <div className="grid-3">
                        <div className="stat"><b>{adminStats.total_jobs}</b><span>Total job</span></div>
                        <div className="stat"><b>{adminStats.successful_jobs}</b><span>Berhasil</span></div>
                        <div className="stat"><b>{adminStats.failed_jobs}</b><span>Gagal</span></div>
                        <div className="stat"><b>{adminStats.running_jobs}</b><span>Berjalan</span></div>
                        <div className="stat"><b>{adminStats.credits_used}</b><span>Kredit terpakai</span></div>
                        <div className="stat"><b>{adminStats.account_count}</b><span>Jumlah akun</span></div>
                        <div className="stat"><b>{adminStats.success_rate}%</b><span>Tingkat keberhasilan</span></div>
                        <div className="stat"><b>{adminStats.balance}</b><span>Saldo total</span></div>
                      </div>
                      <h3 style={{ marginTop: 16 }}>Aktivitas 7 hari terakhir</h3>
                      <div className="bar-chart">
                        {adminStats.activity_7d.map((d) => {
                          const max = Math.max(1, ...adminStats.activity_7d.map((x) => x.count));
                          return (
                            <div key={d.date} className="bar-wrap" title={`${d.date}: ${d.count} job`}>
                              <div className="bar" style={{ height: `${Math.round((d.count / max) * 90)}px`, width: '100%' }} />
                              <small>{d.date.slice(5)}</small>
                            </div>
                          );
                        })}
                      </div>
                    </>
                  ) : <p className="muted">Memuat statistik…</p>}
                </section>
              )}

              {adminTab === 'akun' && (
                <section className="card">
                  <h2>Akun Pengguna</h2>
                  <div className="chip-row" style={{ marginBottom: 10 }}>
                    {(['semua', 'aktif', 'nonaktif'] as const).map((f) => (
                      <button key={f} type="button" className={`chip ${adminAccountFilter === f ? 'active' : ''}`} onClick={() => setAdminAccountFilter(f)}>
                        {f === 'semua' ? 'Semua' : f === 'aktif' ? 'Aktif' : 'Nonaktif'}
                      </button>
                    ))}
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Email</th><th>Saldo</th><th>Status</th><th>Aksi</th></tr></thead>
                      <tbody>
                        {adminAccounts
                          .filter((a) => adminAccountFilter === 'semua' || (adminAccountFilter === 'aktif' ? a.is_active !== false : a.is_active === false))
                          .map((a) => (
                            <tr key={a.email}>
                              <td><b>{a.email}</b><div className="small muted">{a.display_name ?? a.displayName ?? '—'}</div></td>
                              <td>{a.balance ?? a.saldo ?? a.credits ?? '—'}</td>
                              <td>{a.is_active === false ? 'Nonaktif' : 'Aktif'}</td>
                              <td>
                                <div className="row">
                                  <button type="button" className="btn" onClick={async () => { await api.adminRefreshBalance(a.email); showToast('Saldo diperbarui'); void loadAdminData(); }}>Perbarui saldo</button>
                                  <button type="button" className="btn" onClick={async () => { await api.adminToggleAccount(a.email, a.is_active === false); showToast('Status akun diubah'); void loadAdminData(); }}>
                                    {a.is_active === false ? 'Aktifkan' : 'Nonaktifkan'}
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {adminTab === 'job' && (
                <section className="card">
                  <h2>Semua Job</h2>
                  <input className="input" placeholder="Cari email, nama file, atau ID job…" value={adminJobSearch} onChange={(e) => setAdminJobSearch(e.target.value)} />
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table>
                      <thead><tr><th>ID</th><th>Status</th><th>Dibuat</th><th>Aksi</th></tr></thead>
                      <tbody>
                        {adminJobs
                          .filter((j) => !adminJobSearch.trim() || `${j.run_id} ${j.id} ${j.filename ?? ''}`.toLowerCase().includes(adminJobSearch.toLowerCase()))
                          .map((j) => {
                            const id = j.run_id || j.id;
                            const st = normaliseStatus(j.status);
                            return (
                              <tr key={id}>
                                <td><b>{j.filename ?? j.video_filename ?? id}</b><div className="small muted">{id}</div></td>
                                <td><span className={`badge ${st === 'Selesai' ? 'selesai' : st === 'Gagal' ? 'gagal' : 'berjalan'}`}>{st}</span></td>
                                <td>{formatDate(j.created_at)}</td>
                                <td>
                                  <div className="row">
                                    {st === 'Selesai' && <a className="btn" href={api.jobDownloadUrl(id)}>Lihat hasil</a>}
                                    <button type="button" className="btn danger" onClick={async () => { if (window.confirm(`Hapus job ${id}?`)) { await api.adminDeleteJob(id); showToast('Job dihapus'); void loadAdminData(); } }}>Hapus</button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              {adminTab === 'referral' && (
                <section className="card">
                  <h2>Referral (Tampilan Saja)</h2>
                  <p className="small muted">Data referral hanya untuk dilihat. Tidak ada fitur penarikan di halaman ini.</p>
                  <div className="grid-3" style={{ marginBottom: 12 }}>
                    <div className="stat"><b>{referralTotals.promo}</b><span>Total saldo promo</span></div>
                    <div className="stat"><b>{referralTotals.earned}</b><span>Total didapat</span></div>
                    <div className="stat"><b>{referralTotals.invites}</b><span>Undangan aktif</span></div>
                  </div>
                  <div className="row">
                    <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="Cari email atau kode referral…" value={refSearch} onChange={(e) => setRefSearch(e.target.value)} />
                    <select className="input" style={{ width: 'auto' }} value={refSort} onChange={(e) => setRefSort(e.target.value as typeof refSort)}>
                      <option value="email">Urut: Email</option>
                      <option value="earned">Urut: Total didapat</option>
                      <option value="invites">Urut: Undangan aktif</option>
                    </select>
                    <button type="button" className="btn" onClick={exportReferralCsv}>⬇ Ekspor CSV</button>
                  </div>
                  <div className="table-wrap" style={{ marginTop: 10 }}>
                    <table>
                      <thead><tr><th>Akun</th><th>Kode / Link</th><th>Saldo Promo</th><th>Total Didapat</th><th>Undangan Aktif</th></tr></thead>
                      <tbody>
                        {referralFiltered.map((r) => (
                          <tr key={r.email}>
                            <td><b>{r.email}</b><div className="small muted">{r.display_name ?? ''}</div></td>
                            <td>
                              <div><code>{r.referral_code}</code> <button type="button" className="btn" onClick={() => void copyText(r.referral_code, 'Kode referral')}>Salin</button></div>
                              <div className="small"><a href={r.invite_link} target="_blank" rel="noreferrer">{r.invite_link}</a> <button type="button" className="btn" onClick={() => void copyText(r.invite_link, 'Link undangan')}>Salin link</button></div>
                            </td>
                            <td>{r.promo_balance}</td>
                            <td>{r.total_earned}</td>
                            <td>{r.active_invitations}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {referralFiltered.length === 0 && <p className="muted">Tidak ada data referral.</p>}
                </section>
              )}

              {adminTab === 'log' && (
                <section className="card">
                  <h2>Log</h2>
                  <div className="table-wrap">
                    <table>
                      <thead><tr><th>Waktu</th><th>Jenis</th><th>Pesan</th></tr></thead>
                      <tbody>
                        {adminLog.map((l, i) => (
                          <tr key={l.id ?? i}>
                            <td>{formatDate(l.time ?? l.created_at)}</td>
                            <td>{l.type}</td>
                            <td>{l.message}{l.email ? ` (${l.email})` : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {adminLog.length === 0 && <p className="muted">Belum ada catatan log.</p>}
                </section>
              )}

              {adminTab === 'keamanan' && (
                <section className="card">
                  <h2>Keamanan</h2>
                  {adminSecurity ? (
                    <div className="grid-3">
                      <div className="stat"><b>{adminSecurity.failed_logins}</b><span>Percobaan masuk gagal</span></div>
                      <div className="stat"><b>{adminSecurity.active_sessions}</b><span>Sesi aktif</span></div>
                      <div className="stat"><b>{adminSecurity.last_login ?? '—'}</b><span>Masuk terakhir</span></div>
                    </div>
                  ) : <p className="muted">Memuat info keamanan…</p>}
                  <h3 style={{ marginTop: 16 }}>Ubah Kata Sandi Admin</h3>
                  <label className="field"><span>Kata sandi lama</span>
                    <input className="input" type="password" value={oldAdminPassword} onChange={(e) => setOldAdminPassword(e.target.value)} />
                  </label>
                  <label className="field"><span>Kata sandi baru</span>
                    <input className="input" type="password" value={newAdminPassword} onChange={(e) => setNewAdminPassword(e.target.value)} />
                  </label>
                  <button
                    type="button"
                    className="btn primary"
                    onClick={async () => {
                      if (newAdminPassword.length < 6) return showToast('Kata sandi baru minimal 6 karakter');
                      try {
                        await api.adminChangePassword(oldAdminPassword, newAdminPassword);
                        setOldAdminPassword('');
                        setNewAdminPassword('');
                        showToast('Kata sandi admin diubah');
                      } catch (e) {
                        showToast(e instanceof Error ? e.message : 'Gagal mengubah kata sandi');
                      }
                    }}
                  >
                    Ubah Kata Sandi
                  </button>
                  <div style={{ marginTop: 16 }}>
                    <h3>Cabut Sesi Admin Lain</h3>
                    <p className="small muted">Mengakhiri semua sesi admin lain yang sedang aktif.</p>
                    <button
                      type="button"
                      className="btn danger"
                      onClick={async () => {
                        if (!window.confirm('Cabut semua sesi admin lain?')) return;
                        try {
                          await api.adminRevokeSessions();
                          showToast('Sesi admin lain dicabut');
                        } catch (e) {
                          showToast(e instanceof Error ? e.message : 'Gagal mencabut sesi');
                        }
                      }}
                    >
                      Cabut Sesi Lain
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Navigasi bawah">
        {NAV.map((n) => (
          <button key={n.id} type="button" className={page === n.id ? 'active' : ''} onClick={() => goPage(n.id)}>
            <span className="nav-icon" aria-hidden="true">{n.icon}</span>
            {n.label}
          </button>
        ))}
      </nav>

      {showAdminLogin && (
        <div className="modal-backdrop" onClick={() => setShowAdminLogin(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Masuk admin">
            {adminNeedsSetup ? (
              <>
                <h2>Buat Admin Pertama Kali</h2>
                <p className="small muted">Buktikan kamu pemilik aplikasi dengan email dan kata sandi akun yang sudah tersimpan, lalu buat kata sandi admin baru.</p>
                <label className="field"><span>Email akun tersimpan</span>
                  <input className="input" type="email" value={setupEmail} onChange={(e) => setSetupEmail(e.target.value)} />
                </label>
                <label className="field"><span>Kata sandi akun itu</span>
                  <input className="input" type="password" value={setupAccountPassword} onChange={(e) => setSetupAccountPassword(e.target.value)} />
                </label>
                <label className="field"><span>Kata sandi admin baru (min. 8 karakter)</span>
                  <input className="input" type="password" value={setupAdminPassword} onChange={(e) => setSetupAdminPassword(e.target.value)} />
                </label>
                <label className="field"><span>Ulangi kata sandi admin</span>
                  <input className="input" type="password" value={setupAdminPassword2} onChange={(e) => setSetupAdminPassword2(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void doAdminSetup(); }} />
                </label>
                <div className="row">
                  <button type="button" className="btn primary" disabled={adminBusy} onClick={() => void doAdminSetup()}>Buat admin &amp; masuk</button>
                  <button type="button" className="btn" onClick={() => setShowAdminLogin(false)}>Batal</button>
                </div>
              </>
            ) : (
              <>
                <h2>Masuk Admin</h2>
                <p className="small muted">Halaman ini hanya untuk pemilik aplikasi.</p>
                <label className="field"><span>Kata sandi admin</span>
                  <input
                    className="input"
                    type="password"
                    autoFocus
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void doAdminLogin(); }}
                  />
                </label>
                <div className="row">
                  <button type="button" className="btn primary" disabled={adminBusy} onClick={() => void doAdminLogin()}>Masuk</button>
                  <button type="button" className="btn" onClick={() => setShowAdminLogin(false)}>Batal</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
