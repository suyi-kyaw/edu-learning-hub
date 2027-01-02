/**
 * =========================================================
 * JIEDEEDU - STATIC EXCEL-BACKED AUTHENTICATION & CMS CLIENT
 * Reads data/users.xlsx directly in the browser using SheetJS,
 * compares salted SHA-256 hashes or plain-text Excel edits,
 * overlays local browser registrations/progress, and lets the
 * Admin export/import updated users.xlsx workbooks with zero
 * Node server or Firebase dependency.
 * =========================================================
 */

import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  updateProfile as fbUpdateProfile,
  updatePassword as fbUpdatePassword,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  setPersistence,
  inMemoryPersistence
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  getDocFromCache,
  getDocFromServer,
  onSnapshot,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
  Timestamp,
  setLogLevel,
  type Firestore
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

const CLIENT_BUNDLE_SRC =
  typeof document !== 'undefined' && document.currentScript && 'src' in document.currentScript
    ? String((document.currentScript as HTMLScriptElement).src || '')
    : '';

function resolveVendorAssetUrl(vendorFilename: string, fallbackRelative: string): string {
  if (CLIENT_BUNDLE_SRC) {
    try {
      return new URL(vendorFilename, CLIENT_BUNDLE_SRC).href;
    } catch {
      // fall through
    }
  }
  return fallbackRelative;
}

const firebaseApp = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const firebaseAuth = getAuth(firebaseApp);

function createFirestoreClient(): Firestore {
  try {
    // Suppress noisy internal SDK WebChannel retry logs; app-level handleFirestoreError
    // and testFirestoreConnection still surface real permission and config failures.
    setLogLevel('silent');
  } catch {
    // ignore if unavailable
  }
  try {
    return initializeFirestore(
      firebaseApp,
      {
        experimentalForceLongPolling: true,
        experimentalLongPollingOptions: {
          timeoutSeconds: 20
        }
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
  }
}

const firestoreDb = createFirestoreClient();
let firestoreOfflineDetected = typeof navigator !== 'undefined' && navigator.onLine === false;
let firestoreProbePromise: Promise<boolean> | null = null;
let firestoreProbeCheckedAt = 0;
let firestoreLastProbeOk = false;
let firestoreLastProbeError = '';
let firestoreTransportReady = false;
let firestoreConnectionTestPromise: Promise<boolean> | null = null;
let pageUnloading = false;
const FIRESTORE_PROBE_TTL_MS = 60000;

async function markFirestoreOffline(reason?: string): Promise<void> {
  // Never call disableNetwork(firestoreDb) at runtime while onSnapshot / Watch targets
  // exist; doing so in Firestore 13.x can underflow WatchChangeAggregator (ID: ca9 / b815).
  firestoreOfflineDetected = true;
  firestoreLastProbeOk = false;
  firestoreTransportReady = false;
  firestoreProbeCheckedAt = Date.now();
  if (reason) {
    firestoreLastProbeError = reason;
  }
}

async function probeFirestoreReachable(forceRefresh = false): Promise<boolean> {
  if (pageUnloading || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    await markFirestoreOffline('Browser is offline');
    return false;
  }
  const now = Date.now();
  if (!forceRefresh && firestoreProbeCheckedAt > 0 && now - firestoreProbeCheckedAt < FIRESTORE_PROBE_TTL_MS) {
    return firestoreLastProbeOk;
  }
  if (firestoreProbePromise) return firestoreProbePromise;

  firestoreProbePromise = (async () => {
    const projectId = String(firebaseConfig.projectId || '').trim();
    const databaseId = String(firebaseConfig.firestoreDatabaseId || '(default)').trim();
    const apiKey = String(firebaseConfig.apiKey || '').trim();
    if (!projectId || !apiKey || typeof fetch !== 'function') {
      await markFirestoreOffline('Missing Firebase projectId or apiKey in config');
      return false;
    }
    const probeUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/test/connection?key=${encodeURIComponent(apiKey)}`;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch {} }, 4000) : null;
    try {
      const res = await fetch(probeUrl, {
        method: 'GET',
        cache: 'no-store',
        signal: controller ? controller.signal : undefined
      });
      if (timer) clearTimeout(timer);
      // Inspect 404/400/403 bodies so a missing Firestore database ("database (default) does not exist")
      // is recognized as unavailable instead of letting SDK queries hang on long-polling retries.
      if (res && res.status > 0) {
        if (res.status === 404 || res.status === 400 || res.status === 403) {
          const errText = await res.text().catch(() => '');
          if (/database\b.*does not exist|datastore\/setup|api has not been used|service_disabled|firestore api/i.test(errText)) {
            await markFirestoreOffline(`Database "${databaseId}" unavailable (HTTP ${res.status})`);
            return false;
          }
        }
        firestoreOfflineDetected = false;
        firestoreLastProbeOk = true;
        firestoreLastProbeError = '';
        firestoreProbeCheckedAt = Date.now();
        return true;
      }
      await markFirestoreOffline('Empty response from Firestore endpoint');
      return false;
    } catch (err) {
      if (timer) clearTimeout(timer);
      const errMsg = err instanceof Error && err.name === 'AbortError'
        ? 'Connection timed out reaching Firestore'
        : 'Network error reaching Firestore';
      await markFirestoreOffline(errMsg);
      return false;
    } finally {
      firestoreProbePromise = null;
    }
  })();

  return firestoreProbePromise;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    pageUnloading = false;
    firestoreOfflineDetected = false;
    firestoreProbeCheckedAt = 0;
    firestoreTransportReady = false;
    firestoreConnectionTestPromise = null;
    void testFirestoreConnection(true);
  });
  window.addEventListener('offline', () => {
    void markFirestoreOffline();
  });
  const handlePageUnload = () => {
    pageUnloading = true;
    try {
      if (activeSiteConfigUnsub) {
        activeSiteConfigUnsub();
        activeSiteConfigUnsub = null;
      }
      Object.keys(activeWorkbookUnsubs).forEach((k) => {
        try {
          activeWorkbookUnsubs[k]?.();
        } catch {}
        delete activeWorkbookUnsubs[k];
      });
    } catch {}
  };
  window.addEventListener('pagehide', handlePageUnload);
  window.addEventListener('beforeunload', handlePageUnload);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write'
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string;
    email?: string | null;
    emailVerified?: boolean;
    isAnonymous?: boolean;
    tenantId?: string | null;
    providerInfo: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

function isFirestoreOfflineError(error: unknown): boolean {
  const code = String((error as any)?.code || '').toLowerCase();
  const msg = error instanceof Error ? error.message : String(error || '');
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    /client is offline|failed to get document because the client is offline|unavailable|could not reach|network/i.test(msg)
  );
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL
        })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testFirestoreConnection(forceRefresh = false): Promise<boolean> {
  if (pageUnloading) return false;
  if (!forceRefresh && firestoreTransportReady && !firestoreOfflineDetected) {
    return true;
  }
  if (!forceRefresh && firestoreConnectionTestPromise) {
    return firestoreConnectionTestPromise;
  }
  const run = (async (): Promise<boolean> => {
    const reachable = await probeFirestoreReachable(forceRefresh);
    if (!reachable || pageUnloading) {
      firestoreTransportReady = false;
      return false;
    }
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        getDocFromServer(doc(firestoreDb, 'test', 'connection')),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new Error('client is offline'));
          }, 10000);
        })
      ]);
      if (timer) clearTimeout(timer);
      firestoreOfflineDetected = false;
      firestoreLastProbeError = '';
      firestoreTransportReady = true;
      return true;
    } catch (error) {
      if (timer) clearTimeout(timer);
      const msg = error instanceof Error ? error.message : String(error || '');
      if (
        timedOut ||
        /client is offline|unavailable|could not reach|failed to get document because the client is offline|database\b.*does not exist|datastore\/setup/i.test(msg)
      ) {
        await markFirestoreOffline(timedOut ? 'Firestore SDK handshake timed out' : msg.slice(0, 140));
        console.warn('Firestore unreachable right now; continuing with Cloudflare D1 & GitHub store.');
        return false;
      }
      // A non-connectivity response (e.g., permission-denied) still means the Firestore backend is reachable
      firestoreOfflineDetected = false;
      firestoreLastProbeError = '';
      firestoreTransportReady = true;
      return true;
    } finally {
      if (firestoreConnectionTestPromise === run) {
        firestoreConnectionTestPromise = null;
      }
    }
  })();
  firestoreConnectionTestPromise = run;
  return run;
}

void testFirestoreConnection();

export type UserRole = 'student' | 'teacher' | 'admin';
export type AccountStatus = 'active' | 'inactive';
export type MembershipStatus = 'free' | 'pending' | 'active' | 'grace_period' | 'inactive';

export const ACCOUNT_DISABLED_MESSAGE =
  'Your account has been deactivated by an administrator. Please contact support for assistance.';

export function normalizeUserRole(rawRole: unknown, email?: unknown): UserRole {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === ADMIN_EMAIL) return 'admin';
  const r = String(rawRole || '').trim().toLowerCase();
  if (r === 'admin') return 'admin';
  if (r === 'teacher') return 'teacher';
  return 'student';
}

export function normalizeAccountStatus(rawStatus: unknown, email?: unknown): AccountStatus {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail === ADMIN_EMAIL) return 'active';
  const s = String(rawStatus || '').trim().toLowerCase();
  return s === 'inactive' ? 'inactive' : 'active';
}

export function normalizeMembershipStatus(rawStatus: unknown): MembershipStatus {
  const s = String(rawStatus || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (s === 'expired' || s === 'inactive') return 'inactive';
  if (s === 'grace_period' || s === 'grace' || s === 'graceperiod') return 'grace_period';
  if (s === 'active' || s === 'pending' || s === 'free') return s;
  return 'free';
}

export function getDaysUntilExpiry(expiresAt: unknown): number | null {
  const raw = String(expiresAt || '').trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const targetUtc = Date.UTC(year, month - 1, day);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((targetUtc - todayUtc) / 86400000);
}

export function evaluateMembershipLifecycle(
  rawStatus: unknown,
  expiresAt: unknown
): { status: MembershipStatus; daysRemaining: number | null } {
  const base = normalizeMembershipStatus(rawStatus);
  const daysRemaining = getDaysUntilExpiry(expiresAt);
  if (base === 'free' || base === 'pending' || base === 'inactive') {
    return { status: base, daysRemaining };
  }
  if (base === 'grace_period') {
    if (daysRemaining !== null && daysRemaining < 0) {
      return { status: 'inactive', daysRemaining };
    }
    return { status: 'grace_period', daysRemaining };
  }
  if (daysRemaining !== null) {
    if (daysRemaining < 0) return { status: 'inactive', daysRemaining };
    if (daysRemaining <= 3) return { status: 'grace_period', daysRemaining };
  }
  return { status: 'active', daysRemaining };
}

export interface TeacherPresentationRecord {
  id: string;
  title: string;
  templateLevel: string;
  subject?: string;
  lessonId?: string;
  lessonTitle?: string;
  linkToLessonDownload?: boolean;
  ownerUid: string;
  ownerName?: string;
  slideCount: number;
  slidesJson: string;
  summaryOnly?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClassScheduleSlot {
  id: string;
  slotId?: string;
  dayOfWeek: string;
  startTime: string;
  endTime: string;
  timeRange?: string;
  startDate?: string;
  platform: string;
  meetingUrl: string;
  topic: string;
  roomLabel: string;
}

export type AttendanceStatusLabel = 'Unmarked' | 'Present' | 'Late' | 'Absent' | 'Excused';

export interface ClassAttendanceEntry {
  status: AttendanceStatusLabel | 'present' | 'active' | 'late' | 'absent' | 'excused' | 'unmarked';
  attendedCount?: number;
  totalCount?: number;
  updatedAt?: string;
}

export interface ClassBatch {
  batchId: string;
  name: string;
  courseLevel: string;
  lessonId?: string;
  lessonTitle?: string;
  teacherUid: string;
  teacherName: string;
  studentUids: string[];
  attendanceByStudent: Record<string, ClassAttendanceEntry>;
  scheduleSlots: ClassScheduleSlot[];
  sessionNotes: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
}

export type SkillCategory = 'listening' | 'reading' | 'writing' | 'speaking';

export type LessonTabKey = 'video' | 'listening' | 'reading' | 'writing' | 'speaking' | 'bonus';

export interface LessonTabProgress {
  completedTabs: LessonTabKey[];
  totalTabs?: number;
  highestUnlockedTab: LessonTabKey;
  lastCompletedTab: LessonTabKey | '';
  progressPct: number;
  isCompleted?: boolean;
  updatedAt: string;
}

export type LessonProgressMap = Record<string, LessonTabProgress>;

export interface SkillAttemptStats {
  attempted: number;
  correct: number;
  bestScore: number;
  completed: boolean;
  updatedAt: string;
}

export type LessonSkillMap = Partial<Record<SkillCategory, SkillAttemptStats>> & {
  tabProgress?: LessonTabProgress;
};

export interface MissedItemEntry {
  key: string;
  text: string;
  pinyin: string;
  meaning: string;
  skill: SkillCategory;
  lessonId: string;
  count: number;
  lastMissedAt: string;
}

export interface StudentProgressSummary {
  uid: string;
  displayName: string;
  accountStatus?: AccountStatus;
  batchIds: string[];
  assignedTeacherUids: string[];
  currentStreak: number;
  bestStreak: number;
  lastCompletedDate: string;
  completedLessonIds: string[];
  unlockedLevels: string[];
  attendanceStatus: string;
  lastLessonId?: string;
  lastLessonTab?: string;
  lessonProgressJson?: string;
  lastActiveAt: string;
  skillProgress: Record<string, LessonSkillMap>;
  missedItems: MissedItemEntry[];
  updatedAt: string;
}

export interface AuthUserSummary {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  accountStatus?: AccountStatus;
  mustChangePassword?: boolean;
}

export interface VideoWatchEntry {
  status: 'in_progress' | 'complete' | 'new';
  maxPct: number;
  updatedAt: string;
}

export type VideoProgressMap = Record<string, Record<string, VideoWatchEntry>>;

export interface LearningStateSnapshot {
  lastLessonId: string;
  lastLessonTab: string;
  lastLessonVideoIndex: number;
  videoProgress: VideoProgressMap;
  videoProgressJson: string;
  lessonProgress: LessonProgressMap;
  lessonProgressJson: string;
  srsJson: string;
  lastLessonUpdatedAt: string;
}

export interface UserProfile {
  uid: string;
  studentUid?: string;
  firestoreUid?: string;
  username: string;
  email: string;
  phoneNumber: string;
  dob: string;
  role: UserRole;
  accountStatus?: AccountStatus;
  membershipStatus: MembershipStatus;
  daysUntilExpiry?: number | null;
  membershipPlan:
    | 'none'
    | 'monthly'
    | 'annual'
    | 'per_lesson'
    | 'course'
    | 'practice_lesson'
    | 'practice_course';
  membershipExpiresAt: string;
  membershipUpdatedAt?: string;
  subscribedLessonIds: string[];
  subscribedCourses?: string[];
  practiceLessonIds?: string[];
  practiceCourses?: string[];
  coursePasses?: string[];
  linkedProviders: string[];
  mustChangePassword?: boolean;
  isNewUser?: boolean;
  emailVerified?: boolean;
  emailVerifiedAt?: string;
  lastLessonId?: string;
  lastLessonTab?: string;
  lastLessonVideoIndex?: number;
  videoProgressJson?: string;
  lessonProgressJson?: string;
  srsJson?: string;
  pendingUnlockRequestsJson?: string;
  lastLessonUpdatedAt?: string;
  registeredAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SubscriptionRequest {
  requestId: string;
  userId: string;
  studentUid?: string;
  firestoreUid?: string;
  username: string;
  userEmail: string;
  userPhone: string;
  planType: 'monthly' | 'annual' | 'per_lesson' | 'course' | 'practice_lesson' | 'practice_course' | 'live_class';
  lessonId: string;
  courseName?: string;
  lessonTitle: string;
  amountLabel: string;
  contactChannel: 'email' | 'viber' | 'telegram';
  contactHandle: string;
  note: string;
  voucherCode?: string;
  discountType?: 'normal' | 'friend' | 'family';
  discountPct?: number;
  originalAmount?: number;
  discountSavings?: number;
  includeLiveClass?: boolean;
  liveGroupTier?: string;
  liveMonthlyFee?: number;
  liveMonths?: number;
  liveTotalFee?: number;
  totalAmount?: number;
  status: 'pending' | 'approved' | 'rejected';
  adminNote: string;
  deliveredVia?: 'api' | 'firestore' | 'local';
  requestCode?: string;
  _firestoreSynced?: boolean;
  _pendingServerSync?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LessonCatalogItem {
  lessonId: string;
  title: string;
  course?: string;
  audience: 'Adult' | 'Kids' | string;
  accessType: 'free' | 'paid';
  price: number;
  practicePrice?: number;
  hasExercises?: boolean;
  showInLessonPage?: boolean;
  updatedBy: string;
  updatedAt?: unknown;
}

export interface UserProgress {
  uid: string;
  currentStreak: number;
  bestStreak: number;
  lastCompletedDate: string;
  streakDates: string[];
  completedLessonIds: string[];
  reminderEnabled: boolean;
  reminderTime: string;
  lastNotifiedDate: string;
  skillProgress?: Record<string, LessonSkillMap>;
  missedItems?: MissedItemEntry[];
  updatedAt?: unknown;
}

export interface SiteConfig {
  configId: string;
  heroEyebrow: string;
  heroTitleLine1: string;
  heroTitleHighlight: string;
  heroSubtitle: string;
  heroPrimaryCta: string;
  heroSecondaryCta: string;
  heroBannerUrl: string;
  siteLogoUrl: string;
  workerApiBaseUrl?: string;
  storiesLabel: string;
  storiesTitle: string;
  storiesSubtitle: string;
  reelsLabel?: string;
  reelsTitle?: string;
  reelsSubtitle?: string;
  gamesLabel: string;
  gamesTitle: string;
  gamesSubtitle: string;
  lessonsLabel: string;
  lessonsTitle: string;
  lessonsSubtitle: string;
  lessonsBadge?: string;
  lessonsCardTitle?: string;
  lessonsCardSubtitle?: string;
  lessonsCardDesc?: string;
  lessonsBullets?: string[];
  lessonsCta?: string;
  courses?: string[];
  coursePrices?: Record<string, number>;
  coursePracticePrices?: Record<string, number>;
  courseIntroVideos?: Record<string, string>;
  hiddenCourses?: string[];
  lessonPrice?: number;
  practicePrice?: number;
  pricingChart?: Record<string, any>;
  adultBadge?: string;
  adultTitle?: string;
  adultSubtitle?: string;
  adultDesc?: string;
  adultBullets?: string[];
  adultCta?: string;
  kidsBadge?: string;
  kidsTitle?: string;
  kidsSubtitle?: string;
  kidsDesc?: string;
  kidsBullets?: string[];
  kidsCta?: string;
  contactEmail: string;
  contactPhone: string;
  contactTelegram?: string;
  contactViber: string;
  footerDescription?: string;
  footerCopyright?: string;
  featuredReelIds: string[];
  featuredStoryIds: string[];
  featuredGameIds: string[];
  reelCategories?: Array<{ id: string; name: string }>;
  subjects?: Array<{
    id: string;
    name: string;
    nativeGlyph: string;
    subtitle: string;
    description: string;
    status: 'active' | 'coming_soon';
    hidden: boolean;
    order: number;
  }>;
  courseSubjects?: Record<string, string>;
  learningRanks?: Array<{
    id: string;
    name: string;
    chineseName: string;
    xpRequired: number;
    icon: string;
  }>;
  inactivityTimeoutMinutes?: number;
  updatedBy?: string;
  updatedAt?: unknown;
}

function normalizeLearningRanksClient(raw: unknown): NonNullable<SiteConfig['learningRanks']> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NonNullable<SiteConfig['learningRanks']> = [];
  const seenIds = new Set<string>();
  const seenXp = new Set<number>();
  for (let i = 0; i < raw.length; i++) {
    if (out.length >= 30) break;
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.rank || '').trim().slice(0, 48);
    if (!name) continue;
    const rawXp = Number(String(item.xpRequired ?? item.xp_required ?? item.minXp ?? '').replace(/,/g, '').trim());
    if (!Number.isFinite(rawXp) || rawXp < 0) continue;
    const xpRequired = Math.max(0, Math.min(1000000, Math.round(rawXp)));
    if (seenXp.has(xpRequired)) continue;
    let baseId = String(item.id || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    if (!baseId) {
      baseId = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || `rank-${i + 1}`;
    }
    let cleanId = baseId;
    let suffix = 2;
    while (seenIds.has(cleanId)) cleanId = `${baseId.slice(0, 42)}-${suffix++}`;
    seenIds.add(cleanId);
    seenXp.add(xpRequired);
    out.push({
      id: cleanId,
      name,
      chineseName: String(item.chineseName || item.chineseRank || item.chinese_name || '').trim().slice(0, 24),
      xpRequired,
      icon: String(item.icon || '').trim().slice(0, 8)
    });
  }
  out.sort((a, b) => a.xpRequired - b.xpRequired);
  return out;
}

function normalizeSubjectIdClient(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function normalizeSubjectsListClient(raw: unknown): NonNullable<SiteConfig['subjects']> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NonNullable<SiteConfig['subjects']> = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    if (out.length >= 60) break;
    const item = raw[i] as Record<string, unknown> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || item.title || '').trim().slice(0, 80);
    const id = normalizeSubjectIdClient(item.id || item.slug || name);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const rawStatus = String(item.status || (item.enabled === false ? 'coming_soon' : 'active')).trim().toLowerCase();
    const isActive = rawStatus === 'active' || rawStatus === 'live' || rawStatus === 'published';
    const isHidden = Boolean(
      item.hidden === true ||
        item.visible === false ||
        String(item.visibility || '').trim().toLowerCase() === 'hidden'
    );
    const rawGlyph = String(item.nativeGlyph || item.glyph || item.icon || '').trim();
    const fallbackGlyph = (name || id).slice(0, 2);
    const parsedOrder = Number(item.order);
    out.push({
      id,
      name: name || id,
      nativeGlyph: (rawGlyph || fallbackGlyph).slice(0, 12),
      subtitle: String(item.subtitle || '').trim().slice(0, 120),
      description: String(item.description || '').trim().slice(0, 320),
      status: isActive ? 'active' : 'coming_soon',
      hidden: isHidden,
      order: Number.isFinite(parsedOrder) ? Math.max(1, Math.min(999, Math.round(parsedOrder))) : i + 1
    });
  }
  out.sort((a, b) => a.order - b.order);
  return out;
}

function normalizeCourseSubjectsMapClient(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const clean: Record<string, string> = {};
  const slugToKey: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= 120) break;
    const courseKey = String(k || '').trim().slice(0, 80);
    const subjId = normalizeSubjectIdClient(v);
    if (!courseKey || !subjId) continue;
    const cSlug = courseKey.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (cSlug && slugToKey[cSlug] && slugToKey[cSlug] !== courseKey) {
      delete clean[slugToKey[cSlug]];
    }
    if (cSlug) slugToKey[cSlug] = courseKey;
    clean[courseKey] = subjId;
    count++;
  }
  return clean;
}

function normalizeReelCategoriesList(raw: unknown): Array<{ id: string; name: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Array<{ id: string; name: string }> = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const item of raw) {
    if (out.length >= 60) break;
    let rawId = '';
    let rawName = '';
    if (typeof item === 'string') {
      rawName = item.trim();
      rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    } else if (item && typeof item === 'object') {
      rawName = String((item as any).name || (item as any).label || '').trim();
      rawId = String((item as any).id || (item as any).slug || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (!rawId && rawName) {
        rawId = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
      }
      if (!rawName && rawId) rawName = rawId;
    }
    const cleanId = rawId.slice(0, 60);
    const cleanName = rawName.slice(0, 80);
    if (!cleanId || !cleanName) continue;
    const idKey = cleanId.toLowerCase();
    const nameKey = cleanName.toLowerCase();
    if (seenIds.has(idKey) || seenNames.has(nameKey)) continue;
    seenIds.add(idKey);
    seenNames.add(nameKey);
    out.push({ id: cleanId, name: cleanName });
  }
  return out;
}

export interface ExcelSyncSummary {
  baseUsersCount: number;
  overlayDeltaCount: number;
  totalMergedUsers: number;
  workbookLoaded: boolean;
  lastLoadedAt: string;
}

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  configId: 'homepage',
  heroEyebrow: 'Learn Chinese Step by Step',
  heroTitleLine1: 'Learn Chinese',
  heroTitleHighlight: 'with Confidence.',
  heroSubtitle:
    'Build your Chinese skills through pronunciation, everyday expressions, conversations, vocabulary, and practical exercises.',
  heroPrimaryCta: 'Explore Stories & Reels',
  heroSecondaryCta: 'Learning Hub',
  heroBannerUrl: 'assets/hero-banner.png',
  siteLogoUrl: 'assets/images/logo.jpeg',
  workerApiBaseUrl: '',
  storiesLabel: 'Featured Stories & Reels',
  storiesTitle: 'Stories & Reels',
  storiesSubtitle:
    'Watch bite-sized vertical video reels and engaging cultural narratives crafted for modern Mandarin learners.',
  gamesLabel: 'Interactive Practice',
  gamesTitle: 'Play & Practice Games',
  gamesSubtitle: 'Reinforce your Chinese tones, character recognition, and rapid recall through interactive gameplay.',
  lessonsLabel: 'Curriculum Pathways',
  lessonsTitle: 'Choose Your Learning Pathway',
  lessonsSubtitle:
    'Select your track to access structured lessons, native voice recordings, dialogues, and practice exercises.',
  adultBadge: 'Adults • Comprehensive',
  adultTitle: 'Mandarin for Adults & Professionals',
  adultSubtitle: '实用成人汉语 • Practical Proficiency',
  adultDesc:
    'Master practical conversation for career, travel, dining, and HSK test preparation with real-world scenarios and cultural nuance.',
  adultBullets: [
    'Everyday Living & Socializing',
    'Business Meetings & Travel Mandarin',
    'Sentence Patterns & HSK Vocabulary'
  ],
  adultCta: 'Start Learning (Adults) →',
  kidsBadge: 'Kids • Playful Immersion',
  kidsTitle: 'Chinese for Kids & Young Learners',
  kidsSubtitle: '少儿趣味中文 • Joyful Adventures',
  kidsDesc:
    'Discover the joy of Mandarin through colorful stories, playful pinyin songs, animal adventures, and interactive challenges that inspire confidence.',
  kidsBullets: [
    'Animals, Colors & Family Adventures',
    'Cheerful Pinyin Songs & Animations',
    'Reward Badges & Interactive Quizzes'
  ],
  kidsCta: 'Start Learning (Kids) →',
  contactEmail: 'jiedeedu@gmail.com',
  contactPhone: '+95 9 773 914 087',
  contactTelegram: '+95 9 773 914 087',
  contactViber: '+95 9 773 914 087',
  footerDescription:
    '杰德浯玉 — 用短片、故事、词汇和互动游戏，轻松快乐学中文。\nJiede Education — Learn Chinese step by step through short reels, stories, vocabulary, and interactive games.\nJiede Education — တိုတောင်းသော ဗီဒီယိုများ၊ ပုံပြင်များ၊ ဝေါဟာရများနှင့် ဂိမ်းများဖြင့် တရုတ်စာကို လွယ်ကူပျော်ရွှင်စွာ လေ့လာပါ။',
  footerCopyright: '© 2026 JiedeEdu. All rights reserved. Practical Chinese Learning.',
  featuredReelIds: ['cny_01', 'daily_01', 'kids_01'],
  featuredStoryIds: ['lesson-01'],
  featuredGameIds: ['game-01'],
  courses: ['HSK 2'],
  coursePrices: { 'HSK 2': 280000 },
  coursePracticePrices: { 'HSK 2': 200000 },
  courseIntroVideos: {},
  hiddenCourses: [],
  lessonPrice: 75000,
  practicePrice: 55000,
  inactivityTimeoutMinutes: 60
};

export const CONTACT_INFO = {
  email: 'jiedeedu@gmail.com',
  telegram: '+95 9 773 914 087',
  telegramUri: 'https://t.me/+959773914087'
};

export const MEMBERSHIP_PLANS = {
  monthly: {
    id: 'monthly' as const,
    name: 'Monthly All-Access',
    price: 19,
    amountLabel: '$19 / month',
    description: 'Unlock all Adult & Kids paid lessons for 30 days.'
  },
  annual: {
    id: 'annual' as const,
    name: 'Annual All-Access',
    price: 149,
    amountLabel: '$149 / year',
    description: 'Full curriculum access for 12 months (Save 35%).'
  },
  per_lesson: {
    id: 'per_lesson' as const,
    name: 'Single Lesson Pass',
    price: 9,
    amountLabel: '9 Kyat / lesson',
    description: 'Lifetime unlock for one selected paid lesson.'
  }
};

const USERS_EXCEL_PATH = 'data/users.xlsx';
const OVERLAY_STORAGE_KEY = 'linguapath_excel_overlay_v1';
const SITE_CONFIG_STORAGE_KEY = 'linguapath_site_config_v1';
const LEGACY_LOCAL_STORE_KEY = 'linguapath_local_auth_store_v1';
const SESSION_UID_STORAGE_KEY = 'linguapath_local_session_uid';
const SESSION_CACHE_KEY = 'linguapath_session_profile_cache_v1';
const API_TOKEN_STORAGE_KEY = 'linguapath_api_token';
const ADMIN_EMAIL = 'syndkyaw@gmail.com';

// Transient credentials kept strictly in module memory for active session on-demand token recovery (never stored in localStorage)
let transientSessionCreds: { email: string; password: string } | null = null;
let pendingTokenRecoveryPromise: Promise<boolean> | null = null;
let pendingSyncPromise: Promise<void> | null = null;

// --- SheetJS Typings ---
interface XlsxModuleLike {
  read: (data: ArrayBuffer | Uint8Array, opts?: { type: string }) => {
    SheetNames: string[];
    Sheets: Record<string, unknown>;
  };
  utils: {
    sheet_to_json: <T = Record<string, unknown>>(sheet: unknown, opts?: { defval?: unknown }) => T[];
    json_to_sheet: (rows: unknown[], opts?: { header?: string[] }) => unknown;
    aoa_to_sheet: (rows: unknown[][]) => unknown;
    book_new: () => { SheetNames: string[]; Sheets: Record<string, unknown> };
    book_append_sheet: (wb: unknown, sheet: unknown, name: string) => void;
  };
  writeFile: (wb: unknown, filename: string) => void;
}

function getXlsxGlobal(): XlsxModuleLike | null {
  return (window as unknown as { XLSX?: XlsxModuleLike }).XLSX || null;
}

function loadScriptTag(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.appendChild(script);
    } catch {
      resolve(false);
    }
  });
}

let xlsxLoadPromise: Promise<XlsxModuleLike | null> | null = null;
async function ensureXlsxLoaded(): Promise<XlsxModuleLike | null> {
  const existing = getXlsxGlobal();
  if (existing) return existing;
  if (!xlsxLoadPromise) {
    xlsxLoadPromise = (async () => {
      await loadScriptTag(resolveVendorAssetUrl('xlsx.full.min.js', 'vendor/xlsx.full.min.js'));
      if (getXlsxGlobal()) return getXlsxGlobal();
      await loadScriptTag('https://cdn.jsdelivr.net/npm/xlsx/dist/xlsx.full.min.js');
      return getXlsxGlobal();
    })();
  }
  const mod = await xlsxLoadPromise;
  if (!mod) xlsxLoadPromise = null;
  return mod;
}

// --- Pure Utility Functions ---

export function calculateAge(dobString?: string | null): number | null {
  if (!dobString || !/^\d{4}-\d{2}-\d{2}$/.test(dobString)) return null;
  const parts = dobString.split('-').map(Number);
  const birth = new Date(parts[0], parts[1] - 1, parts[2]);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--;
  }
  if (age < 0 || age > 125) return null;
  return age;
}

function sanitizeDocId(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_\-]+/g, '-');
  return cleaned.slice(0, 128) || 'item-' + Date.now();
}

function normalizeCourseName(raw?: unknown): string {
  const str = String(raw || '').trim();
  if (!str) return 'HSK 2';
  const compact = str.toLowerCase().replace(/[\s_-]+/g, '');
  if (compact === 'hsk1') return 'HSK 1';
  if (compact === 'hsk2') return 'HSK 2';
  if (compact === 'hsk3') return 'HSK 3';
  if (compact === 'hsk4') return 'HSK 4';
  return str.slice(0, 80);
}

function courseSlug(raw?: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
}

function getLessonCourseName(lesson?: { course?: string; courseName?: string; category?: string } | null): string {
  if (!lesson || typeof lesson !== 'object') return 'HSK 2';
  const raw = String(lesson.course || lesson.courseName || lesson.category || '').trim();
  return raw ? normalizeCourseName(raw) : 'HSK 2';
}

function normalizePlan(raw?: unknown): UserProfile['membershipPlan'] {
  const p = String(raw || 'none').trim().toLowerCase();
  if (p === 'practice_lesson' || p === 'practice-lesson') return 'practice_lesson';
  if (p === 'practice_course' || p === 'practice-course') return 'practice_course';
  if (p === 'per_lesson' || p === 'lesson') return 'per_lesson';
  if (p === 'course' || p === 'hsk') return 'course';
  if (p === 'monthly') return 'monthly';
  if (p === 'annual') return 'annual';
  return 'none';
}

function normalizeLessonIdKey(raw?: unknown): string {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]+/g, '-')
    .toLowerCase();
}

function generateRandomHex(bytes = 16): string {
  try {
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
      const arr = new Uint8Array(bytes);
      window.crypto.getRandomValues(arr);
      return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  let out = '';
  for (let i = 0; i < bytes * 2; i++) {
    out += Math.floor(Math.random() * 16).toString(16);
  }
  return out;
}

// Standard pure-JS SHA-256 fallback (for environments without crypto.subtle)
function sha256HexSync(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, '0')).join('');
}

async function computeSha256Hex(input: string): Promise<string> {
  try {
    if (window.crypto?.subtle && typeof TextEncoder !== 'undefined') {
      const data = new TextEncoder().encode(input);
      const digest = await window.crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // fallback below
  }
  return sha256HexSync(input);
}

async function createSaltedPasswordHash(password: string): Promise<string> {
  const salt = generateRandomHex(16);
  const hex = await computeSha256Hex(`${salt}:${password}`);
  return `sha256$${salt}$${hex}`;
}

async function verifyPasswordCredential(candidatePassword: string, storedCredential: string): Promise<boolean> {
  const raw = String(storedCredential ?? '');
  if (!raw) return false;
  const match = raw.match(/^sha256\$([^$]+)\$([a-f0-9]{64})$/i);
  if (match) {
    const [, salt, expectedHex] = match;
    const computedHex = await computeSha256Hex(`${salt}:${candidatePassword}`);
    return computedHex.toLowerCase() === expectedHex.toLowerCase();
  }
  // Support plain-text edits made directly in Excel (users.xlsx)
  return candidatePassword === raw;
}

function normalizePhoneCompare(raw?: unknown): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\s\-().+]+/g, '');
}

function canonicalPhoneVariants(raw?: unknown): string[] {
  const digits = String(raw ?? '').replace(/\D+/g, '');
  if (!digits) return [];
  const variants = new Set<string>([digits]);
  if (digits.startsWith('950') && digits.length >= 10) {
    const local = '0' + digits.slice(3);
    variants.add(local);
    variants.add(local.slice(1));
  } else if (digits.startsWith('95') && digits.length >= 10) {
    const local = '0' + digits.slice(2);
    variants.add(local);
    variants.add(digits.slice(2));
  } else if (digits.startsWith('0') && digits.length >= 8) {
    variants.add(digits.slice(1));
    variants.add('95' + digits.slice(1));
  }
  return Array.from(variants);
}

function phonesMatch(a?: unknown, b?: unknown): boolean {
  const normA = normalizePhoneCompare(a);
  const normB = normalizePhoneCompare(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const varsA = canonicalPhoneVariants(a);
  const varsB = new Set(canonicalPhoneVariants(b));
  return varsA.some((v) => varsB.has(v));
}

function normalizeExcelDob(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 1000 && raw < 100000) {
    const ms = Math.round((raw - 25569) * 86400 * 1000);
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  const str = String(raw).trim().replace(/\//g, '-');
  if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
    return str.slice(0, 10);
  }
  return str.slice(0, 20);
}

function normalizeBool(raw: unknown, fallback = false): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return fallback;
}

function parseCommaList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return Array.from(new Set(raw.map((x) => String(x || '').trim()).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(raw ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

function parseIsoTimestamp(val: unknown): number {
  if (typeof val !== 'string' || !val.trim()) return 0;
  const ms = Date.parse(val);
  return Number.isNaN(ms) ? 0 : ms;
}

// --- Excel Store & Local Overlay Architecture ---

interface ExcelUserRecord {
  profile: UserProfile;
  passwordHash: string;
  _syncedToBackend?: boolean;
  _pendingProfileSync?: boolean;
  _pendingLearningStateSync?: boolean;
  _adminEditedLocal?: boolean;
  _pendingGithubSync?: boolean;
  _githubSyncedAt?: number;
}

interface CancelledRequestEntry {
  requestId: string;
  userId: string;
  updatedAt: string;
}

interface DeletedUserEntry {
  uid: string;
  email: string;
  deletedAt: string;
}

interface ExcelDataset {
  users: Record<string, ExcelUserRecord>;
  requests: Record<string, SubscriptionRequest & { _pendingServerSync?: boolean }>;
  progress: Record<string, UserProgress>;
  lessonCatalog: Record<string, LessonCatalogItem>;
  cancelledRequestIds?: Record<string, CancelledRequestEntry>;
  deletedUsers?: Record<string, DeletedUserEntry>;
  siteConfig?: Partial<SiteConfig>;
}

const baseWorkbookStore: ExcelDataset & { loaded: boolean; lastLoadedAt: string; lastError: string } = {
  users: {},
  requests: {},
  progress: {},
  lessonCatalog: {},
  loaded: false,
  lastLoadedAt: '',
  lastError: ''
};

function createEmptyDataset(): ExcelDataset {
  return {
    users: {},
    requests: {},
    progress: {},
    lessonCatalog: {},
    cancelledRequestIds: {},
    deletedUsers: {}
  };
}

function isDeletedUserInDataset(datasetOrOverlay?: Partial<ExcelDataset> | null, uid?: string, email?: string): boolean {
  if (!datasetOrOverlay || !datasetOrOverlay.deletedUsers || typeof datasetOrOverlay.deletedUsers !== 'object') {
    return false;
  }
  const cleanUid = String(uid || '').trim();
  const cleanEm = String(email || '').trim().toLowerCase();
  const dMap = datasetOrOverlay.deletedUsers;
  if (cleanUid && dMap[cleanUid]) return true;
  if (cleanEm && dMap[cleanEm]) return true;
  for (const entry of Object.values(dMap)) {
    if (entry && (entry.uid === cleanUid || (cleanEm && entry.email && entry.email.toLowerCase() === cleanEm))) {
      return true;
    }
  }
  return false;
}

const AUTH_IDB_NAME = 'linguapath_auth_idb_v1';
const AUTH_IDB_STORE = 'kv';
let explicitLoggedOutFlag = false;
let authSessionEpoch = 0;

function evictNonCriticalCachesForAuth(): void {
  try {
    const backend = (typeof window !== 'undefined' ? (window as any).LinguaBackend : null) as
      | { evictNonCriticalCaches?: () => void }
      | null;
    if (backend && typeof backend.evictNonCriticalCaches === 'function') {
      backend.evictNonCriticalCaches();
      return;
    }
    const pubKeys = [
      'linguapath_pub_cache_lessons_v2',
      'linguapath_pub_cache_stories_v2',
      'linguapath_pub_cache_reels_v2',
      'linguapath_custom_lessons'
    ];
    for (const k of pubKeys) {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function safeLocalStorageSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    evictNonCriticalCachesForAuth();
    try {
      localStorage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  }
}

function safeSessionStorageGet(key: string): string {
  try {
    return typeof sessionStorage !== 'undefined' ? String(sessionStorage.getItem(key) || '') : '';
  } catch {
    return '';
  }
}

function safeSessionStorageSet(key: string, value: string | null): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (value && value.trim()) {
      sessionStorage.setItem(key, value);
    } else {
      sessionStorage.removeItem(key);
    }
  } catch {
    // ignore sessionStorage errors
  }
}

function openClientAuthIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(AUTH_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(AUTH_IDB_STORE)) {
            db.createObjectStore(AUTH_IDB_STORE);
          }
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPutAuthValue(key: string, value: unknown): Promise<void> {
  const db = await openClientAuthIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(AUTH_IDB_STORE, 'readwrite');
      const store = tx.objectStore(AUTH_IDB_STORE);
      if (value === null || value === undefined || value === '') {
        store.delete(key);
      } else {
        store.put(value, key);
      }
      tx.oncomplete = () => {
        try { db.close(); } catch {}
        resolve();
      };
      tx.onerror = () => {
        try { db.close(); } catch {}
        resolve();
      };
      tx.onabort = () => {
        try { db.close(); } catch {}
        resolve();
      };
    } catch {
      try { db.close(); } catch {}
      resolve();
    }
  });
}

async function idbGetAuthValue<T = unknown>(key: string): Promise<T | null> {
  const db = await openClientAuthIdb();
  if (!db) return null;
  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(AUTH_IDB_STORE, 'readonly');
      const store = tx.objectStore(AUTH_IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const res = req.result as T | undefined;
        try { db.close(); } catch {}
        resolve(res !== undefined ? res : null);
      };
      req.onerror = () => {
        try { db.close(); } catch {}
        resolve(null);
      };
    } catch {
      try { db.close(); } catch {}
      resolve(null);
    }
  });
}

function mirrorOverlayUsersToIdb(usersMap: Record<string, ExcelUserRecord>): void {
  if (!usersMap || typeof usersMap !== 'object') return;
  const sanitized: Record<string, ExcelUserRecord> = {};
  for (const [uid, rec] of Object.entries(usersMap)) {
    if (!rec?.profile?.email) continue;
    const rawHash = String(rec.passwordHash || '').trim();
    // Never persist raw plaintext passwords into auth mirror stores
    const safeHash = /^sha256\$[^$]+\$[a-f0-9]{64}$/i.test(rawHash) ? rawHash : '';
    sanitized[uid] = {
      profile: rec.profile,
      passwordHash: safeHash,
      _syncedToBackend: Boolean(rec._syncedToBackend),
      _pendingProfileSync: Boolean(rec._pendingProfileSync),
      _pendingLearningStateSync: Boolean(rec._pendingLearningStateSync),
      _adminEditedLocal: Boolean(rec._adminEditedLocal),
      _pendingGithubSync: Boolean(rec._pendingGithubSync),
      ...(Number(rec._githubSyncedAt) > 0 ? { _githubSyncedAt: Number(rec._githubSyncedAt) } : {})
    };
  }
  if (Object.keys(sanitized).length > 0) {
    void idbPutAuthValue('overlayUsers', sanitized);
  }
}

function readOverlayStore(): ExcelDataset {
  const empty = createEmptyDataset();
  try {
    const raw = localStorage.getItem(OVERLAY_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ExcelDataset>;
      let cfg = parsed?.siteConfig && typeof parsed.siteConfig === 'object' ? parsed.siteConfig : undefined;
      if (!cfg) {
        try {
          const backupRaw = localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
          if (backupRaw) {
            cfg = JSON.parse(backupRaw) as Partial<SiteConfig>;
          }
        } catch (_) {}
      }
      return {
        users: parsed?.users && typeof parsed.users === 'object' ? parsed.users : {},
        requests: parsed?.requests && typeof parsed.requests === 'object' ? parsed.requests : {},
        progress: parsed?.progress && typeof parsed.progress === 'object' ? parsed.progress : {},
        lessonCatalog:
          parsed?.lessonCatalog && typeof parsed.lessonCatalog === 'object' ? parsed.lessonCatalog : {},
        cancelledRequestIds:
          parsed?.cancelledRequestIds && typeof parsed.cancelledRequestIds === 'object'
            ? parsed.cancelledRequestIds
            : {},
        deletedUsers:
          parsed?.deletedUsers && typeof parsed.deletedUsers === 'object'
            ? parsed.deletedUsers
            : {},
        siteConfig: cfg
      };
    }

    // Try standalone site config backup if overlay store is empty
    let backupCfg: Partial<SiteConfig> | undefined;
    try {
      const backupRaw = localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
      if (backupRaw) {
        backupCfg = JSON.parse(backupRaw) as Partial<SiteConfig>;
      }
    } catch (_) {}

    // Smoothly migrate any earlier local-mode browser registrations if present
    const legacyRaw = localStorage.getItem(LEGACY_LOCAL_STORE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as {
        users?: Record<string, { profile: UserProfile; salt?: string; passwordHash?: string }>;
        requests?: SubscriptionRequest[];
        progress?: Record<string, UserProgress>;
        lessonCatalog?: Record<string, LessonCatalogItem>;
        siteConfig?: Partial<SiteConfig>;
      };
      const migrated: ExcelDataset = createEmptyDataset();
      if (legacy.users) {
        for (const [uid, entry] of Object.entries(legacy.users)) {
          if (entry?.profile?.email) {
            const formattedHash =
              entry.salt && entry.passwordHash && !String(entry.passwordHash).startsWith('sha256$')
                ? `sha256$${entry.salt}$${entry.passwordHash}`
                : String(entry.passwordHash || '');
            migrated.users[uid] = { profile: entry.profile, passwordHash: formattedHash };
          }
        }
      }
      if (Array.isArray(legacy.requests)) {
        for (const req of legacy.requests) {
          if (req?.requestId) migrated.requests[req.requestId] = req;
        }
      }
      if (legacy.progress) migrated.progress = legacy.progress;
      if (legacy.lessonCatalog) migrated.lessonCatalog = legacy.lessonCatalog;
      migrated.siteConfig = legacy.siteConfig || backupCfg;
      return migrated;
    }
    if (backupCfg) {
      empty.siteConfig = backupCfg;
    }
  } catch {
    // ignore storage errors
  }
  return empty;
}

function writeOverlayStore(overlay: ExcelDataset): void {
  const serialized = JSON.stringify(overlay);
  if (!safeLocalStorageSetItem(OVERLAY_STORAGE_KEY, serialized)) {
    // Even if localStorage stays tight on WebKit, drop inline siteConfig from overlay copy and save users/requests/progress
    try {
      const leanOverlay = { ...overlay, siteConfig: undefined };
      safeLocalStorageSetItem(OVERLAY_STORAGE_KEY, JSON.stringify(leanOverlay));
    } catch (err) {
      console.warn('Could not write full overlay store to localStorage:', err);
    }
  }
  if (overlay?.users && Object.keys(overlay.users).length > 0) {
    mirrorOverlayUsersToIdb(overlay.users);
  }
  if (overlay && overlay.siteConfig) {
    safeLocalStorageSetItem(SITE_CONFIG_STORAGE_KEY, JSON.stringify(overlay.siteConfig));
  }
}

function getSessionUid(): string | null {
  try {
    const val = localStorage.getItem(SESSION_UID_STORAGE_KEY);
    if (val && val.trim()) return val.trim();
  } catch {
    // fall back to sessionStorage
  }
  const sVal = safeSessionStorageGet(SESSION_UID_STORAGE_KEY).trim();
  if (sVal) {
    safeLocalStorageSetItem(SESSION_UID_STORAGE_KEY, sVal);
    return sVal;
  }
  return null;
}

function setSessionUid(uid: string | null): void {
  if (uid && uid.trim()) {
    const cleanUid = uid.trim();
    explicitLoggedOutFlag = false;
    safeLocalStorageSetItem(SESSION_UID_STORAGE_KEY, cleanUid);
    safeSessionStorageSet(SESSION_UID_STORAGE_KEY, cleanUid);
    void idbPutAuthValue('sessionUid', cleanUid);
  } else {
    try {
      localStorage.removeItem(SESSION_UID_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    safeSessionStorageSet(SESSION_UID_STORAGE_KEY, null);
    void idbPutAuthValue('sessionUid', null);
  }
}

function getApiToken(): string {
  try {
    const val = localStorage.getItem(API_TOKEN_STORAGE_KEY);
    if (val && val.trim()) return val.trim();
  } catch {
    // fall back to sessionStorage
  }
  const sTok = safeSessionStorageGet(API_TOKEN_STORAGE_KEY).trim();
  if (sTok) {
    safeLocalStorageSetItem(API_TOKEN_STORAGE_KEY, sTok);
    return sTok;
  }
  return '';
}

function setApiToken(token: string | null): void {
  if (token && token.trim()) {
    const cleanTok = token.trim();
    safeLocalStorageSetItem(API_TOKEN_STORAGE_KEY, cleanTok);
    safeSessionStorageSet(API_TOKEN_STORAGE_KEY, cleanTok);
    void idbPutAuthValue('apiToken', cleanTok);
  } else {
    try {
      localStorage.removeItem(API_TOKEN_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    safeSessionStorageSet(API_TOKEN_STORAGE_KEY, null);
    void idbPutAuthValue('apiToken', null);
  }
}

const BROWSER_DEVICE_ID_KEY = 'linguapath_browser_device_id_v1';
const ACTIVE_SESSION_ID_KEY = 'linguapath_active_session_id_v1';
const SESSION_KICKED_NOTICE_KEY = 'linguapath_kicked_notice_v1';

interface ClientDeviceMeta {
  deviceId: string;
  deviceName: string;
  browserName: string;
}

interface ActiveSessionSummary {
  sessionId?: string;
  deviceId?: string;
  deviceName: string;
  browserName: string;
  loggedInAt: string;
}

function getOrCreateBrowserDeviceId(): string {
  try {
    const existing = localStorage.getItem(BROWSER_DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,128}$/.test(existing.trim())) {
      return existing.trim();
    }
  } catch {
    // ignore storage read error
  }
  let rand = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      rand = Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // ignore
  }
  if (!rand) {
    rand = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  const generated = `dev_${rand}`;
  safeLocalStorageSetItem(BROWSER_DEVICE_ID_KEY, generated);
  return generated;
}

function detectClientBrowserAndDevice(): { browserName: string; deviceName: string } {
  if (typeof navigator === 'undefined') {
    return { browserName: 'Web Browser', deviceName: 'Desktop' };
  }
  const ua = String(navigator.userAgent || '');
  const uaData = (navigator as any).userAgentData;
  const brands: string[] = Array.isArray(uaData?.brands)
    ? uaData.brands.map((b: any) => String(b?.brand || ''))
    : [];

  let browserName = 'Web Browser';
  if (/Edg\//i.test(ua) || brands.some((b) => /Edge/i.test(b))) {
    browserName = 'Microsoft Edge';
  } else if (/OPR\/|Opera/i.test(ua) || brands.some((b) => /Opera/i.test(b))) {
    browserName = 'Opera';
  } else if (/SamsungBrowser/i.test(ua)) {
    browserName = 'Samsung Internet';
  } else if ((navigator as any).brave || brands.some((b) => /Brave/i.test(b))) {
    browserName = 'Brave';
  } else if (/Firefox\/|FxiOS/i.test(ua)) {
    browserName = 'Firefox';
  } else if (/CriOS|Chrome\//i.test(ua) && !/Chromium/i.test(ua)) {
    browserName = 'Chrome';
  } else if (/Safari\//i.test(ua) && !/Chrome\/|CriOS/i.test(ua)) {
    browserName = 'Safari';
  }

  let deviceName = 'Desktop';
  const platform = String(uaData?.platform || navigator.platform || '');
  if (/iPhone/i.test(ua)) {
    deviceName = 'iPhone';
  } else if (/iPad/i.test(ua) || (/Mac/i.test(platform) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1)) {
    deviceName = 'iPad';
  } else if (/Android/i.test(ua)) {
    deviceName = /Mobile/i.test(ua) ? 'Android Phone' : 'Android Tablet';
  } else if (/Macintosh|Mac OS X|macOS/i.test(ua) || /Mac/i.test(platform)) {
    deviceName = 'Mac';
  } else if (/Windows/i.test(ua) || /Win/i.test(platform)) {
    deviceName = 'Windows PC';
  } else if (/CrOS/i.test(ua)) {
    deviceName = 'Chromebook';
  } else if (/Linux/i.test(ua) || /Linux/i.test(platform)) {
    deviceName = 'Linux PC';
  }

  return { browserName, deviceName };
}

function getClientDeviceMeta(): ClientDeviceMeta {
  const { browserName, deviceName } = detectClientBrowserAndDevice();
  return {
    deviceId: getOrCreateBrowserDeviceId(),
    deviceName,
    browserName
  };
}

function getActiveSessionId(): string {
  try {
    const val = localStorage.getItem(ACTIVE_SESSION_ID_KEY);
    if (val && val.trim()) return val.trim();
  } catch {
    // ignore
  }
  return safeSessionStorageGet(ACTIVE_SESSION_ID_KEY).trim();
}

function setActiveSessionId(sid: string | null): void {
  if (sid && sid.trim()) {
    const clean = sid.trim();
    safeLocalStorageSetItem(ACTIVE_SESSION_ID_KEY, clean);
    safeSessionStorageSet(ACTIVE_SESSION_ID_KEY, clean);
  } else {
    try {
      localStorage.removeItem(ACTIVE_SESSION_ID_KEY);
    } catch {
      // ignore
    }
    safeSessionStorageSet(ACTIVE_SESSION_ID_KEY, null);
  }
}

function isSingleDeviceEnforcedForRole(role?: unknown, email?: unknown): boolean {
  return normalizeUserRole(role, email) !== 'admin';
}

interface CachedSessionSnapshot {
  user: AuthUserSummary | null;
  profile: UserProfile | null;
  myRequests: SubscriptionRequest[];
  userProgress: UserProgress | null;
  rbac?: any;
  updatedAt: string;
}

function readSessionCache(): CachedSessionSnapshot | null {
  try {
    let raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) {
      raw = safeSessionStorageGet(SESSION_CACHE_KEY);
      if (raw) {
        safeLocalStorageSetItem(SESSION_CACHE_KEY, raw);
      }
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSessionSnapshot>;
    if (!parsed || typeof parsed !== 'object' || !parsed.profile?.uid || !parsed.profile?.email) {
      return null;
    }
    return {
      user: parsed.user || {
        uid: parsed.profile.uid,
        email: parsed.profile.email,
        displayName: parsed.profile.username,
        role: parsed.profile.role,
        mustChangePassword: Boolean(parsed.profile.mustChangePassword)
      },
      profile: parsed.profile,
      myRequests: Array.isArray(parsed.myRequests) ? parsed.myRequests : [],
      userProgress: parsed.userProgress || null,
      rbac: parsed.rbac && typeof parsed.rbac === 'object' ? parsed.rbac : null,
      updatedAt: String(parsed.updatedAt || '')
    };
  } catch {
    return null;
  }
}

function saveSessionCache(): void {
  try {
    if (explicitLoggedOutFlag || !state.user?.uid || !state.profile?.uid || !state.profile?.email) return;
    const snap: CachedSessionSnapshot = {
      user: state.user,
      profile: state.profile,
      myRequests: Array.isArray(state.myRequests) ? state.myRequests : [],
      userProgress: state.userProgress,
      rbac: state.rbac || null,
      updatedAt: new Date().toISOString()
    };
    const serialized = JSON.stringify(snap);
    safeLocalStorageSetItem(SESSION_CACHE_KEY, serialized);
    safeSessionStorageSet(SESSION_CACHE_KEY, serialized);
    void idbPutAuthValue('sessionCache', snap);
  } catch {
    // ignore storage errors
  }
}

function clearSessionCache(): void {
  try {
    localStorage.removeItem(SESSION_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
  safeSessionStorageSet(SESSION_CACHE_KEY, null);
  void idbPutAuthValue('sessionCache', null);
}

function setTransientSessionCredentials(email?: string | null, password?: string | null): void {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');
  if (cleanEmail && rawPassword) {
    transientSessionCreds = { email: cleanEmail, password: rawPassword };
  } else {
    transientSessionCreds = null;
  }
}

function getBackendBridge(): { lb: any; hasBackend: boolean; isStaticHost: boolean } {
  const lb = typeof window !== 'undefined' ? (window as any).LinguaBackend : null;
  const isStaticHost = lb && typeof lb.isStaticGithubHost === 'function' ? Boolean(lb.isStaticGithubHost()) : false;
  const hasBackend = lb && typeof lb.hasBackend === 'function' ? Boolean(lb.hasBackend()) : !isStaticHost;
  return { lb, hasBackend, isStaticHost };
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

function isAbortLikeError(err: unknown): boolean {
  if (!err) return false;
  const name = String((err as any)?.name || '');
  const msg = String((err as any)?.message || err || '');
  return name === 'AbortError' || /abort/i.test(msg);
}

function makeClientTimeoutError(timeoutMs: number): Error {
  const sec = Math.max(1, Math.round((Number(timeoutMs) || 15000) / 1000));
  const err = new Error(`Server request timed out after ${sec}s. Please check your internet connection and try again.`) as Error & {
    code?: string;
    isTimeout?: boolean;
  };
  err.code = 'TIMEOUT';
  err.isTimeout = true;
  return err;
}

async function performFetchWithRetry(
  url: string,
  init: RequestInit,
  retries = 2,
  timeoutMs = 15000
): Promise<Response> {
  const { lb } = getBackendBridge();
  if (lb && typeof lb.fetchWithRetry === 'function' && !init.signal) {
    return await lb.fetchWithRetry(url, init, { retries, timeoutMs, baseDelayMs: 250 });
  }
  let lastErr: unknown = null;
  let lastRes: Response | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = typeof AbortController !== 'undefined' && !init.signal ? new AbortController() : null;
    let timedOut = false;
    const timer = controller
      ? setTimeout(() => {
          timedOut = true;
          try {
            controller.abort();
          } catch {
            // ignore abort error
          }
        }, timeoutMs)
      : null;
    try {
      const res = await fetch(url, {
        ...init,
        cache: init.cache || 'no-store',
        signal: init.signal || (controller ? controller.signal : undefined)
      });
      if (timer) clearTimeout(timer);
      lastRes = res;
      if (!isTransientHttpStatus(res.status) || attempt === retries || init.signal?.aborted) {
        return res;
      }
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (timedOut || (isAbortLikeError(err) && !init.signal?.aborted)) {
        lastErr = makeClientTimeoutError(timeoutMs);
      } else {
        lastErr = err;
      }
      if (attempt === retries || init.signal?.aborted) {
        throw lastErr;
      }
    }
    const waitMs = 250 * Math.pow(2, attempt) + Math.floor(Math.random() * 110);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  if (lastRes) return lastRes;
  throw lastErr instanceof Error ? lastErr : new Error('Network request failed.');
}

async function backendApiFetch(
  path: string,
  init: RequestInit = {},
  options: { retries?: number; timeoutMs?: number; _retriedDefaultWorker?: boolean } = {}
): Promise<{ ok: boolean; status: number; data: any; rawText: string; isHtml: boolean }> {
  let { lb, isStaticHost } = getBackendBridge();
  if (isStaticHost && lb && !lb.getApiBase?.() && typeof lb.ensureWorkerBaseResolved === 'function') {
    await lb.ensureWorkerBaseResolved(1000).catch(() => {});
    lb = getBackendBridge().lb;
  }
  const relPath = path.startsWith('/') ? path : `/${path}`;
  const rawCandidates: string[] =
    lb && typeof lb.getApiBaseCandidates === 'function'
      ? lb.getApiBaseCandidates()
      : [
          lb && typeof lb.getApiBase === 'function'
            ? lb.getApiBase()
            : isStaticHost
            ? 'https://api.jiede-edu.com'
            : '',
          ...(isStaticHost ? ['https://edu-learning-hub.suyi-huper.workers.dev'] : [])
        ];
  const candidates = Array.from(
    new Set(
      (options._retriedDefaultWorker
        ? ['https://api.jiede-edu.com', (lb && lb.DEFAULT_WORKER_URL) || 'https://edu-learning-hub.suyi-huper.workers.dev']
        : rawCandidates
      ).map((c) => String(c || '').replace(/\/+$/, ''))
    )
  );
  if (candidates.length === 0) {
    candidates.push(isStaticHost ? 'https://api.jiede-edu.com' : '');
  }

  const token = getApiToken();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined)
  };
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (typeof init.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const methodUpper = String(init.method || 'GET').toUpperCase();
  const isWriteMethod = methodUpper === 'POST' || methodUpper === 'PUT' || methodUpper === 'PATCH' || methodUpper === 'DELETE';
  const retries = typeof options.retries === 'number' ? options.retries : 1;
  const isFormDataBody = typeof FormData !== 'undefined' && init.body instanceof FormData;
  const timeoutMs =
    typeof options.timeoutMs === 'number'
      ? options.timeoutMs
      : isFormDataBody
      ? 60000
      : isWriteMethod
      ? 25000
      : 15000;
  let lastErr: any = null;
  let lastHtmlResult: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
  let lastGatewayResult: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;

  for (let idx = 0; idx < candidates.length; idx++) {
    const baseOrigin = candidates[idx];
    const url = baseOrigin ? `${baseOrigin}${relPath}` : relPath;
    const hasMoreCandidates = idx < candidates.length - 1;
    const perOriginTimeout = hasMoreCandidates
      ? Math.min(timeoutMs, isFormDataBody ? 30000 : isWriteMethod ? 10000 : 8000)
      : isWriteMethod
      ? Math.max(timeoutMs, 18000)
      : timeoutMs;
    const perOriginRetries = hasMoreCandidates ? 0 : retries;
    try {
      const res = await performFetchWithRetry(
        url,
        {
          ...init,
          cache: 'no-store',
          headers
        },
        perOriginRetries,
        perOriginTimeout
      );
      const rawText = await res.text().catch(() => '');
      const trimmed = rawText.trim();
      const ctype = String(res.headers.get('content-type') || '').toLowerCase();
      const isHtml = ctype.includes('text/html') || /^<(?:!doctype|html)/i.test(trimmed);
      if (isHtml) {
        lastHtmlResult = {
          ok: false,
          status: res.status || 404,
          rawText,
          isHtml: true,
          data: {
            success: false,
            error: 'Cloudflare backend is currently unavailable (received HTML instead of JSON).'
          }
        };
        continue;
      }
      let parsed: any = null;
      if (trimmed) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          parsed = null;
        }
      }
      if (hasMoreCandidates && (res.status === 502 || res.status === 503 || res.status === 504)) {
        lastGatewayResult = {
          ok: false,
          status: res.status,
          rawText,
          isHtml: false,
          data: parsed || { success: false, error: `Gateway error (HTTP ${res.status})` }
        };
        continue;
      }
      if (baseOrigin && lb && typeof lb.markReachableApiOrigin === 'function' && (res.ok || parsed)) {
        lb.markReachableApiOrigin(baseOrigin);
      }
      if (
        res.status === 401 &&
        parsed &&
        parsed.code === 'session-superseded' &&
        !relPath.startsWith('/api/auth/login') &&
        !relPath.startsWith('/api/auth/logout') &&
        state.user &&
        !getComputedAdmin()
      ) {
        void forceSignOutSessionSuperseded(parsed.activeSession || null);
      }
      return {
        ok: res.ok && Boolean(parsed),
        status: res.status,
        rawText,
        isHtml: false,
        data: parsed || (!res.ok && trimmed ? { success: false, error: trimmed.slice(0, 300) } : null)
      };
    } catch (err) {
      if (init.signal?.aborted) {
        throw err;
      }
      lastErr = err;
    }
  }

  if (lastGatewayResult) {
    return lastGatewayResult;
  }
  if (lastHtmlResult) {
    return lastHtmlResult;
  }
  throw lastErr || new Error('Cloudflare backend is currently unreachable.');
}

function firestoreTimestampToIso(val: unknown): string {
  if (!val) return '';
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'object' && val !== null && typeof (val as { toDate?: () => Date }).toDate === 'function') {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return '';
    }
  }
  return typeof val === 'string' ? val : '';
}

function parseRegistrationMs(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;
  if (val instanceof Timestamp) {
    const ms = val.toDate().getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  if (typeof val === 'object') {
    const v = val as { toDate?: () => Date; seconds?: unknown; nanoseconds?: unknown };
    if (typeof v.toDate === 'function') {
      try {
        const ms = v.toDate().getTime();
        return Number.isFinite(ms) && ms > 0 ? ms : 0;
      } catch {
        return 0;
      }
    }
    if (typeof v.seconds === 'number' && Number.isFinite(v.seconds)) {
      const ms = v.seconds * 1000 + Math.round((Number(v.nanoseconds) || 0) / 1e6);
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    }
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val > 20000 && val < 100000) {
      const excelMs = Math.round((val - 25569) * 86400 * 1000);
      return Number.isFinite(excelMs) && excelMs > 0 ? excelMs : 0;
    }
    if (val > 1e11) return val;
    return 0;
  }
  const s = String(val).trim();
  if (!s) return 0;
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const num = Number(s);
    if (num > 20000 && num < 100000) {
      const excelMs = Math.round((num - 25569) * 86400 * 1000);
      return Number.isFinite(excelMs) && excelMs > 0 ? excelMs : 0;
    }
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function pickEarliestRegistrationIso(...candidates: unknown[]): string {
  let bestMs = Infinity;
  for (const c of candidates) {
    const ms = parseRegistrationMs(c);
    if (ms > 0 && ms < bestMs) {
      bestMs = ms;
    }
  }
  return Number.isFinite(bestMs) && bestMs < Infinity ? new Date(bestMs).toISOString() : '';
}

async function fetchSiteConfigFromFirestore(): Promise<Partial<SiteConfig> | null> {
  try {
    const ref = doc(firestoreDb, 'siteConfig', 'homepage');
    const reachable = await probeFirestoreReachable();
    let snap: any = null;
    if (!reachable || firestoreOfflineDetected || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      snap = await getDocFromCache(ref).catch(() => null);
    } else {
      let timedOut = false;
      try {
        snap = await Promise.race([
          getDoc(ref),
          new Promise<null>((resolve) =>
            setTimeout(() => {
              timedOut = true;
              resolve(null);
            }, 5000)
          )
        ]);
        if (timedOut) {
          await markFirestoreOffline();
          snap = await getDocFromCache(ref).catch(() => null);
        } else {
          firestoreOfflineDetected = false;
        }
      } catch (serverErr) {
        const sMsg = serverErr instanceof Error ? serverErr.message : String(serverErr || '');
        if (/client is offline|unavailable|could not reach/i.test(sMsg)) {
          await markFirestoreOffline();
        }
        snap = await getDocFromCache(ref).catch(() => null);
      }
    }
    if (!snap || !snap.exists()) return null;
    const raw = snap.data() as Record<string, unknown>;
    return {
      ...raw,
      updatedAt: firestoreTimestampToIso(raw.updatedAt)
    } as Partial<SiteConfig>;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg && !/offline|unavailable|permission|not-found|no document/i.test(msg)) {
      console.warn('Firestore siteConfig read skipped:', msg);
    }
    return null;
  }
}

async function fetchLessonCatalogFromFirestore(): Promise<Record<string, LessonCatalogItem> | null> {
  try {
    if (firestoreOfflineDetected || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      return null;
    }
    const reachable = await probeFirestoreReachable();
    if (!reachable) return null;
    const snap = await Promise.race([
      getDocs(collection(firestoreDb, 'lessonCatalog')),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))
    ]);
    if (!snap || typeof (snap as any).forEach !== 'function') return null;
    const out: Record<string, LessonCatalogItem> = {};
    (snap as any).forEach((docSnap: any) => {
      const raw = docSnap?.data ? (docSnap.data() as Record<string, unknown>) : null;
      if (!raw) return;
      const lessonId = sanitizeDocId(String(raw.lessonId || docSnap.id || ''));
      if (!lessonId) return;
      const rawPrac = Number(raw.practicePrice);
      out[lessonId] = {
        lessonId,
        title: String(raw.title || lessonId).trim(),
        course: raw.course ? normalizeCourseName(raw.course) : undefined,
        audience: String(raw.audience || '').trim().toLowerCase() === 'kids' ? 'Kids' : 'Adult',
        accessType: String(raw.accessType || '').trim().toLowerCase() === 'paid' ? 'paid' : 'free',
        price: Math.max(0, Number(raw.price) || 0),
        practicePrice: Number.isFinite(rawPrac) && rawPrac > 0 ? Math.round(rawPrac) : 0,
        ...(typeof raw.hasExercises === 'boolean' ? { hasExercises: raw.hasExercises } : {}),
        ...(typeof raw.showInLessonPage === 'boolean' ? { showInLessonPage: raw.showInLessonPage } : {}),
        updatedBy: String(raw.updatedBy || ''),
        updatedAt: firestoreTimestampToIso(raw.updatedAt)
      };
    });
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

let firebasePasswordAuthDisabled = false;

async function ensureFirebaseAuthSession(
  email: string,
  password: string,
  displayName?: string,
  mode: 'login' | 'register' = 'login'
): Promise<void> {
  try {
    if (!email || !password || firebasePasswordAuthDisabled) return;
    if (firebaseAuth.currentUser && String(firebaseAuth.currentUser.email || '').toLowerCase() === email.toLowerCase()) {
      return;
    }
    try {
      await signInWithEmailAndPassword(firebaseAuth, email, password);
    } catch (signErr: any) {
      const code = String(signErr?.code || '');
      const msg = String(signErr?.message || '');
      if (code === 'auth/operation-not-allowed' || /PASSWORD_LOGIN_DISABLED|OPERATION_NOT_ALLOWED/i.test(msg)) {
        firebasePasswordAuthDisabled = true;
        return;
      }
      if (mode === 'register' || code === 'auth/user-not-found' || code === 'auth/invalid-credential') {
        try {
          const cred = await createUserWithEmailAndPassword(firebaseAuth, email, password);
          if (displayName && cred.user) {
            await fbUpdateProfile(cred.user, { displayName }).catch(() => {});
          }
        } catch (createErr: any) {
          const cCode = String(createErr?.code || '');
          const cMsg = String(createErr?.message || '');
          if (cCode === 'auth/operation-not-allowed' || /PASSWORD_LOGIN_DISABLED|OPERATION_NOT_ALLOWED/i.test(cMsg)) {
            firebasePasswordAuthDisabled = true;
          }
        }
      }
    }
  } catch {
    // Firebase Auth mirror must never break backend auth
  }
}

const FIRESTORE_ADMIN_CHECK_TIMEOUT_MS = 5000;
const FIRESTORE_WRITE_TIMEOUT_MS = 12000;
const FIRESTORE_WORKBOOK_MAX_BYTES = 920000;

async function withFirestoreTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Firebase Cloud timed out after ${Math.round(timeoutMs / 1000)}s (${label}).`));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function canWriteFirestoreAsAdmin(): Promise<boolean> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) return false;
  const fbEmail = String(fbUser.email || '').trim().toLowerCase();
  if (fbEmail === ADMIN_EMAIL && fbUser.emailVerified) {
    try {
      const admRef = doc(firestoreDb, 'admins', fbUser.uid);
      const admSnap = await withFirestoreTimeout(getDoc(admRef), FIRESTORE_ADMIN_CHECK_TIMEOUT_MS, 'admin verify');
      if (!admSnap.exists()) {
        await withFirestoreTimeout(
          setDoc(admRef, {
            uid: fbUser.uid,
            email: fbEmail,
            grantedAt: serverTimestamp()
          }),
          FIRESTORE_ADMIN_CHECK_TIMEOUT_MS,
          'admin allowlist'
        );
      }
      return true;
    } catch {
      return true;
    }
  }
  try {
    const admSnap = await withFirestoreTimeout(
      getDoc(doc(firestoreDb, 'admins', fbUser.uid)),
      FIRESTORE_ADMIN_CHECK_TIMEOUT_MS,
      'admin check'
    );
    return admSnap.exists();
  } catch {
    return false;
  }
}

async function syncSiteConfigToFirestoreDetailed(
  rawCfg: Partial<SiteConfig> | SiteConfig
): Promise<{ ok: boolean; error?: string; needsGoogleAuth?: boolean }> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Sign in with Google (syndkyaw@gmail.com) once to sync Site Settings to Firebase Cloud.'
    };
  }
  const reachable = await probeFirestoreReachable(true);
  if (firestoreOfflineDetected || !reachable) {
    return { ok: false, error: 'Firebase Cloud is currently unreachable.' };
  }
  const allowed = await canWriteFirestoreAsAdmin();
  if (!allowed) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Google Admin account (syndkyaw@gmail.com) verification is required for Firebase Cloud.'
    };
  }

  try {
    const cfg = normalizeSiteConfig(rawCfg);
    const str = (val: unknown, maxLen: number, fallback = ''): string => {
      const s = typeof val === 'string' ? val.trim() : '';
      return (s || fallback).slice(0, maxLen);
    };
    const strList = (val: unknown, maxItems: number, maxItemLen: number, fallback: string[] = []): string[] => {
      if (!Array.isArray(val)) return fallback.slice(0, maxItems);
      return val
        .map((item) => (typeof item === 'string' ? item.trim().slice(0, maxItemLen) : ''))
        .filter(Boolean)
        .slice(0, maxItems);
    };
    const capNumberMap = (val: unknown, fallback: Record<string, number>): Record<string, number> => {
      const src = val && typeof val === 'object' ? (val as Record<string, unknown>) : fallback;
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(src)) {
        if (Object.keys(out).length >= 50) break;
        const key = String(k || '').trim().slice(0, 80);
        const num = Number(v);
        if (!key || !Number.isFinite(num) || num < 0) continue;
        out[key] = Math.min(10000000, Math.round(num));
      }
      return Object.keys(out).length > 0 ? out : fallback;
    };
    const capStringMap = (val: unknown): Record<string, string> => {
      if (!val || typeof val !== 'object') return {};
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        if (Object.keys(out).length >= 50) break;
        const key = String(k || '').trim().slice(0, 80);
        const url = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
        if (!key || !url) continue;
        out[key] = url;
      }
      return out;
    };

    const safeLogoUrl =
      /^data:/i.test(cfg.siteLogoUrl) && cfg.siteLogoUrl.length > 1950
        ? DEFAULT_SITE_CONFIG.siteLogoUrl
        : String(cfg.siteLogoUrl || '').slice(0, 1950);
    const safeBannerUrl =
      /^data:/i.test(cfg.heroBannerUrl) && cfg.heroBannerUrl.length > 480
        ? DEFAULT_SITE_CONFIG.heroBannerUrl
        : String(cfg.heroBannerUrl || DEFAULT_SITE_CONFIG.heroBannerUrl).slice(0, 480);

    const firestoreDoc: Record<string, unknown> = {
      configId: 'homepage',
      heroEyebrow: str(cfg.heroEyebrow, 100, DEFAULT_SITE_CONFIG.heroEyebrow),
      heroTitleLine1: str(cfg.heroTitleLine1, 120, DEFAULT_SITE_CONFIG.heroTitleLine1),
      heroTitleHighlight: str(cfg.heroTitleHighlight, 120, DEFAULT_SITE_CONFIG.heroTitleHighlight),
      heroSubtitle: str(cfg.heroSubtitle, 400, DEFAULT_SITE_CONFIG.heroSubtitle),
      heroPrimaryCta: str(cfg.heroPrimaryCta, 60, DEFAULT_SITE_CONFIG.heroPrimaryCta),
      heroSecondaryCta: str(cfg.heroSecondaryCta, 60, DEFAULT_SITE_CONFIG.heroSecondaryCta),
      heroBannerUrl: safeBannerUrl,
      siteLogoUrl: safeLogoUrl,
      workerApiBaseUrl: str(cfg.workerApiBaseUrl, 290, ''),
      storiesLabel: str(cfg.storiesLabel, 100, DEFAULT_SITE_CONFIG.storiesLabel),
      storiesTitle: str(cfg.storiesTitle, 120, DEFAULT_SITE_CONFIG.storiesTitle),
      storiesSubtitle: str(cfg.storiesSubtitle, 400, DEFAULT_SITE_CONFIG.storiesSubtitle),
      reelsLabel: str(cfg.reelsLabel, 100, 'Short Reels'),
      reelsTitle: str(cfg.reelsTitle, 120, 'Short Reels'),
      reelsSubtitle: str(cfg.reelsSubtitle, 400, ''),
      gamesLabel: str(cfg.gamesLabel, 100, DEFAULT_SITE_CONFIG.gamesLabel),
      gamesTitle: str(cfg.gamesTitle, 120, DEFAULT_SITE_CONFIG.gamesTitle),
      gamesSubtitle: str(cfg.gamesSubtitle, 400, DEFAULT_SITE_CONFIG.gamesSubtitle),
      lessonsLabel: str(cfg.lessonsLabel, 100, DEFAULT_SITE_CONFIG.lessonsLabel),
      lessonsTitle: str(cfg.lessonsTitle, 120, DEFAULT_SITE_CONFIG.lessonsTitle),
      lessonsSubtitle: str(cfg.lessonsSubtitle, 400, DEFAULT_SITE_CONFIG.lessonsSubtitle),
      lessonsBadge: str(cfg.lessonsBadge, 100, ''),
      lessonsCardTitle: str(cfg.lessonsCardTitle, 140, ''),
      lessonsCardSubtitle: str(cfg.lessonsCardSubtitle, 140, ''),
      lessonsCardDesc: str(cfg.lessonsCardDesc, 400, ''),
      lessonsBullets: strList(cfg.lessonsBullets, 6, 140, []),
      lessonsCta: str(cfg.lessonsCta, 80, ''),
      courses: strList(cfg.courses, 50, 80, ['HSK 2']),
      coursePrices: capNumberMap(cfg.coursePrices, { 'HSK 2': 280000 }),
      coursePracticePrices: capNumberMap(cfg.coursePracticePrices, { 'HSK 2': 200000 }),
      courseIntroVideos: capStringMap(cfg.courseIntroVideos),
      hiddenCourses: strList(cfg.hiddenCourses, 50, 80, []),
      lessonPrice:
        typeof cfg.lessonPrice === 'number' && Number.isFinite(cfg.lessonPrice) && cfg.lessonPrice >= 0
          ? Math.min(10000000, Math.round(cfg.lessonPrice))
          : 75000,
      practicePrice:
        typeof cfg.practicePrice === 'number' && Number.isFinite(cfg.practicePrice) && cfg.practicePrice >= 0
          ? Math.min(10000000, Math.round(cfg.practicePrice))
          : 55000,
      adultBadge: str(cfg.adultBadge, 80, ''),
      adultTitle: str(cfg.adultTitle, 140, ''),
      adultSubtitle: str(cfg.adultSubtitle, 140, ''),
      adultDesc: str(cfg.adultDesc, 400, ''),
      adultBullets: strList(cfg.adultBullets, 6, 140, []),
      adultCta: str(cfg.adultCta, 80, ''),
      kidsBadge: str(cfg.kidsBadge, 80, ''),
      kidsTitle: str(cfg.kidsTitle, 140, ''),
      kidsSubtitle: str(cfg.kidsSubtitle, 140, ''),
      kidsDesc: str(cfg.kidsDesc, 400, ''),
      kidsBullets: strList(cfg.kidsBullets, 6, 140, []),
      kidsCta: str(cfg.kidsCta, 80, ''),
      contactEmail: str(cfg.contactEmail, 160, DEFAULT_SITE_CONFIG.contactEmail),
      contactPhone: str(cfg.contactPhone, 40, DEFAULT_SITE_CONFIG.contactPhone),
      contactTelegram: str(cfg.contactTelegram || cfg.contactPhone || cfg.contactViber, 40, ''),
      contactViber: str(cfg.contactViber || cfg.contactTelegram || cfg.contactPhone, 40, ''),
      ...(typeof cfg.footerDescription === 'string'
        ? { footerDescription: cfg.footerDescription.replace(/\r\n?/g, '\n').trim().slice(0, 1000) }
        : {}),
      ...(typeof cfg.footerCopyright === 'string'
        ? { footerCopyright: cfg.footerCopyright.trim().slice(0, 200) }
        : {}),
      featuredReelIds: strList(cfg.featuredReelIds, 24, 128, []),
      featuredStoryIds: strList(cfg.featuredStoryIds, 24, 128, []),
      featuredGameIds: strList(cfg.featuredGameIds, 24, 128, []),
      inactivityTimeoutMinutes: (() => {
        const raw = Number(cfg.inactivityTimeoutMinutes);
        return Number.isFinite(raw) ? Math.max(5, Math.min(1440, Math.round(raw))) : 60;
      })(),
      ...(Array.isArray(cfg.reelCategories)
        ? { reelCategories: normalizeReelCategoriesList(cfg.reelCategories) || [] }
        : {}),
      ...(Array.isArray(cfg.subjects)
        ? { subjects: normalizeSubjectsListClient(cfg.subjects) || [] }
        : {}),
      ...(cfg.courseSubjects && typeof cfg.courseSubjects === 'object'
        ? { courseSubjects: normalizeCourseSubjectsMapClient(cfg.courseSubjects) || {} }
        : {}),
      ...(Array.isArray(cfg.learningRanks)
        ? { learningRanks: normalizeLearningRanksClient(cfg.learningRanks) || [] }
        : {}),
      ...(cfg.pricingChart && typeof cfg.pricingChart === 'object'
        ? { pricingChart: normalizePricingChartClient(cfg.pricingChart) }
        : {}),
      updatedBy: fbUser.uid,
      updatedAt: serverTimestamp()
    };

    await withFirestoreTimeout(
      setDoc(doc(firestoreDb, 'siteConfig', 'homepage'), firestoreDoc),
      FIRESTORE_WRITE_TIMEOUT_MS,
      'siteConfig write'
    );
    return { ok: true };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Firebase Cloud siteConfig write failed.';
    try {
      handleFirestoreError(err, OperationType.WRITE, 'siteConfig/homepage');
    } catch {
      // Structured error logged
    }
    return { ok: false, error: rawMsg };
  }
}

async function syncSiteConfigToFirestore(rawCfg: Partial<SiteConfig> | SiteConfig): Promise<boolean> {
  const res = await syncSiteConfigToFirestoreDetailed(rawCfg);
  return Boolean(res && res.ok);
}

async function mirrorSiteConfigToFirestore(rawCfg: Partial<SiteConfig> | null | undefined): Promise<boolean> {
  if (!rawCfg || typeof rawCfg !== 'object') return false;
  const normalized = normalizeSiteConfig(rawCfg);
  return syncSiteConfigToFirestore(normalized);
}

const VALID_WORKBOOK_DOMAINS = new Set(['lessons', 'stories', 'reels']);

function sanitizeFirestoreCellValue(val: unknown): string | number | boolean | null {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    // Protect against giant inline base64 blobs exceeding Firestore's 1 MB document ceiling
    if (/^data:/i.test(val) && val.length > 40000) {
      return '';
    }
    return val;
  }
  return String(val);
}

function sanitizeWorkbookSheetsForFirestore(
  rawSheets: Record<string, unknown>
): { sheets: Record<string, Record<string, string | number | boolean | null>[]>; rowCount: number } {
  const cleanSheets: Record<string, Record<string, string | number | boolean | null>[]> = {};
  let rowCount = 0;
  const keys = Object.keys(rawSheets || {}).slice(0, 16);
  for (const sheetName of keys) {
    const cleanSheetKey = String(sheetName || '').trim().slice(0, 64);
    if (!cleanSheetKey) continue;
    const rawRows = rawSheets[sheetName];
    if (!Array.isArray(rawRows)) {
      cleanSheets[cleanSheetKey] = [];
      continue;
    }
    const cleanRows: Record<string, string | number | boolean | null>[] = [];
    for (const row of rawRows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
      const cleanRow: Record<string, string | number | boolean | null> = {};
      for (const [col, cellVal] of Object.entries(row as Record<string, unknown>)) {
        if (!col || col.startsWith('__')) continue;
        cleanRow[col] = sanitizeFirestoreCellValue(cellVal);
      }
      cleanRows.push(cleanRow);
      rowCount += 1;
    }
    cleanSheets[cleanSheetKey] = cleanRows;
  }
  return { sheets: cleanSheets, rowCount };
}

async function checkFirestoreRelayAvailable(
  force = false
): Promise<{ reachable: boolean; adminReady: boolean; email: string }> {
  try {
    const reachable = await probeFirestoreReachable(Boolean(force));
    const fbUser = firebaseAuth.currentUser;
    const email = String(fbUser?.email || '').trim().toLowerCase();
    const adminReady = reachable ? await canWriteFirestoreAsAdmin().catch(() => false) : false;
    return { reachable, adminReady, email };
  } catch {
    return { reachable: false, adminReady: false, email: '' };
  }
}

async function fetchContentWorkbookFromFirestore(
  domain: string,
  options: { force?: boolean } = {}
): Promise<{
  domain: string;
  sheets: Record<string, Record<string, unknown>[]>;
  updatedAt: string;
  clientUpdatedAt: string;
  serverUpdatedAt: string;
  rowCount: number;
} | null> {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!VALID_WORKBOOK_DOMAINS.has(cleanDomain)) return null;
  try {
    const ref = doc(firestoreDb, 'contentWorkbooks', cleanDomain);
    const reachable = await probeFirestoreReachable(Boolean(options.force));
    let snap: any = null;
    if (!reachable || firestoreOfflineDetected || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      snap = await getDocFromCache(ref).catch(() => null);
    } else {
      let timedOut = false;
      try {
        snap = await Promise.race([
          getDoc(ref),
          new Promise<null>((resolve) =>
            setTimeout(() => {
              timedOut = true;
              resolve(null);
            }, 4500)
          )
        ]);
        if (timedOut) {
          snap = await getDocFromCache(ref).catch(() => null);
        } else {
          firestoreOfflineDetected = false;
        }
      } catch (serverErr) {
        const sMsg = serverErr instanceof Error ? serverErr.message : String(serverErr || '');
        if (/client is offline|unavailable|could not reach/i.test(sMsg)) {
          await markFirestoreOffline();
        }
        snap = await getDocFromCache(ref).catch(() => null);
      }
    }
    if (!snap || !snap.exists()) return null;
    const raw = snap.data() as Record<string, unknown>;
    if (!raw || !raw.sheets || typeof raw.sheets !== 'object') return null;
    const clientUpdatedAt = String(raw.clientUpdatedAt || '').trim();
    const serverUpdatedAt = firestoreTimestampToIso(raw.updatedAt);
    const effectiveUpdatedAt = clientUpdatedAt || serverUpdatedAt;
    return {
      domain: cleanDomain,
      sheets: raw.sheets as Record<string, Record<string, unknown>[]>,
      updatedAt: effectiveUpdatedAt,
      clientUpdatedAt,
      serverUpdatedAt,
      rowCount: Number(raw.rowCount || 0)
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg && !/offline|unavailable|permission|not-found|no document/i.test(msg)) {
      console.warn(`Firestore contentWorkbooks/${cleanDomain} read skipped:`, msg);
    }
    return null;
  }
}

async function saveContentWorkbookToFirestore(
  domain: string,
  rawSheets: Record<string, unknown>,
  clientUpdatedAt?: string
): Promise<{
  ok: boolean;
  updatedAt?: string;
  rowCount?: number;
  error?: string;
  needsGoogleAuth?: boolean;
}> {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!VALID_WORKBOOK_DOMAINS.has(cleanDomain)) {
    return { ok: false, error: `Invalid content domain: ${cleanDomain}` };
  }
  const reachable = await probeFirestoreReachable(true);
  if (!reachable || firestoreOfflineDetected) {
    return { ok: false, error: 'Firebase Cloud is currently unreachable.' };
  }
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Sign in with Google (syndkyaw@gmail.com) once to sync via Firebase Cloud without VPN.'
    };
  }
  const allowed = await canWriteFirestoreAsAdmin();
  if (!allowed) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Google account syndkyaw@gmail.com verification is required to publish via Firebase Cloud.'
    };
  }

  const { sheets, rowCount } = sanitizeWorkbookSheetsForFirestore(rawSheets);
  if (Object.keys(sheets).length === 0) {
    return { ok: false, error: 'Workbook contains no sheets to sync.' };
  }
  const stamp = String(clientUpdatedAt || new Date().toISOString()).trim().slice(0, 40);
  const docPath = `contentWorkbooks/${cleanDomain}`;

  // Guard against Firestore's 1 MiB document size ceiling so oversized inline strings never hang or fail silently
  const estimateSizeBytes = (obj: unknown): number => {
    try {
      const text = JSON.stringify(obj);
      return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length * 2;
    } catch {
      return 0;
    }
  };
  let payloadSheets = sheets;
  let approxBytes = estimateSizeBytes(payloadSheets);
  if (approxBytes > FIRESTORE_WORKBOOK_MAX_BYTES) {
    // Strip any remaining inline data: URIs or oversized cells (>8KB) so structured text still syncs cleanly
    const trimmed: Record<string, Record<string, string | number | boolean | null>[]> = {};
    for (const [sName, rows] of Object.entries(sheets)) {
      trimmed[sName] = rows.map((row) => {
        const nextRow: Record<string, string | number | boolean | null> = {};
        for (const [col, val] of Object.entries(row)) {
          if (typeof val === 'string' && (/^data:/i.test(val) || val.length > 8000)) {
            nextRow[col] = /^data:/i.test(val) ? '' : val.slice(0, 8000);
          } else {
            nextRow[col] = val;
          }
        }
        return nextRow;
      });
    }
    payloadSheets = trimmed;
    approxBytes = estimateSizeBytes(payloadSheets);
    if (approxBytes > FIRESTORE_WORKBOOK_MAX_BYTES) {
      return {
        ok: false,
        error: `Workbook "${cleanDomain}" (${Math.round(approxBytes / 1024)} KB) exceeds Firebase 1 MB document limit; syncing via Cloudflare & GitHub instead.`
      };
    }
  }

  try {
    await withFirestoreTimeout(
      setDoc(doc(firestoreDb, 'contentWorkbooks', cleanDomain), {
        domain: cleanDomain,
        sheets: payloadSheets,
        clientUpdatedAt: stamp,
        rowCount: Math.min(50000, Math.max(0, Math.floor(rowCount))),
        updatedBy: fbUser.uid,
        updatedAt: serverTimestamp()
      }),
      FIRESTORE_WRITE_TIMEOUT_MS,
      `contentWorkbooks/${cleanDomain}`
    );
    return { ok: true, updatedAt: stamp, rowCount };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Firebase Cloud write failed.';
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Structured error logged by handleFirestoreError; return clean status to caller
    }
    return { ok: false, error: rawMsg };
  }
}

const VALID_MEDIA_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const mediaAssetMemoryCache: Record<string, string> = {};
const mediaAssetInFlight: Record<string, Promise<string | null>> = {};

function sanitizeMediaAssetId(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '')
    .slice(0, 128);
  return cleaned;
}

function getCachedMediaAssetFromMemory(mediaId: string): string {
  const cleanId = sanitizeMediaAssetId(mediaId);
  if (!cleanId) return '';
  if (mediaAssetMemoryCache[cleanId]) return mediaAssetMemoryCache[cleanId];
  try {
    if (typeof sessionStorage !== 'undefined') {
      const cached = sessionStorage.getItem('lp_fb_media_' + cleanId);
      if (cached && cached.startsWith('data:image/')) {
        mediaAssetMemoryCache[cleanId] = cached;
        return cached;
      }
    }
  } catch {}
  return '';
}

function cacheMediaAssetInMemory(mediaId: string, dataUrl: string): void {
  const cleanId = sanitizeMediaAssetId(mediaId);
  if (!cleanId || !dataUrl || !dataUrl.startsWith('data:image/')) return;
  mediaAssetMemoryCache[cleanId] = dataUrl;
  try {
    if (typeof sessionStorage !== 'undefined' && dataUrl.length <= 260000) {
      sessionStorage.setItem('lp_fb_media_' + cleanId, dataUrl);
    }
  } catch {}
}

async function fetchMediaAssetFromFirestore(mediaId: string): Promise<string | null> {
  const cleanId = sanitizeMediaAssetId(mediaId);
  if (!cleanId) return null;
  const cached = getCachedMediaAssetFromMemory(cleanId);
  if (cached) return cached;
  if (mediaAssetInFlight[cleanId]) return mediaAssetInFlight[cleanId];

  const req = (async (): Promise<string | null> => {
    try {
      const ref = doc(firestoreDb, 'mediaAssets', cleanId);
      const reachable = await probeFirestoreReachable(false);
      let snap: any = null;
      if (!reachable || firestoreOfflineDetected || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        snap = await getDocFromCache(ref).catch(() => null);
      } else {
        try {
          snap = await Promise.race([
            getDoc(ref),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000))
          ]);
          if (!snap) {
            snap = await getDocFromCache(ref).catch(() => null);
          } else {
            firestoreOfflineDetected = false;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err || '');
          if (/client is offline|unavailable|could not reach/i.test(msg)) {
            await markFirestoreOffline();
          }
          snap = await getDocFromCache(ref).catch(() => null);
        }
      }
      if (!snap || !snap.exists()) return null;
      const raw = snap.data() as Record<string, unknown>;
      const dataUrl = typeof raw?.dataUrl === 'string' ? raw.dataUrl.trim() : '';
      if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
      cacheMediaAssetInMemory(cleanId, dataUrl);
      return dataUrl;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg && !/offline|unavailable|permission|not-found|no document/i.test(msg)) {
        console.warn(`Firestore mediaAssets/${cleanId} read skipped:`, msg);
      }
      return null;
    } finally {
      delete mediaAssetInFlight[cleanId];
    }
  })();

  mediaAssetInFlight[cleanId] = req;
  return req;
}

async function saveMediaAssetToFirestore(payload: {
  mediaId?: string;
  dataUrl: string;
  mimeType?: string;
  filename?: string;
  githubPath?: string;
  cloudflareUrl?: string;
}): Promise<{
  ok: boolean;
  mediaId?: string;
  url?: string;
  error?: string;
  needsGoogleAuth?: boolean;
}> {
  const reachable = await probeFirestoreReachable(true);
  if (!reachable || firestoreOfflineDetected) {
    return { ok: false, error: 'Firebase Cloud is currently unreachable.' };
  }
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Sign in with Google (syndkyaw@gmail.com) once to store images in Firebase Cloud.'
    };
  }
  const allowed = await canWriteFirestoreAsAdmin();
  if (!allowed) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Google admin verification is required to store images in Firebase Cloud.'
    };
  }

  const rawDataUrl = String(payload?.dataUrl || '').trim();
  if (!rawDataUrl.startsWith('data:image/') || rawDataUrl.length < 20) {
    return { ok: false, error: 'Invalid image data URI for Firebase Cloud storage.' };
  }
  if (rawDataUrl.length > 520000) {
    return { ok: false, error: 'Compressed image still exceeds 520 KB Firebase Cloud limit.' };
  }

  const mimeMatch = rawDataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  const detectedMime = String(mimeMatch?.[1] || payload?.mimeType || 'image/jpeg').toLowerCase();
  const mimeType = VALID_MEDIA_MIME_TYPES.has(detectedMime) ? detectedMime : 'image/jpeg';

  const base64Part = rawDataUrl.slice(rawDataUrl.indexOf(',') + 1);
  const approxBytes = Math.min(400000, Math.max(1, Math.floor((base64Part.length * 3) / 4)));

  const generatedId =
    sanitizeMediaAssetId(payload?.mediaId) ||
    `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const filename = String(payload?.filename || 'image.jpg')
    .trim()
    .replace(/[^\w.\-\u4e00-\u9fff ]/g, '_')
    .slice(0, 160);
  const githubPath = String(payload?.githubPath || '').trim().slice(0, 300);
  const cloudflareUrl = String(payload?.cloudflareUrl || '').trim().slice(0, 300);
  const docPath = `mediaAssets/${generatedId}`;

  try {
    await setDoc(doc(firestoreDb, 'mediaAssets', generatedId), {
      mediaId: generatedId,
      mimeType,
      dataUrl: rawDataUrl,
      filename,
      githubPath,
      cloudflareUrl,
      sizeBytes: approxBytes,
      updatedBy: fbUser.uid,
      updatedAt: serverTimestamp()
    });
    cacheMediaAssetInMemory(generatedId, rawDataUrl);
    return {
      ok: true,
      mediaId: generatedId,
      url: `fb-media://${generatedId}`
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Firebase Cloud image upload failed.';
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Structured error logged; return clean error to caller
    }
    return { ok: false, error: rawMsg };
  }
}

const PDF_CLOUD_CHUNK_BYTES = 360 * 1024; // 360 KB binary -> ~480 KB base64 (safely under 1 MB Firestore doc cap)
const PDF_CLOUD_MAX_BYTES = 16 * 1024 * 1024; // 16 MB max (covers 1-10 MB PDFs with headroom)
const PDF_CLOUD_MAX_CHUNKS = 48;

interface CachedPdfAssetEntry {
  mediaId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pendingMirror: boolean;
  githubPath: string;
  cloudflareUrl: string;
  blob: Blob;
}

const pdfAssetMemoryCache: Record<string, CachedPdfAssetEntry> = {};
const pdfAssetInFlight: Record<string, Promise<CachedPdfAssetEntry | null>> = {};

function bytesToBase64Chunked(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const sub = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode.apply(null, Array.from(sub));
  }
  return btoa(binary);
}

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function extractPdfAssetId(raw: unknown): string {
  const s = String(raw || '').trim();
  const stripped = /^fb-pdf:\/\//i.test(s) ? s.replace(/^fb-pdf:\/\//i, '') : s;
  return sanitizeMediaAssetId(stripped);
}

async function savePdfAssetToFirestore(payload: {
  file?: File | Blob;
  arrayBuffer?: ArrayBuffer;
  filename?: string;
  mediaId?: string;
  githubPath?: string;
  cloudflareUrl?: string;
  pendingMirror?: boolean;
  onProgress?: (pct: number, detail: string) => void;
}): Promise<{
  ok: boolean;
  mediaId?: string;
  url?: string;
  filename?: string;
  sizeBytes?: number;
  chunkCount?: number;
  error?: string;
  needsGoogleAuth?: boolean;
}> {
  const reachable = await probeFirestoreReachable(true);
  if (!reachable || firestoreOfflineDetected) {
    return { ok: false, error: 'Firebase Cloud is currently unreachable.' };
  }
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Sign in with Google (syndkyaw@gmail.com) once to store PDFs in Firebase Cloud without VPN.'
    };
  }
  const allowed = await canWriteFirestoreAsAdmin();
  if (!allowed) {
    return {
      ok: false,
      needsGoogleAuth: true,
      error: 'Google admin verification is required to store PDFs in Firebase Cloud.'
    };
  }

  let buffer: ArrayBuffer | null = null;
  if (payload?.arrayBuffer instanceof ArrayBuffer) {
    buffer = payload.arrayBuffer;
  } else if (payload?.file && typeof payload.file.arrayBuffer === 'function') {
    buffer = await payload.file.arrayBuffer();
  }
  if (!buffer || buffer.byteLength <= 0) {
    return { ok: false, error: 'Selected PDF file is empty or unreadable.' };
  }
  if (buffer.byteLength > PDF_CLOUD_MAX_BYTES) {
    return {
      ok: false,
      error: `PDF is ${(buffer.byteLength / (1024 * 1024)).toFixed(1)} MB, which exceeds the 16 MB Firebase Cloud limit.`
    };
  }

  const allBytes = new Uint8Array(buffer);
  const chunkCount = Math.ceil(allBytes.byteLength / PDF_CLOUD_CHUNK_BYTES);
  if (chunkCount < 1 || chunkCount > PDF_CLOUD_MAX_CHUNKS) {
    return { ok: false, error: 'PDF chunk count exceeds safe Firebase Cloud limits.' };
  }

  const generatedId =
    extractPdfAssetId(payload?.mediaId) ||
    `pdf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const rawFilename = String(payload?.filename || (payload?.file && 'name' in payload.file ? (payload.file as File).name : '') || 'lesson.pdf')
    .trim()
    .replace(/[^\w.\-\u4e00-\u9fff ]/g, '_')
    .slice(0, 160) || 'lesson.pdf';
  const filename = /\.pdf$/i.test(rawFilename) ? rawFilename : `${rawFilename}.pdf`.slice(0, 160);
  const githubPath = String(payload?.githubPath || '').trim().slice(0, 300);
  const cloudflareUrl = String(payload?.cloudflareUrl || '').trim().slice(0, 300);
  const pendingMirror = payload?.pendingMirror !== false;
  const manifestPath = `pdfAssets/${generatedId}`;

  try {
    if (typeof payload?.onProgress === 'function') {
      payload.onProgress(5, `Preparing Firebase Cloud upload (${chunkCount} chunks)...`);
    }
    // 1. Write parent manifest FIRST (required by Master Gate exists() on chunks subcollection)
    await setDoc(doc(firestoreDb, 'pdfAssets', generatedId), {
      mediaId: generatedId,
      filename,
      mimeType: 'application/pdf',
      sizeBytes: allBytes.byteLength,
      chunkCount,
      pendingMirror,
      githubPath,
      cloudflareUrl,
      updatedBy: fbUser.uid,
      updatedAt: serverTimestamp()
    });

    // 2. Write chunks with small concurrency (2 at a time) for speed + stability
    let completedChunks = 0;
    const uploadChunkAt = async (chunkIdx: number) => {
      const start = chunkIdx * PDF_CLOUD_CHUNK_BYTES;
      const end = Math.min(start + PDF_CLOUD_CHUNK_BYTES, allBytes.byteLength);
      const slice = allBytes.subarray(start, end);
      const dataBase64 = bytesToBase64Chunked(slice);
      const chunkId = `c${chunkIdx}`;
      const chunkPath = `pdfAssets/${generatedId}/chunks/${chunkId}`;
      try {
        await setDoc(doc(firestoreDb, 'pdfAssets', generatedId, 'chunks', chunkId), {
          mediaId: generatedId,
          chunkIndex: chunkIdx,
          dataBase64,
          updatedBy: fbUser.uid,
          updatedAt: serverTimestamp()
        });
      } catch (chunkErr) {
        try {
          handleFirestoreError(chunkErr, OperationType.WRITE, chunkPath);
        } catch {
          // Structured error logged
        }
        throw chunkErr;
      }
      completedChunks += 1;
      if (typeof payload?.onProgress === 'function') {
        const pct = Math.min(99, Math.round(10 + (completedChunks / chunkCount) * 89));
        payload.onProgress(pct, `Saving chunk ${completedChunks}/${chunkCount} to Firebase Cloud...`);
      }
    };

    for (let i = 0; i < chunkCount; i += 2) {
      const batch: Promise<void>[] = [uploadChunkAt(i)];
      if (i + 1 < chunkCount) batch.push(uploadChunkAt(i + 1));
      await Promise.all(batch);
    }

    const blob = new Blob([allBytes], { type: 'application/pdf' });
    pdfAssetMemoryCache[generatedId] = {
      mediaId: generatedId,
      filename,
      mimeType: 'application/pdf',
      sizeBytes: allBytes.byteLength,
      pendingMirror,
      githubPath,
      cloudflareUrl,
      blob
    };

    if (typeof payload?.onProgress === 'function') {
      payload.onProgress(100, 'Saved to Firebase Cloud');
    }

    return {
      ok: true,
      mediaId: generatedId,
      url: `fb-pdf://${generatedId}`,
      filename,
      sizeBytes: allBytes.byteLength,
      chunkCount
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Firebase Cloud PDF upload failed.';
    try {
      handleFirestoreError(err, OperationType.WRITE, manifestPath);
    } catch {
      // Structured error logged
    }
    return { ok: false, error: rawMsg };
  }
}

async function fetchPdfAssetFromFirestore(
  mediaIdOrUri: string,
  options: { metadataOnly?: boolean; onProgress?: (pct: number) => void } = {}
): Promise<CachedPdfAssetEntry | {
  mediaId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  pendingMirror: boolean;
  githubPath: string;
  cloudflareUrl: string;
  blob?: Blob;
} | null> {
  const cleanId = extractPdfAssetId(mediaIdOrUri);
  if (!cleanId) return null;
  if (!options.metadataOnly && pdfAssetMemoryCache[cleanId]) {
    return pdfAssetMemoryCache[cleanId];
  }
  if (!options.metadataOnly && pdfAssetInFlight[cleanId]) {
    return pdfAssetInFlight[cleanId];
  }

  const run = async (): Promise<CachedPdfAssetEntry | null> => {
    const manifestPath = `pdfAssets/${cleanId}`;
    try {
      const ref = doc(firestoreDb, 'pdfAssets', cleanId);
      let snap = await Promise.race([
        getDoc(ref),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000))
      ]).catch(() => null);
      if (!snap) {
        snap = await getDocFromCache(ref).catch(() => null);
      }
      if (!snap || !snap.exists()) return null;
      const raw = snap.data() as Record<string, unknown>;
      const filename = String(raw?.filename || 'lesson.pdf').trim() || 'lesson.pdf';
      const mimeType = String(raw?.mimeType || 'application/pdf').trim() || 'application/pdf';
      const sizeBytes = Number(raw?.sizeBytes || 0) || 0;
      const chunkCount = Number(raw?.chunkCount || 0) || 0;
      const pendingMirror = raw?.pendingMirror !== false;
      const githubPath = String(raw?.githubPath || '').trim();
      const cloudflareUrl = String(raw?.cloudflareUrl || '').trim();

      if (options.metadataOnly) {
        return {
          mediaId: cleanId,
          filename,
          mimeType,
          sizeBytes,
          pendingMirror,
          githubPath,
          cloudflareUrl,
          blob: new Blob([], { type: mimeType })
        };
      }

      if (chunkCount < 1 || chunkCount > PDF_CLOUD_MAX_CHUNKS) return null;

      const parts: Uint8Array[] = new Array(chunkCount);
      let fetchedCount = 0;
      const fetchOne = async (idx: number) => {
        const chunkRef = doc(firestoreDb, 'pdfAssets', cleanId, 'chunks', `c${idx}`);
        let cSnap = await Promise.race([
          getDoc(chunkRef),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 12000))
        ]).catch(() => null);
        if (!cSnap) {
          cSnap = await getDocFromCache(chunkRef).catch(() => null);
        }
        if (!cSnap || !cSnap.exists()) {
          throw new Error(`Missing PDF chunk ${idx + 1}/${chunkCount}`);
        }
        const cData = cSnap.data() as Record<string, unknown>;
        const b64 = typeof cData?.dataBase64 === 'string' ? cData.dataBase64 : '';
        if (!b64) throw new Error(`Empty PDF chunk ${idx + 1}/${chunkCount}`);
        parts[idx] = base64ToUint8Array(b64);
        fetchedCount += 1;
        if (typeof options.onProgress === 'function') {
          options.onProgress(Math.min(99, Math.round((fetchedCount / chunkCount) * 100)));
        }
      };

      for (let i = 0; i < chunkCount; i += 4) {
        const batch: Promise<void>[] = [];
        for (let j = i; j < Math.min(i + 4, chunkCount); j++) {
          batch.push(fetchOne(j));
        }
        await Promise.all(batch);
      }

      const blobParts = parts.map((p) => p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) as ArrayBuffer);
      const blob = new Blob(blobParts, { type: 'application/pdf' });
      const entry: CachedPdfAssetEntry = {
        mediaId: cleanId,
        filename,
        mimeType,
        sizeBytes: blob.size || sizeBytes,
        pendingMirror,
        githubPath,
        cloudflareUrl,
        blob
      };
      pdfAssetMemoryCache[cleanId] = entry;
      if (typeof options.onProgress === 'function') options.onProgress(100);
      return entry;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (/permission|insufficient/i.test(msg)) {
        try {
          handleFirestoreError(err, OperationType.GET, manifestPath);
        } catch {
          // Structured error logged
        }
      }
      return null;
    } finally {
      if (!options.metadataOnly) delete pdfAssetInFlight[cleanId];
    }
  };

  if (options.metadataOnly) {
    return run();
  }
  const req = run();
  pdfAssetInFlight[cleanId] = req;
  return req;
}

async function markPdfAssetMirroredInFirestore(
  mediaIdOrUri: string,
  mirror: { githubPath: string; cloudflareUrl?: string }
): Promise<boolean> {
  const cleanId = extractPdfAssetId(mediaIdOrUri);
  if (!cleanId) return false;
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !(await canWriteFirestoreAsAdmin().catch(() => false))) return false;
  const manifestPath = `pdfAssets/${cleanId}`;
  try {
    const ref = doc(firestoreDb, 'pdfAssets', cleanId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return false;
    const existing = snap.data() as Record<string, unknown>;
    const nextGithub = String(mirror?.githubPath || existing?.githubPath || '').trim().slice(0, 300);
    const nextCf = String(mirror?.cloudflareUrl || existing?.cloudflareUrl || '').trim().slice(0, 300);
    await setDoc(ref, {
      mediaId: cleanId,
      filename: String(existing?.filename || 'lesson.pdf').slice(0, 160),
      mimeType: 'application/pdf',
      sizeBytes: Number(existing?.sizeBytes || 1) || 1,
      chunkCount: Number(existing?.chunkCount || 1) || 1,
      pendingMirror: false,
      githubPath: nextGithub,
      cloudflareUrl: nextCf,
      updatedBy: fbUser.uid,
      updatedAt: serverTimestamp()
    });
    if (pdfAssetMemoryCache[cleanId]) {
      pdfAssetMemoryCache[cleanId].pendingMirror = false;
      pdfAssetMemoryCache[cleanId].githubPath = nextGithub;
      pdfAssetMemoryCache[cleanId].cloudflareUrl = nextCf;
    }
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.UPDATE, manifestPath);
    } catch {
      // Structured error logged
    }
    return false;
  }
}

type WorkbookSnapshotPayload = {
  domain: string;
  sheets: Record<string, Record<string, unknown>[]>;
  updatedAt: string;
  clientUpdatedAt: string;
  serverUpdatedAt: string;
  rowCount: number;
};

const activeWorkbookUnsubs: Record<string, () => void> = {};
const workbookSubscriberCallbacks: Record<string, Set<(payload: WorkbookSnapshotPayload) => void>> = {};
const workbookListenerPending: Record<string, boolean> = {};
const latestWorkbookSnapshots: Record<string, WorkbookSnapshotPayload> = {};

function attachWorkbookSnapshotListener(cleanDomain: string): void {
  if (pageUnloading || activeWorkbookUnsubs[cleanDomain] || workbookListenerPending[cleanDomain]) return;
  workbookListenerPending[cleanDomain] = true;
  void testFirestoreConnection()
    .then((reachable) => {
      workbookListenerPending[cleanDomain] = false;
      if (pageUnloading || !reachable || activeWorkbookUnsubs[cleanDomain]) return;
      const callbacks = workbookSubscriberCallbacks[cleanDomain];
      if (!callbacks || callbacks.size === 0) return;

      const docPath = `contentWorkbooks/${cleanDomain}`;
      const ref = doc(firestoreDb, 'contentWorkbooks', cleanDomain);
      const unsub = onSnapshot(
        ref,
        (snap) => {
          if (!snap.exists()) return;
          const raw = snap.data() as Record<string, unknown>;
          if (!raw || !raw.sheets || typeof raw.sheets !== 'object') return;
          const clientUpdatedAt = String(raw.clientUpdatedAt || '').trim();
          const serverUpdatedAt = firestoreTimestampToIso(raw.updatedAt);
          const effectiveUpdatedAt = clientUpdatedAt || serverUpdatedAt;
          firestoreOfflineDetected = false;
          const payload: WorkbookSnapshotPayload = {
            domain: cleanDomain,
            sheets: raw.sheets as Record<string, Record<string, unknown>[]>,
            updatedAt: effectiveUpdatedAt,
            clientUpdatedAt,
            serverUpdatedAt,
            rowCount: Number(raw.rowCount || 0)
          };
          latestWorkbookSnapshots[cleanDomain] = payload;
          const currentCallbacks = workbookSubscriberCallbacks[cleanDomain];
          if (!currentCallbacks) return;
          currentCallbacks.forEach((cb) => {
            try {
              cb(payload);
            } catch {}
          });
        },
        (err) => {
          const msg = err instanceof Error ? err.message : String(err || '');
          if (/client is offline|unavailable|could not reach/i.test(msg)) {
            void markFirestoreOffline();
          } else if (/permission|insufficient/i.test(msg)) {
            try {
              handleFirestoreError(err, OperationType.GET, docPath);
            } catch {}
          }
        }
      );
      activeWorkbookUnsubs[cleanDomain] = unsub;
    })
    .catch(() => {
      workbookListenerPending[cleanDomain] = false;
    });
}

function subscribeContentWorkbookFromFirestore(
  domain: string,
  onUpdate: (payload: WorkbookSnapshotPayload) => void
): () => void {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!VALID_WORKBOOK_DOMAINS.has(cleanDomain) || typeof onUpdate !== 'function') {
    return () => {};
  }
  if (!workbookSubscriberCallbacks[cleanDomain]) {
    workbookSubscriberCallbacks[cleanDomain] = new Set();
  }
  workbookSubscriberCallbacks[cleanDomain].add(onUpdate);

  // Immediately deliver cached live snapshot if already received
  if (latestWorkbookSnapshots[cleanDomain]) {
    try {
      onUpdate(latestWorkbookSnapshots[cleanDomain]);
    } catch {}
  }

  // Keep a single persistent onSnapshot per domain (never tear down & re-subscribe)
  attachWorkbookSnapshotListener(cleanDomain);

  return () => {
    const set = workbookSubscriberCallbacks[cleanDomain];
    if (set) {
      set.delete(onUpdate);
    }
  };
}

let activeSiteConfigUnsub: (() => void) | null = null;
let siteConfigListenerPending = false;

function subscribeSiteConfigFromFirestore(): () => void {
  if (activeSiteConfigUnsub) return activeSiteConfigUnsub;
  if (!pageUnloading && !siteConfigListenerPending) {
    siteConfigListenerPending = true;
    void testFirestoreConnection()
      .then((reachable) => {
        siteConfigListenerPending = false;
        if (pageUnloading || !reachable || activeSiteConfigUnsub) return;
        const docPath = 'siteConfig/homepage';
        const ref = doc(firestoreDb, 'siteConfig', 'homepage');
        activeSiteConfigUnsub = onSnapshot(
          ref,
          (snap) => {
            if (!snap.exists()) return;
            const raw = snap.data() as Record<string, unknown>;
            if (!raw || typeof raw !== 'object') return;
            const incoming = normalizeSiteConfig({
              ...raw,
              updatedAt: firestoreTimestampToIso(raw.updatedAt) || String(raw.updatedAt || '')
            });
            const currentMs = parseIsoTimestamp(state.siteConfig?.updatedAt);
            const incomingMs = parseIsoTimestamp(incoming.updatedAt);
            const overlay = readOverlayStore();
            const hasPendingLocal = Boolean(overlay.siteConfig && (overlay.siteConfig as any)._pendingServerSync);
            if (hasPendingLocal && parseIsoTimestamp(overlay.siteConfig?.updatedAt) > incomingMs) {
              return;
            }
            if (incomingMs > currentMs || !currentMs) {
              state.siteConfig = incoming;
              persistSiteConfigToCaches(state.siteConfig, false);
              emitSiteConfigChange(false);
              emitState();
            }
          },
          (err) => {
            const msg = err instanceof Error ? err.message : String(err || '');
            if (/client is offline|unavailable|could not reach/i.test(msg)) {
              void markFirestoreOffline();
            } else if (/permission|insufficient/i.test(msg)) {
              try {
                handleFirestoreError(err, OperationType.GET, docPath);
              } catch {}
            }
          }
        );
      })
      .catch(() => {
        siteConfigListenerPending = false;
      });
  }
  return () => {};
}

async function getFirebaseDomainDiagnostics(): Promise<{
  currentHost: string;
  currentOrigin: string;
  firebaseAuthDomain: string;
  projectId: string;
  firestoreDatabaseId: string;
  firestoreReachable: boolean;
  firestoreError: string;
  firebaseUserEmail: string;
  firebaseEmailVerified: boolean;
  isAdminVerified: boolean;
  isCustomDomain: boolean;
  apiCustomDomain: string;
}> {
  const currentHost = typeof window !== 'undefined' && window.location ? String(window.location.hostname || '') : '';
  const currentOrigin = typeof window !== 'undefined' && window.location ? String(window.location.origin || '') : '';
  const reachable = await probeFirestoreReachable(true).catch(() => false);
  const fbUser = firebaseAuth.currentUser;
  const isAdminVerified = fbUser ? await canWriteFirestoreAsAdmin().catch(() => false) : false;
  const isReachable = Boolean(reachable && !firestoreOfflineDetected);
  return {
    currentHost,
    currentOrigin,
    firebaseAuthDomain: String((firebaseConfig as any)?.authDomain || ''),
    projectId: String((firebaseConfig as any)?.projectId || ''),
    firestoreDatabaseId: String((firebaseConfig as any)?.firestoreDatabaseId || '(default)'),
    firestoreReachable: isReachable,
    firestoreError: isReachable ? '' : firestoreLastProbeError,
    firebaseUserEmail: String(fbUser?.email || ''),
    firebaseEmailVerified: Boolean(fbUser?.emailVerified),
    isAdminVerified,
    isCustomDomain: /(^|\.)jiede-edu\.com$/i.test(currentHost),
    apiCustomDomain: 'https://api.jiede-edu.com'
  };
}

const VALID_LEARNING_TABS_CLIENT = new Set(['', 'video', 'listening', 'reading', 'writing', 'speaking', 'bonus']);
const LEARNING_STATE_LOCAL_PREFIX = 'linguapath_learning_state_';

function normalizeLearningTab(raw: unknown): string {
  const t = String(raw ?? '').trim().toLowerCase();
  return VALID_LEARNING_TABS_CLIENT.has(t) ? t : '';
}

function normalizeLearningVideoIndex(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(50, n);
}

function parseVideoProgressMap(raw: unknown): VideoProgressMap {
  let obj: unknown = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const record = obj as Record<string, unknown>;
  const clean: VideoProgressMap = {};
  for (const lessonKey of Object.keys(record).slice(0, 120)) {
    const cleanLessonId = String(lessonKey || '').trim().slice(0, 128);
    const rawVideos = record[lessonKey];
    if (!cleanLessonId || !rawVideos || typeof rawVideos !== 'object' || Array.isArray(rawVideos)) continue;
    const vidRec = rawVideos as Record<string, unknown>;
    const cleanVideos: Record<string, VideoWatchEntry> = {};
    for (const vidKey of Object.keys(vidRec).slice(0, 50)) {
      const cleanVidKey = String(vidKey || '').trim().slice(0, 80);
      const entry = vidRec[vidKey] as Record<string, unknown> | undefined;
      if (!cleanVidKey || !entry || typeof entry !== 'object') continue;
      const rawStatus = String(entry.status || '').trim().toLowerCase();
      if (rawStatus !== 'complete' && rawStatus !== 'in_progress' && rawStatus !== 'new') continue;
      const pctNum = Number(entry.maxPct);
      const maxPct = rawStatus === 'new'
        ? 0
        : Number.isFinite(pctNum)
        ? Math.max(0, Math.min(100, Math.round(pctNum)))
        : (rawStatus === 'complete' ? 100 : 0);
      cleanVideos[cleanVidKey] = {
        status: rawStatus as 'complete' | 'in_progress' | 'new',
        maxPct: rawStatus === 'complete' ? Math.max(90, maxPct) : maxPct,
        updatedAt: String(entry.updatedAt || '').trim().slice(0, 40)
      };
    }
    if (Object.keys(cleanVideos).length > 0) {
      clean[cleanLessonId] = cleanVideos;
    }
  }
  return clean;
}

function serializeVideoProgressMap(map: VideoProgressMap): string {
  let jsonStr = JSON.stringify(map || {});
  if (jsonStr.length <= 19500) return jsonStr;
  const trimmed: VideoProgressMap = { ...map };
  for (const k of Object.keys(trimmed)) {
    delete trimmed[k];
    jsonStr = JSON.stringify(trimmed);
    if (jsonStr.length <= 19500) return jsonStr;
  }
  return '{}';
}

function mergeVideoProgressMaps(existingRaw: unknown, incomingRaw: unknown): VideoProgressMap {
  const base = parseVideoProgressMap(existingRaw);
  const inc = parseVideoProgressMap(incomingRaw);
  const merged: VideoProgressMap = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const bVids = base[lessonId] || {};
    const iVids = inc[lessonId] || {};
    const outVids: Record<string, VideoWatchEntry> = {};
    const vidKeys = new Set([...Object.keys(bVids), ...Object.keys(iVids)]);
    for (const vk of vidKeys) {
      const a = bVids[vk];
      const b = iVids[vk];
      if (!a) {
        outVids[vk] = { ...b };
      } else if (!b) {
        outVids[vk] = { ...a };
      } else {
        const aMs = parseIsoTimestamp(a.updatedAt);
        const bMs = parseIsoTimestamp(b.updatedAt);
        if (bMs > aMs && b.status === 'new') {
          outVids[vk] = { status: 'new', maxPct: 0, updatedAt: b.updatedAt };
        } else if (aMs > bMs && a.status === 'new') {
          outVids[vk] = { status: 'new', maxPct: 0, updatedAt: a.updatedAt };
        } else if (a.status === 'new' && bMs >= aMs) {
          outVids[vk] = { ...b };
        } else if (b.status === 'new' && aMs >= bMs) {
          outVids[vk] = { ...a };
        } else {
          const status: 'complete' | 'in_progress' =
            a.status === 'complete' || b.status === 'complete' ? 'complete' : 'in_progress';
          const maxPct = Math.min(100, Math.max(a.maxPct || 0, b.maxPct || 0, status === 'complete' ? 90 : 0));
          outVids[vk] = {
            status,
            maxPct,
            updatedAt: bMs >= aMs ? (b.updatedAt || a.updatedAt) : (a.updatedAt || b.updatedAt)
          };
        }
      }
    }
    if (Object.keys(outVids).length > 0) {
      merged[lessonId] = outVids;
    }
  }
  return merged;
}

const CLIENT_LESSON_TAB_ORDER: LessonTabKey[] = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];

function normalizeLessonProgressEntryClient(rawEntry: unknown, fallbackTotalTabs?: number): LessonTabProgress | null {
  if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) return null;
  const src = rawEntry as Record<string, unknown>;
  const completedSet = new Set<LessonTabKey>();
  if (Array.isArray(src.completedTabs)) {
    for (const t of src.completedTabs) {
      const clean = String(t || '').trim().toLowerCase() as LessonTabKey;
      if (CLIENT_LESSON_TAB_ORDER.includes(clean)) completedSet.add(clean);
    }
  }
  const completedTabs = CLIENT_LESSON_TAB_ORDER.filter((t) => completedSet.has(t));
  const rawHighest = String(src.highestUnlockedTab || '').trim().toLowerCase() as LessonTabKey;
  const rawLast = String(src.lastCompletedTab || '').trim().toLowerCase() as LessonTabKey;
  const rawTotal = Math.round(Number(src.totalTabs) || 0);
  const totalTabs =
    rawTotal >= 1 && rawTotal <= 8
      ? Math.max(completedTabs.length, rawTotal)
      : fallbackTotalTabs && fallbackTotalTabs >= 1 && fallbackTotalTabs <= 8
      ? Math.max(completedTabs.length, fallbackTotalTabs)
      : completedTabs.includes('bonus') || rawHighest === 'bonus'
      ? 6
      : 5;
  const rawPctNum = Number(src.progressPct);
  const hasRawPct = Number.isFinite(rawPctNum);
  const isExplicitZero =
    completedTabs.length === 0 &&
    !src.isCompleted &&
    hasRawPct &&
    Math.round(rawPctNum) === 0;
  const isCompleted =
    !isExplicitZero &&
    Boolean(
      src.isCompleted ||
        (totalTabs > 0 && completedTabs.length >= totalTabs) ||
        (hasRawPct && Math.round(rawPctNum) >= 100)
    );
  const progressPct = isExplicitZero
    ? 0
    : isCompleted
    ? 100
    : completedTabs.length > 0 && totalTabs > 0
    ? Math.max(0, Math.min(100, Math.round((completedTabs.length / totalTabs) * 100)))
    : hasRawPct
    ? Math.max(0, Math.min(100, Math.round(rawPctNum)))
    : 0;
  const highestUnlockedTab: LessonTabKey = CLIENT_LESSON_TAB_ORDER.includes(rawHighest)
    ? rawHighest
    : completedTabs[completedTabs.length - 1] || 'video';
  const lastCompletedTab: LessonTabKey | '' = CLIENT_LESSON_TAB_ORDER.includes(rawLast)
    ? rawLast
    : completedTabs[completedTabs.length - 1] || '';
  return {
    completedTabs,
    totalTabs,
    highestUnlockedTab,
    lastCompletedTab,
    progressPct,
    isCompleted,
    updatedAt: String(src.updatedAt || '').trim().slice(0, 40)
  };
}

function parseLessonProgressMap(raw: unknown): LessonProgressMap {
  let obj: unknown = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const clean: LessonProgressMap = {};
  for (const rawKey of Object.keys(obj as Record<string, unknown>).slice(0, 120)) {
    const cleanLessonId = String(rawKey || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId) continue;
    const entry = normalizeLessonProgressEntryClient((obj as Record<string, unknown>)[rawKey]);
    if (entry) clean[cleanLessonId] = entry;
  }
  return clean;
}

function serializeLessonProgressMap(map: unknown): string {
  const clean = parseLessonProgressMap(map);
  let jsonStr = JSON.stringify(clean);
  if (jsonStr.length <= 29000) return jsonStr;
  const trimmed: LessonProgressMap = { ...clean };
  const keysByAge = Object.keys(trimmed).sort(
    (a, b) => parseIsoTimestamp(trimmed[a]?.updatedAt) - parseIsoTimestamp(trimmed[b]?.updatedAt)
  );
  for (const k of keysByAge) {
    delete trimmed[k];
    jsonStr = JSON.stringify(trimmed);
    if (jsonStr.length <= 29000) return jsonStr;
  }
  return '{}';
}

function mergeLessonProgressEntries(aRaw: unknown, bRaw: unknown): LessonTabProgress | null {
  const a = normalizeLessonProgressEntryClient(aRaw);
  const b = normalizeLessonProgressEntryClient(bRaw);
  if (!a) return b;
  if (!b) return a;
  const aMs = parseIsoTimestamp(a.updatedAt);
  const bMs = parseIsoTimestamp(b.updatedAt);
  const aReset = a.completedTabs.length === 0 && !a.isCompleted && a.progressPct === 0 && aMs > 0;
  const bReset = b.completedTabs.length === 0 && !b.isCompleted && b.progressPct === 0 && bMs > 0;
  if (bReset && bMs > aMs) return { ...b };
  if (aReset && aMs > bMs) return { ...a };
  if (aReset && bMs >= aMs) return { ...b };
  if (bReset && aMs >= bMs) return { ...a };

  const unionSet = new Set<LessonTabKey>([...a.completedTabs, ...b.completedTabs]);
  const completedTabs = CLIENT_LESSON_TAB_ORDER.filter((t) => unionSet.has(t));
  const aTotal = Number(a.totalTabs) || 5;
  const bTotal = Number(b.totalTabs) || 5;
  const totalTabs = Math.max(
    completedTabs.length,
    aTotal,
    bTotal,
    1
  );
  const aHighIdx = Math.max(0, CLIENT_LESSON_TAB_ORDER.indexOf(a.highestUnlockedTab));
  const bHighIdx = Math.max(0, CLIENT_LESSON_TAB_ORDER.indexOf(b.highestUnlockedTab));
  const lastDoneIdx = completedTabs.length
    ? CLIENT_LESSON_TAB_ORDER.indexOf(completedTabs[completedTabs.length - 1])
    : -1;
  const unlockedIdx = Math.min(
    CLIENT_LESSON_TAB_ORDER.length - 1,
    Math.max(aHighIdx, bHighIdx, lastDoneIdx >= 0 ? lastDoneIdx + 1 : 0)
  );
  const highestUnlockedTab = CLIENT_LESSON_TAB_ORDER[unlockedIdx] || 'video';
  const lastCompletedTab: LessonTabKey | '' =
    completedTabs[completedTabs.length - 1] ||
    (CLIENT_LESSON_TAB_ORDER.indexOf(b.lastCompletedTab as LessonTabKey) >=
    CLIENT_LESSON_TAB_ORDER.indexOf(a.lastCompletedTab as LessonTabKey)
      ? b.lastCompletedTab
      : a.lastCompletedTab) ||
    '';
  const isCompleted = Boolean(a.isCompleted || b.isCompleted || (totalTabs > 0 && completedTabs.length >= totalTabs));
  const progressPct = isCompleted
    ? 100
    : completedTabs.length > 0 && totalTabs > 0
    ? Math.max(0, Math.min(100, Math.round((completedTabs.length / totalTabs) * 100)))
    : Math.max(a.progressPct, b.progressPct);
  return {
    completedTabs,
    totalTabs,
    highestUnlockedTab,
    lastCompletedTab,
    progressPct,
    isCompleted,
    updatedAt: bMs >= aMs ? (b.updatedAt || a.updatedAt) : (a.updatedAt || b.updatedAt)
  };
}

function mergeLessonProgressMaps(existingRaw: unknown, incomingRaw: unknown): LessonProgressMap {
  const base = parseLessonProgressMap(existingRaw);
  const inc = parseLessonProgressMap(incomingRaw);
  const merged: LessonProgressMap = {};
  const lessonIds = new Set([...Object.keys(base), ...Object.keys(inc)]);
  for (const lessonId of lessonIds) {
    const entry = mergeLessonProgressEntries(base[lessonId], inc[lessonId]);
    if (entry) merged[lessonId] = entry;
  }
  return merged;
}

interface SrsCardState {
  reps: number;
  intervalDays: number;
  ease: number;
  lapses: number;
  dueAt: number;
  updatedAt: number;
  lastRating?: number;
}

interface SrsStorePayload {
  version: 1;
  updatedAt: number;
  dailyNewDate: string;
  dailyNewCount: number;
  cards: Record<string, SrsCardState>;
}

const SRS_DEFAULT_EASE = 2.5;
const SRS_MIN_EASE = 1.3;
const SRS_MAX_EASE = 3.0;
const SRS_MAX_JSON_LEN = 115000;

function createEmptySrsStorePayload(): SrsStorePayload {
  return {
    version: 1,
    updatedAt: 0,
    dailyNewDate: '',
    dailyNewCount: 0,
    cards: {}
  };
}

function sanitizeSrsCardState(raw: unknown): SrsCardState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const reps = Math.max(0, Math.min(10000, Math.round(Number(r.reps) || 0)));
  const intervalDays = Math.max(0, Math.min(3650, Math.round(Number(r.intervalDays) || 0)));
  const rawEase = Number(r.ease);
  const ease = Number.isFinite(rawEase)
    ? Math.max(SRS_MIN_EASE, Math.min(SRS_MAX_EASE, Math.round(rawEase * 100) / 100))
    : SRS_DEFAULT_EASE;
  const lapses = Math.max(0, Math.min(10000, Math.round(Number(r.lapses) || 0)));
  const dueAt = Math.max(0, Math.round(Number(r.dueAt) || 0));
  const updatedAt = Math.max(0, Math.round(Number(r.updatedAt) || 0));
  const lastRatingRaw = Number(r.lastRating);
  const out: SrsCardState = { reps, intervalDays, ease, lapses, dueAt, updatedAt };
  if (lastRatingRaw >= 1 && lastRatingRaw <= 4) {
    out.lastRating = Math.round(lastRatingRaw);
  }
  return out;
}

function parseSrsStateJson(raw: unknown): SrsStorePayload {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return createEmptySrsStorePayload();
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return createEmptySrsStorePayload();
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  if (!obj) return createEmptySrsStorePayload();
  const dailyNewDateRaw = String(obj.dailyNewDate || '').trim();
  const dailyNewDate = /^\d{4}-\d{2}-\d{2}$/.test(dailyNewDateRaw) ? dailyNewDateRaw : '';
  const dailyNewCount = Math.max(0, Math.min(500, Math.round(Number(obj.dailyNewCount) || 0)));
  const updatedAt = Math.max(0, Math.round(Number(obj.updatedAt) || 0));
  const cards: Record<string, SrsCardState> = {};
  const rawCards = obj.cards;
  if (rawCards && typeof rawCards === 'object' && !Array.isArray(rawCards)) {
    for (const [cardId, cardRaw] of Object.entries(rawCards as Record<string, unknown>)) {
      const cleanId = String(cardId || '').trim().slice(0, 128);
      if (!cleanId) continue;
      const cleanCard = sanitizeSrsCardState(cardRaw);
      if (cleanCard) cards[cleanId] = cleanCard;
    }
  }
  return {
    version: 1,
    updatedAt,
    dailyNewDate,
    dailyNewCount,
    cards
  };
}

function serializeSrsStateJson(raw: unknown): string {
  const store = parseSrsStateJson(raw);
  const cardEntries = Object.entries(store.cards);
  if (cardEntries.length === 0 && !store.dailyNewDate && !store.dailyNewCount) {
    return '{}';
  }
  let json = JSON.stringify(store);
  if (json.length > SRS_MAX_JSON_LEN) {
    // Keep the most recently updated cards so cloud writes always stay within size limits.
    const sorted = cardEntries.sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    const trimmedCards: Record<string, SrsCardState> = {};
    for (const [k, v] of sorted) {
      trimmedCards[k] = v;
      if (Object.keys(trimmedCards).length >= 600) break;
    }
    json = JSON.stringify({ ...store, cards: trimmedCards });
    while (json.length > SRS_MAX_JSON_LEN && Object.keys(trimmedCards).length > 0) {
      const keys = Object.keys(trimmedCards);
      delete trimmedCards[keys[keys.length - 1]];
      json = JSON.stringify({ ...store, cards: trimmedCards });
    }
  }
  return json;
}

function mergeSrsStateJson(existingRaw: unknown, incomingRaw: unknown): string {
  const a = parseSrsStateJson(existingRaw);
  const b = parseSrsStateJson(incomingRaw);
  const cards: Record<string, SrsCardState> = {};
  const allIds = new Set([...Object.keys(a.cards), ...Object.keys(b.cards)]);
  for (const id of allIds) {
    const ca = a.cards[id];
    const cb = b.cards[id];
    if (ca && !cb) {
      cards[id] = ca;
    } else if (!ca && cb) {
      cards[id] = cb;
    } else if (ca && cb) {
      cards[id] = (cb.updatedAt || 0) >= (ca.updatedAt || 0) ? cb : ca;
    }
  }
  let dailyNewDate = '';
  let dailyNewCount = 0;
  if (a.dailyNewDate > b.dailyNewDate) {
    dailyNewDate = a.dailyNewDate;
    dailyNewCount = a.dailyNewCount;
  } else if (b.dailyNewDate > a.dailyNewDate) {
    dailyNewDate = b.dailyNewDate;
    dailyNewCount = b.dailyNewCount;
  } else {
    dailyNewDate = a.dailyNewDate || b.dailyNewDate;
    dailyNewCount = Math.max(a.dailyNewCount, b.dailyNewCount);
  }
  const merged: SrsStorePayload = {
    version: 1,
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
    dailyNewDate,
    dailyNewCount,
    cards
  };
  return serializeSrsStateJson(merged);
}

function extractLearningStateFromSource(src?: Partial<UserProfile> | null): LearningStateSnapshot {
  const videoProgress = parseVideoProgressMap(src?.videoProgressJson);
  const lessonProgress = parseLessonProgressMap(src?.lessonProgressJson);
  const srsJson = serializeSrsStateJson(src?.srsJson);
  return {
    lastLessonId: String(src?.lastLessonId || '').trim().slice(0, 128),
    lastLessonTab: normalizeLearningTab(src?.lastLessonTab),
    lastLessonVideoIndex: normalizeLearningVideoIndex(src?.lastLessonVideoIndex),
    videoProgress,
    videoProgressJson: serializeVideoProgressMap(videoProgress),
    lessonProgress,
    lessonProgressJson: serializeLessonProgressMap(lessonProgress),
    srsJson,
    lastLessonUpdatedAt: String(src?.lastLessonUpdatedAt || '').trim().slice(0, 40)
  };
}

function mergeLearningStateFields(
  a?: Partial<UserProfile> | null,
  b?: Partial<UserProfile> | null
): {
  lastLessonId: string;
  lastLessonTab: string;
  lastLessonVideoIndex: number;
  videoProgressJson: string;
  lessonProgressJson: string;
  srsJson: string;
  lastLessonUpdatedAt: string;
} {
  const sa = extractLearningStateFromSource(a);
  const sb = extractLearningStateFromSource(b);
  const aMs = parseIsoTimestamp(sa.lastLessonUpdatedAt);
  const bMs = parseIsoTimestamp(sb.lastLessonUpdatedAt);
  let pick = sa;
  if (bMs > aMs) {
    pick = sb;
  } else if (aMs === 0 && bMs === 0) {
    if (!sa.lastLessonId && sb.lastLessonId) pick = sb;
  }
  const mergedProgress = mergeVideoProgressMaps(sa.videoProgress, sb.videoProgress);
  const mergedJson = serializeVideoProgressMap(mergedProgress);
  const mergedLessonProgress = mergeLessonProgressMaps(sa.lessonProgress, sb.lessonProgress);
  const mergedLessonJson = serializeLessonProgressMap(mergedLessonProgress);
  const mergedSrsJson = mergeSrsStateJson(sa.srsJson, sb.srsJson);
  return {
    lastLessonId: pick.lastLessonId,
    lastLessonTab: pick.lastLessonTab,
    lastLessonVideoIndex: pick.lastLessonVideoIndex,
    videoProgressJson: mergedJson,
    lessonProgressJson: mergedLessonJson,
    srsJson: mergedSrsJson,
    lastLessonUpdatedAt: pick.lastLessonUpdatedAt || (aMs >= bMs ? sa.lastLessonUpdatedAt : sb.lastLessonUpdatedAt)
  };
}

function readLocalLearningStateCache(uid: string): LearningStateSnapshot | null {
  try {
    const key = `${LEARNING_STATE_LOCAL_PREFIX}${uid || 'guest'}`;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UserProfile>;
    if (!parsed || typeof parsed !== 'object') return null;
    return extractLearningStateFromSource(parsed);
  } catch {
    return null;
  }
}

function writeLocalLearningStateCache(uid: string, snap: LearningStateSnapshot): void {
  try {
    const key = `${LEARNING_STATE_LOCAL_PREFIX}${uid || 'guest'}`;
    safeLocalStorageSetItem(
      key,
      JSON.stringify({
        lastLessonId: snap.lastLessonId,
        lastLessonTab: snap.lastLessonTab,
        lastLessonVideoIndex: snap.lastLessonVideoIndex,
        videoProgressJson: snap.videoProgressJson,
        lessonProgressJson: snap.lessonProgressJson,
        srsJson: snap.srsJson,
        lastLessonUpdatedAt: snap.lastLessonUpdatedAt
      })
    );
  } catch {
    // ignore storage errors
  }
}

async function syncLearningStateToFirestore(profile: UserProfile): Promise<boolean> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !profile?.email) return false;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable(false))) return false;
  if (String(fbUser.email || '').trim().toLowerCase() !== profile.email.trim().toLowerCase()) return false;
  const docPath = `users/${fbUser.uid}`;
  const ls = extractLearningStateFromSource(profile);
  try {
    const ref = doc(firestoreDb, 'users', fbUser.uid);
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      return await syncUserProfileToFirestore(profile);
    }
    const existingData = existing.data() as Record<string, unknown>;
    const merged = mergeLearningStateFields(existingData as Partial<UserProfile>, ls);
    await setDoc(
      ref,
      {
        lastLessonId: merged.lastLessonId,
        lastLessonTab: merged.lastLessonTab,
        lastLessonVideoIndex: merged.lastLessonVideoIndex,
        videoProgressJson: merged.videoProgressJson,
        lessonProgressJson: merged.lessonProgressJson,
        srsJson: merged.srsJson,
        lastLessonUpdatedAt: merged.lastLessonUpdatedAt || new Date().toISOString(),
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Non-fatal mirror
    }
    return false;
  }
}

async function syncUserProfileToFirestore(
  profile: UserProfile,
  options: { force?: boolean; studentUid?: string } = {}
): Promise<boolean> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !profile?.email) return false;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable(Boolean(options.force)))) return false;
  if (String(fbUser.email || '').trim().toLowerCase() !== profile.email.trim().toLowerCase()) return false;
  const docPath = `users/${fbUser.uid}`;
  const rawStudentUid = String(options.studentUid || profile.studentUid || profile.uid || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  const ls = extractLearningStateFromSource(profile);
  try {
    const ref = doc(firestoreDb, 'users', fbUser.uid);
    const existing = await getDoc(ref);
    const knownRegisteredAt = pickEarliestRegistrationIso(profile.registeredAt, profile.createdAt).slice(0, 40);
    if (!existing.exists()) {
      await setDoc(ref, {
        uid: fbUser.uid,
        ...(rawStudentUid ? { studentUid: rawStudentUid } : {}),
        username: String(profile.username || 'Learner').slice(0, 60),
        email: String(profile.email || '').slice(0, 160),
        phoneNumber: String(profile.phoneNumber || '').slice(0, 32),
        dob: /^\d{4}-\d{2}-\d{2}$/.test(String(profile.dob || '')) ? profile.dob : '',
        role: 'student',
        accountStatus: 'active',
        membershipStatus: 'free',
        membershipPlan: 'none',
        membershipExpiresAt: '',
        subscribedLessonIds: [],
        subscribedCourses: [],
        practiceLessonIds: [],
        practiceCourses: [],
        linkedProviders: ['password'],
        mustChangePassword: Boolean(profile.mustChangePassword),
        isNewUser: true,
        lastLessonId: ls.lastLessonId,
        lastLessonTab: ls.lastLessonTab,
        lastLessonVideoIndex: ls.lastLessonVideoIndex,
        videoProgressJson: ls.videoProgressJson,
        lessonProgressJson: ls.lessonProgressJson,
        srsJson: ls.srsJson,
        pendingUnlockRequestsJson: '[]',
        lastLessonUpdatedAt: ls.lastLessonUpdatedAt,
        ...(knownRegisteredAt ? { registeredAt: knownRegisteredAt } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    } else {
      const existingData = existing.data() as Record<string, unknown>;
      const mergedLs = mergeLearningStateFields(existingData as Partial<UserProfile>, ls);
      const exRegStr = typeof existingData.registeredAt === 'string' ? existingData.registeredAt.trim() : '';
      const resolvedRegisteredAt = exRegStr
        ? exRegStr.slice(0, 40)
        : pickEarliestRegistrationIso(profile.registeredAt, profile.createdAt, existingData.createdAt).slice(0, 40);
      await setDoc(
        ref,
        {
          ...(rawStudentUid ? { studentUid: rawStudentUid } : {}),
          username: String(profile.username || 'Learner').slice(0, 60),
          email: String(profile.email || '').slice(0, 160),
          phoneNumber: String(profile.phoneNumber || '').slice(0, 32),
          dob: /^\d{4}-\d{2}-\d{2}$/.test(String(profile.dob || '')) ? profile.dob : '',
          linkedProviders: Array.isArray(profile.linkedProviders) && profile.linkedProviders.length ? profile.linkedProviders.slice(0, 5) : ['password'],
          mustChangePassword: Boolean(profile.mustChangePassword),
          lastLessonId: mergedLs.lastLessonId,
          lastLessonTab: mergedLs.lastLessonTab,
          lastLessonVideoIndex: mergedLs.lastLessonVideoIndex,
          videoProgressJson: mergedLs.videoProgressJson,
          lessonProgressJson: mergedLs.lessonProgressJson,
          srsJson: mergedLs.srsJson,
          lastLessonUpdatedAt: mergedLs.lastLessonUpdatedAt,
          ...(resolvedRegisteredAt ? { registeredAt: resolvedRegisteredAt } : {}),
          updatedAt: serverTimestamp()
        },
        { merge: true }
      );
    }
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, docPath);
    } catch {
      // Non-fatal mirror
    }
    return false;
  }
}

const REQUEST_CODE_PREFIX = 'JIEDE-REQ1:';

function utf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToUtf8(b64u: string): string {
  const clean = String(b64u || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4 === 0 ? clean : clean + '='.repeat(4 - (clean.length % 4));
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function encodeSubscriptionRequestCode(req: Partial<SubscriptionRequest>): string {
  try {
    const payload = {
      id: String(req.requestId || ''),
      uid: String(req.studentUid || req.userId || ''),
      un: String(req.username || '').slice(0, 60),
      em: String(req.userEmail || '').trim().toLowerCase().slice(0, 160),
      ph: String(req.userPhone || '').slice(0, 32),
      pt: String(req.planType || 'course'),
      lid: String(req.lessonId || '').slice(0, 128),
      cn: String(req.courseName || 'HSK 2').slice(0, 80),
      lt: String(req.lessonTitle || '').slice(0, 160),
      al: String(req.amountLabel || '').slice(0, 60),
      cc: req.contactChannel === 'email' ? 'email' : req.contactChannel === 'viber' ? 'viber' : 'telegram',
      ch: String(req.contactHandle || '').slice(0, 120),
      nt: String(req.note || '').slice(0, 300),
      ca: String(req.createdAt || new Date().toISOString())
    };
    return REQUEST_CODE_PREFIX + utf8ToBase64Url(JSON.stringify(payload));
  } catch {
    return '';
  }
}

function decodeSubscriptionRequestCode(rawCode: string): SubscriptionRequest | null {
  const trimmed = String(rawCode || '').trim();
  const idx = trimmed.indexOf(REQUEST_CODE_PREFIX);
  if (idx === -1) return null;
  const tokenPart = trimmed.slice(idx + REQUEST_CODE_PREFIX.length).split(/\s+/)[0];
  if (!tokenPart) return null;
  try {
    const parsed = JSON.parse(base64UrlToUtf8(tokenPart)) as Record<string, unknown>;
    const requestId = String(parsed.id || '').trim();
    const userEmail = String(parsed.em || '').trim().toLowerCase();
    if (!requestId || (!userEmail && !parsed.uid)) return null;
    const rawPlan = String(parsed.pt || 'course').trim().toLowerCase();
    const planType: SubscriptionRequest['planType'] =
      rawPlan === 'annual' ||
      rawPlan === 'monthly' ||
      rawPlan === 'per_lesson' ||
      rawPlan === 'practice_lesson' ||
      rawPlan === 'practice_course' ||
      rawPlan === 'course'
        ? rawPlan
        : 'course';
    const createdAt = String(parsed.ca || new Date().toISOString());
    const cleanUid = String(parsed.uid || `usr_${requestId.replace(/^req_/, '')}`);
    return {
      requestId,
      userId: cleanUid,
      studentUid: cleanUid,
      username: String(parsed.un || userEmail.split('@')[0] || 'Learner'),
      userEmail,
      userPhone: String(parsed.ph || ''),
      planType,
      lessonId: String(parsed.lid || ''),
      courseName: normalizeCourseName(String(parsed.cn || 'HSK 2')),
      lessonTitle: String(parsed.lt || 'Course Pass'),
      amountLabel: String(parsed.al || ''),
      contactChannel: parsed.cc === 'email' ? 'email' : parsed.cc === 'viber' ? 'viber' : 'telegram',
      contactHandle: String(parsed.ch || ''),
      note: String(parsed.nt || ''),
      status: 'pending',
      adminNote: '',
      deliveredVia: 'local',
      requestCode: REQUEST_CODE_PREFIX + tokenPart,
      _pendingServerSync: true,
      createdAt,
      updatedAt: createdAt
    };
  } catch {
    return null;
  }
}

function isProfileEntitled(p?: Partial<UserProfile> | null): boolean {
  if (!p) return false;
  if (normalizeAccountStatus(p.accountStatus, p.email) === 'inactive') return false;
  const eff = evaluateMembershipLifecycle(p.membershipStatus, p.membershipExpiresAt).status;
  if (eff === 'inactive') return false;
  if (eff === 'active' || eff === 'grace_period') return true;
  if (Array.isArray(p.subscribedCourses) && p.subscribedCourses.length > 0) return true;
  if (Array.isArray(p.subscribedLessonIds) && p.subscribedLessonIds.length > 0) return true;
  if (Array.isArray(p.practiceCourses) && p.practiceCourses.length > 0) return true;
  if (Array.isArray(p.practiceLessonIds) && p.practiceLessonIds.length > 0) return true;
  if (Array.isArray(p.coursePasses) && p.coursePasses.length > 0) return true;
  return false;
}

function getMembershipTimestampMs(p?: Partial<UserProfile> | null): number {
  if (!p) return 0;
  return parseIsoTimestamp(p.membershipUpdatedAt);
}

function mergeProfilesEntitlementSafe(
  remoteProfile: UserProfile,
  localProfile: UserProfile,
  localIsAdminEdited = false,
  localPendingGithubSync = false
): UserProfile {
  const remoteTs = parseIsoTimestamp(remoteProfile.updatedAt);
  const localTs = parseIsoTimestamp(localProfile.updatedAt);
  const remoteMemMs = getMembershipTimestampMs(remoteProfile);
  const localMemMs = getMembershipTimestampMs(localProfile);
  const earliestRegisteredAt = pickEarliestRegistrationIso(
    remoteProfile.registeredAt,
    remoteProfile.createdAt,
    localProfile.registeredAt,
    localProfile.createdAt
  );
  const resolvedCreatedAt = earliestRegisteredAt || localProfile.createdAt || remoteProfile.createdAt || '';

  if (localIsAdminEdited) {
    const remoteMemClearlyNewer =
      !localPendingGithubSync &&
      ((localMemMs > 0 && remoteMemMs > localMemMs + 1000) ||
        (localMemMs === 0 && remoteMemMs > 0 && remoteTs > localTs + 1000));
    if (remoteMemClearlyNewer) {
      const remoteExp = remoteProfile.membershipExpiresAt || '';
      const remoteLife = evaluateMembershipLifecycle(remoteProfile.membershipStatus, remoteExp);
      const mergedLearning = mergeLearningStateFields(remoteProfile, localProfile);
      const resolvedMemUpdatedAt = String(
        remoteProfile.membershipUpdatedAt || localProfile.membershipUpdatedAt || ''
      ).trim();
      return {
        ...localProfile,
        ...remoteProfile,
        ...mergedLearning,
        uid: remoteProfile.uid || localProfile.uid,
        studentUid: remoteProfile.studentUid || localProfile.studentUid,
        firestoreUid: remoteProfile.firestoreUid || localProfile.firestoreUid,
        role: normalizeUserRole(remoteProfile.role, remoteProfile.email),
        accountStatus: normalizeAccountStatus(remoteProfile.accountStatus, remoteProfile.email),
        membershipStatus: remoteLife.status,
        daysUntilExpiry: remoteLife.daysRemaining,
        membershipPlan: normalizePlan(remoteProfile.membershipPlan),
        membershipExpiresAt: remoteExp,
        ...(resolvedMemUpdatedAt ? { membershipUpdatedAt: resolvedMemUpdatedAt } : {}),
        createdAt: resolvedCreatedAt,
        ...(earliestRegisteredAt ? { registeredAt: earliestRegisteredAt } : {})
      };
    }
    return {
      ...localProfile,
      createdAt: resolvedCreatedAt,
      ...(earliestRegisteredAt ? { registeredAt: earliestRegisteredAt } : {})
    };
  }

  const remoteEntitled = isProfileEntitled(remoteProfile);
  const localEntitled = isProfileEntitled(localProfile);

  // Two-track timestamp resolution:
  // 1) Membership fields are governed strictly by membershipUpdatedAt so student profile/learning-state/password edits never revert Active memberships.
  // 2) Legacy records lacking membershipUpdatedAt never let an un-timestamped free/shadow record downgrade an entitled record.
  const newerMeta = localTs > remoteTs ? localProfile : remoteProfile;
  let keepRemoteEntitlements: boolean;
  if (remoteMemMs > 0 && localMemMs > 0 && remoteMemMs !== localMemMs) {
    keepRemoteEntitlements = remoteMemMs > localMemMs;
  } else if (remoteMemMs > 0 && localMemMs === 0) {
    if (remoteEntitled || !localEntitled) {
      keepRemoteEntitlements = true;
    } else {
      // Only allow an unentitled record with membershipUpdatedAt to downgrade a legacy active record if the membership change happened after the legacy update.
      keepRemoteEntitlements = localTs === 0 || remoteMemMs > localTs;
    }
  } else if (localMemMs > 0 && remoteMemMs === 0) {
    if (localEntitled || !remoteEntitled) {
      keepRemoteEntitlements = false;
    } else {
      keepRemoteEntitlements = !(remoteTs === 0 || localMemMs > remoteTs);
    }
  } else if (remoteEntitled !== localEntitled) {
    keepRemoteEntitlements = remoteEntitled;
  } else {
    keepRemoteEntitlements = remoteTs >= localTs;
  }
  const entSrc = keepRemoteEntitlements ? remoteProfile : localProfile;

  const unionUnique = (a?: string[], b?: string[]) =>
    Array.from(new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])].filter(Boolean)));

  const shouldUnionEntitlements =
    remoteEntitled &&
    localEntitled &&
    ((remoteMemMs > 0 && remoteMemMs === localMemMs) ||
      (remoteMemMs === 0 && localMemMs === 0 && remoteTs === localTs));
  const accSrc =
    remoteMemMs !== localMemMs
      ? keepRemoteEntitlements
        ? remoteProfile
        : localProfile
      : remoteTs >= localTs
      ? remoteProfile
      : localProfile;
  const resolvedExp = entSrc.membershipExpiresAt || '';
  const rawPickedStatus = entSrc.membershipStatus;
  const evaluatedLifecycle = evaluateMembershipLifecycle(rawPickedStatus, resolvedExp);
  const resolvedMemUpdatedAt = String(
    entSrc.membershipUpdatedAt ||
      (keepRemoteEntitlements ? localProfile.membershipUpdatedAt : remoteProfile.membershipUpdatedAt) ||
      ''
  ).trim();

  const mergedLearning = mergeLearningStateFields(remoteProfile, localProfile);

  return {
    ...remoteProfile,
    ...newerMeta,
    ...mergedLearning,
    uid: remoteProfile.uid || localProfile.uid,
    studentUid: remoteProfile.studentUid || localProfile.studentUid,
    firestoreUid: remoteProfile.firestoreUid || localProfile.firestoreUid,
    role:
      remoteProfile.role === 'admin' || localProfile.role === 'admin'
        ? 'admin'
        : normalizeUserRole(newerMeta.role, newerMeta.email),
    accountStatus: normalizeAccountStatus(accSrc.accountStatus, newerMeta.email),
    membershipStatus: evaluatedLifecycle.status,
    daysUntilExpiry: evaluatedLifecycle.daysRemaining,
    membershipPlan: normalizePlan(entSrc.membershipPlan),
    membershipExpiresAt: resolvedExp,
    ...(resolvedMemUpdatedAt ? { membershipUpdatedAt: resolvedMemUpdatedAt } : {}),
    createdAt: resolvedCreatedAt,
    ...(earliestRegisteredAt ? { registeredAt: earliestRegisteredAt } : {}),
    subscribedLessonIds: shouldUnionEntitlements
      ? unionUnique(remoteProfile.subscribedLessonIds, localProfile.subscribedLessonIds)
      : [...(entSrc.subscribedLessonIds || [])],
    subscribedCourses: shouldUnionEntitlements
      ? unionUnique(remoteProfile.subscribedCourses, localProfile.subscribedCourses)
      : [...(entSrc.subscribedCourses || [])],
    practiceLessonIds: shouldUnionEntitlements
      ? unionUnique(remoteProfile.practiceLessonIds, localProfile.practiceLessonIds)
      : [...(entSrc.practiceLessonIds || [])],
    practiceCourses: shouldUnionEntitlements
      ? unionUnique(remoteProfile.practiceCourses, localProfile.practiceCourses)
      : [...(entSrc.practiceCourses || [])],
    coursePasses: shouldUnionEntitlements
      ? unionUnique(remoteProfile.coursePasses, localProfile.coursePasses)
      : [...(entSrc.coursePasses || entSrc.subscribedCourses || [])]
  };
}

async function waitForFirebaseAuthReady(timeoutMs = 1500): Promise<void> {
  try {
    const authAny = firebaseAuth as unknown as { authStateReady?: () => Promise<void> };
    if (typeof authAny?.authStateReady === 'function') {
      await Promise.race([
        authAny.authStateReady(),
        new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))
      ]);
    }
  } catch {
    // ignore auth ready timeout
  }
}

function isFirestoreAdminReady(): boolean {
  const fbUser = firebaseAuth.currentUser;
  return Boolean(
    fbUser &&
      String(fbUser.email || '').trim().toLowerCase() === ADMIN_EMAIL &&
      fbUser.emailVerified
  );
}

async function syncUserPendingUnlocksToFirestore(
  profile: UserProfile | null,
  pendingJson: string
): Promise<boolean> {
  if (!profile?.email) return false;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable(true))) return false;
  await waitForFirebaseAuthReady(1200);
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) return false;
  const safeJson = serializePendingUnlockRequestsJson(parsePendingUnlockRequestsJson(pendingJson));
  const docPath = `users/${fbUser.uid}`;
  try {
    const ref = doc(firestoreDb, 'users', fbUser.uid);
    const snap = await getDoc(ref).catch(() => null);
    if (!snap || !snap.exists()) return false;
    await setDoc(
      ref,
      {
        pendingUnlockRequestsJson: safeJson,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.UPDATE, docPath);
    } catch {
      // non-fatal mirror
    }
    return false;
  }
}

interface PendingUnlockMirrorItem {
  requestId: string;
  planType: string;
  lessonId: string;
  courseName: string;
  amountLabel: string;
  status: 'pending';
  createdAt: string;
}

function normalizePendingUnlockItem(raw: any): PendingUnlockMirrorItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const requestId = String(raw.requestId || raw.id || '').trim().slice(0, 80);
  if (!requestId) return null;
  const status = String(raw.status || 'pending').trim().toLowerCase();
  if (status !== 'pending') return null;
  const rawPlan = String(raw.planType || 'course').trim().toLowerCase();
  const planType = ['per_lesson', 'practice_lesson', 'practice_course', 'course', 'monthly', 'annual'].includes(rawPlan)
    ? rawPlan
    : 'course';
  return {
    requestId,
    planType,
    lessonId: String(raw.lessonId || '').trim().slice(0, 128),
    courseName: String(raw.courseName || '').trim().slice(0, 80),
    amountLabel: String(raw.amountLabel || '').trim().slice(0, 60),
    status: 'pending',
    createdAt: String(raw.createdAt || raw.updatedAt || '').trim().slice(0, 40)
  };
}

function parsePendingUnlockRequestsJson(raw: unknown): PendingUnlockMirrorItem[] {
  let arr: any = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      arr = JSON.parse(trimmed);
    } catch {
      return [];
    }
  } else if (Array.isArray(raw)) {
    arr = raw;
  }
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: PendingUnlockMirrorItem[] = [];
  for (const item of arr) {
    const norm = normalizePendingUnlockItem(item);
    if (!norm || seen.has(norm.requestId)) continue;
    seen.add(norm.requestId);
    out.push(norm);
    if (out.length >= 40) break;
  }
  return out;
}

function serializePendingUnlockRequestsJson(items: PendingUnlockMirrorItem[]): string {
  const clean = parsePendingUnlockRequestsJson(items);
  let jsonStr = JSON.stringify(clean);
  while (jsonStr.length > 7900 && clean.length > 0) {
    clean.pop();
    jsonStr = JSON.stringify(clean);
  }
  return jsonStr;
}

function buildPendingUnlockRequestsJsonForUser(
  requests: SubscriptionRequest[],
  userId?: string,
  excludeRequestId?: string
): string {
  const uid = String(userId || '').trim();
  const excluded = String(excludeRequestId || '').trim();
  const filtered = (Array.isArray(requests) ? requests : [])
    .filter((r) => {
      if (!r || String(r.status || '').trim().toLowerCase() !== 'pending') return false;
      if (excluded && String(r.requestId || '').trim() === excluded) return false;
      if (uid && String(r.userId || '').trim() !== uid && String(r.studentUid || '').trim() !== uid) return false;
      return true;
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return serializePendingUnlockRequestsJson(
    filtered.map(normalizePendingUnlockItem).filter(Boolean) as PendingUnlockMirrorItem[]
  );
}

async function syncSubscriptionRequestToFirestore(
  reqDoc: SubscriptionRequest,
  profile: UserProfile,
  allMyRequests?: SubscriptionRequest[]
): Promise<boolean> {
  if (!reqDoc?.requestId || !profile?.email) return false;
  if (!(await probeFirestoreReachable(true))) return false;
  await waitForFirebaseAuthReady(1500);
  if (!firebaseAuth.currentUser) {
    let sessCreds: { email?: string; password?: string } | null = null;
    try {
      const raw = safeSessionStorageGet('linguapath_session_creds_v1');
      if (raw) sessCreds = JSON.parse(raw);
    } catch {
      sessCreds = null;
    }
    const targetEmail = String(profile.email || '').trim().toLowerCase();
    const credEmail = String(transientSessionCreds?.email || sessCreds?.email || '').trim().toLowerCase();
    const credPassword = String(
      (transientSessionCreds && transientSessionCreds.email.toLowerCase() === targetEmail ? transientSessionCreds.password : '') ||
        (sessCreds && String(sessCreds.email || '').trim().toLowerCase() === targetEmail ? sessCreds.password || '' : '')
    );
    if (credEmail === targetEmail && credPassword) {
      await ensureFirebaseAuthSession(credEmail, credPassword, profile.username, 'login').catch(() => {});
    }
  }
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) return false;
  const studentUid = String(reqDoc.studentUid || profile.studentUid || profile.uid || reqDoc.userId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  const userSynced = await withFirestoreTimeout(
    syncUserProfileToFirestore(profile, { force: true, studentUid }),
    8000,
    'student profile sync'
  ).catch(() => false);
  if (!userSynced) return false;

  const cleanReqId = sanitizeDocId(reqDoc.requestId);
  const path = `subscriptionRequests/${cleanReqId}`;
  try {
    await withFirestoreTimeout(
      setDoc(doc(firestoreDb, 'subscriptionRequests', cleanReqId), {
        requestId: cleanReqId,
        userId: fbUser.uid,
        ...(studentUid ? { studentUid } : {}),
        username: String(reqDoc.username || profile.username || 'Learner').slice(0, 60),
        userEmail: String(reqDoc.userEmail || profile.email || '').trim().toLowerCase().slice(0, 160),
        userPhone: String(reqDoc.userPhone || profile.phoneNumber || '').slice(0, 32),
        planType: reqDoc.planType,
        lessonId: String(reqDoc.lessonId || '').slice(0, 128),
        courseName: normalizeCourseName(reqDoc.courseName || 'HSK 2').slice(0, 80),
        lessonTitle: String(reqDoc.lessonTitle || reqDoc.planType).slice(0, 160),
        amountLabel: String(reqDoc.amountLabel || '').slice(0, 40),
        contactChannel: reqDoc.contactChannel === 'email' ? 'email' : reqDoc.contactChannel === 'viber' ? 'viber' : 'telegram',
        contactHandle: String(reqDoc.contactHandle || '').slice(0, 80),
        note: String(reqDoc.note || '').slice(0, 400),
        status: 'pending',
        adminNote: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      }),
      10000,
      'subscription request write'
    );
    const combinedList = [
      reqDoc,
      ...(Array.isArray(allMyRequests) ? allMyRequests.filter((r) => r.requestId !== reqDoc.requestId) : [])
    ];
    const nextPendingJson =
      profile.pendingUnlockRequestsJson && parsePendingUnlockRequestsJson(profile.pendingUnlockRequestsJson).some((x) => x.requestId === reqDoc.requestId)
        ? serializePendingUnlockRequestsJson(parsePendingUnlockRequestsJson(profile.pendingUnlockRequestsJson))
        : buildPendingUnlockRequestsJsonForUser(combinedList);
    await syncUserPendingUnlocksToFirestore(profile, nextPendingJson).catch(() => false);
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, path);
    } catch {
      // non-fatal cloud queue fallback
    }
    return false;
  }
}

async function cancelSubscriptionRequestInFirestore(requestId: string): Promise<boolean> {
  const cleanId = sanitizeDocId(requestId);
  if (!cleanId) return false;
  await waitForFirebaseAuthReady(1000);
  if (!firebaseAuth.currentUser) return false;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable())) return false;
  const path = `subscriptionRequests/${cleanId}`;
  try {
    const reqRef = doc(firestoreDb, 'subscriptionRequests', cleanId);
    const snap = await getDoc(reqRef).catch(() => null);
    if (!snap || !snap.exists()) return true;
    await deleteDoc(reqRef);
    return true;
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.DELETE, path);
    } catch {
      // non-fatal fallback
    }
    return false;
  }
}

function importSubscriptionRequestFromCode(rawCode: string): {
  request: SubscriptionRequest;
  userCreated: boolean;
} {
  if (!state.user || !getComputedAdmin()) {
    throw new Error('Administrator access required.');
  }
  const decoded = decodeSubscriptionRequestCode(rawCode);
  if (!decoded) {
    throw new Error('Invalid Request Code. Please paste the full code starting with JIEDE-REQ1:.');
  }
  const overlay = readOverlayStore();
  const merged = getMergedDataset();
  const emailLower = String(decoded.userEmail || '').trim().toLowerCase();
  const existingUserEntry =
    merged.users[decoded.userId] ||
    (decoded.studentUid ? merged.users[decoded.studentUid] : undefined) ||
    Object.values(merged.users).find(
      (u) => emailLower && String(u?.profile?.email || '').trim().toLowerCase() === emailLower
    );

  let userCreated = false;
  const resolvedUid = existingUserEntry?.profile?.uid || decoded.studentUid || decoded.userId;
  if (!existingUserEntry) {
    const nowIso = new Date().toISOString();
    const newProfile: UserProfile = {
      uid: resolvedUid,
      studentUid: decoded.studentUid || resolvedUid,
      username: decoded.username || emailLower.split('@')[0] || 'Learner',
      email: emailLower,
      phoneNumber: decoded.userPhone || '',
      dob: '',
      role: emailLower === ADMIN_EMAIL ? 'admin' : 'student',
      membershipStatus: 'free',
      membershipPlan: 'none',
      membershipExpiresAt: '',
      subscribedLessonIds: [],
      subscribedCourses: [],
      practiceLessonIds: [],
      practiceCourses: [],
      coursePasses: [],
      linkedProviders: ['password'],
      mustChangePassword: false,
      createdAt: decoded.createdAt ? String(decoded.createdAt) : nowIso,
      updatedAt: nowIso
    };
    overlay.users[resolvedUid] = {
      profile: newProfile,
      passwordHash: '',
      _adminEditedLocal: true
    };
    userCreated = true;
  }

  const importedReq: SubscriptionRequest = {
    ...decoded,
    userId: resolvedUid,
    studentUid: decoded.studentUid || resolvedUid,
    deliveredVia: 'local',
    _pendingServerSync: true
  };
  overlay.requests[importedReq.requestId] = importedReq;
  if (overlay.cancelledRequestIds?.[importedReq.requestId]) {
    delete overlay.cancelledRequestIds[importedReq.requestId];
  }
  writeOverlayStore(overlay);

  const nextDataset = getMergedDataset();
  reconcileDatasetWithLessons(nextDataset);
  syncMemoryFromDataset(nextDataset);
  emitState();
  return { request: importedReq, userCreated };
}

let lastAdminFirestorePullAt = 0;
let pendingAdminFirestorePull: Promise<{
  requestsCount: number;
  usersCount: number;
  pendingPulledCount: number;
  firestoreAdminReady: boolean;
}> | null = null;

async function pullFirestoreRequestsAndUsersForAdmin(
  options: { force?: boolean } = {}
): Promise<{
  requestsCount: number;
  usersCount: number;
  pendingPulledCount: number;
  firestoreAdminReady: boolean;
}> {
  if (!getComputedAdmin()) {
    return { requestsCount: 0, usersCount: 0, pendingPulledCount: 0, firestoreAdminReady: false };
  }
  if (!options.force && Date.now() - lastAdminFirestorePullAt < 10000 && pendingAdminFirestorePull) {
    return pendingAdminFirestorePull;
  }
  const run = (async () => {
    await waitForFirebaseAuthReady(1500);
    if (!isFirestoreAdminReady()) {
      return { requestsCount: 0, usersCount: 0, pendingPulledCount: 0, firestoreAdminReady: false };
    }
    if (!(await probeFirestoreReachable(Boolean(options.force)))) {
      return { requestsCount: 0, usersCount: 0, pendingPulledCount: 0, firestoreAdminReady: true };
    }

    let fsUsersCount = 0;
    let fsReqsCount = 0;
    let pendingPulledCount = 0;
    const overlay = readOverlayStore();
    const dataset = getMergedDataset();
    let overlayChanged = false;

    const findMatchingUserKey = (fsUid: string, studentUid: string, email: string): string | null => {
      const cleanEmail = email.trim().toLowerCase();
      if (studentUid && (overlay.users[studentUid] || dataset.users[studentUid])) return studentUid;
      if (fsUid && (overlay.users[fsUid] || dataset.users[fsUid])) return fsUid;
      for (const [k, rec] of Object.entries(overlay.users)) {
        if (
          (rec?.profile?.firestoreUid && rec.profile.firestoreUid === fsUid) ||
          (cleanEmail && String(rec?.profile?.email || '').trim().toLowerCase() === cleanEmail)
        ) {
          return k;
        }
      }
      for (const [k, rec] of Object.entries(dataset.users)) {
        if (
          (rec?.profile?.firestoreUid && rec.profile.firestoreUid === fsUid) ||
          (cleanEmail && String(rec?.profile?.email || '').trim().toLowerCase() === cleanEmail)
        ) {
          return k;
        }
      }
      return null;
    };

    try {
      const userSnap = await getDocs(collection(firestoreDb, 'users'));
      fsUsersCount = userSnap.size;
      userSnap.forEach((docSnap) => {
        const raw = docSnap.data() as Record<string, unknown>;
        const fsUid = String(raw.uid || docSnap.id || '').trim();
        const studentUid = String(raw.studentUid || '').trim();
        const email = String(raw.email || '').trim().toLowerCase().slice(0, 160);
        if (!email) return;
        if (isDeletedUserInDataset(overlay, studentUid || fsUid, email)) {
          try {
            void deleteDoc(doc(firestoreDb, 'users', docSnap.id)).catch(() => {});
          } catch (_) {}
          return;
        }
        const createdAt = pickEarliestRegistrationIso(raw.registeredAt, firestoreTimestampToIso(raw.createdAt));
        const updatedAt = firestoreTimestampToIso(raw.updatedAt) || new Date().toISOString();
        const membershipUpdatedAt =
          firestoreTimestampToIso(raw.membershipUpdatedAt) ||
          (typeof raw.membershipUpdatedAt === 'string' ? raw.membershipUpdatedAt.trim().slice(0, 40) : '');
        const expiresAt = normalizeExcelDob(raw.membershipExpiresAt);
        const lifecycle = evaluateMembershipLifecycle(raw.membershipStatus, expiresAt);
        const fsProfile: UserProfile = {
          uid: studentUid || fsUid,
          studentUid: studentUid || undefined,
          firestoreUid: fsUid,
          username: String(raw.username || email.split('@')[0] || 'Learner').slice(0, 60),
          email,
          phoneNumber: String(raw.phoneNumber || '').slice(0, 32),
          dob: normalizeExcelDob(raw.dob),
          role: normalizeUserRole(raw.role, email),
          accountStatus: normalizeAccountStatus(raw.accountStatus, email),
          membershipStatus: lifecycle.status,
          daysUntilExpiry: lifecycle.daysRemaining,
          membershipPlan: normalizePlan(raw.membershipPlan),
          membershipExpiresAt: expiresAt,
          ...(membershipUpdatedAt ? { membershipUpdatedAt } : {}),
          subscribedLessonIds: Array.isArray(raw.subscribedLessonIds)
            ? raw.subscribedLessonIds.map((x) => sanitizeDocId(String(x)))
            : [],
          subscribedCourses: Array.isArray(raw.subscribedCourses)
            ? raw.subscribedCourses.map((c) => normalizeCourseName(c))
            : [],
          practiceLessonIds: Array.isArray(raw.practiceLessonIds)
            ? raw.practiceLessonIds.map((x) => sanitizeDocId(String(x)))
            : [],
          practiceCourses: Array.isArray(raw.practiceCourses)
            ? raw.practiceCourses.map((c) => normalizeCourseName(c))
            : [],
          linkedProviders: Array.isArray(raw.linkedProviders)
            ? raw.linkedProviders.map(String)
            : ['password'],
          mustChangePassword: Boolean(raw.mustChangePassword),
          isNewUser: Boolean(raw.isNewUser),
          ...(createdAt ? { registeredAt: createdAt } : {}),
          createdAt,
          updatedAt
        };

        const existingKey = findMatchingUserKey(fsUid, studentUid, email);
        if (existingKey) {
          const curEntry = overlay.users[existingKey] || dataset.users[existingKey];
          if (curEntry?.profile) {
            const earliestReg = pickEarliestRegistrationIso(
              curEntry.profile.registeredAt,
              curEntry.profile.createdAt,
              fsProfile.registeredAt,
              fsProfile.createdAt
            );
            const curHasDiffReg =
              Boolean(earliestReg) &&
              (parseRegistrationMs(curEntry.profile.createdAt) === 0 ||
                parseRegistrationMs(earliestReg) < parseRegistrationMs(curEntry.profile.createdAt) ||
                !curEntry.profile.registeredAt);
            const nextProf: UserProfile = {
              ...curEntry.profile,
              firestoreUid: curEntry.profile.firestoreUid || fsUid,
              studentUid: curEntry.profile.studentUid || studentUid || curEntry.profile.uid,
              ...(earliestReg ? { createdAt: earliestReg, registeredAt: earliestReg } : {})
            };
            const fsTs = parseIsoTimestamp(fsProfile.updatedAt);
            const curTs = parseIsoTimestamp(curEntry.profile.updatedAt);
            const fsMemMs = getMembershipTimestampMs(fsProfile);
            const curMemMs = getMembershipTimestampMs(curEntry.profile);
            const curPendingGh = Boolean((curEntry as any)._pendingGithubSync);
            const shouldAdoptFirestore =
              !curPendingGh &&
              (fsMemMs > curMemMs ||
                (!curEntry._adminEditedLocal && fsTs > curTs) ||
                (Boolean(curEntry._adminEditedLocal) && fsMemMs > curMemMs + 1000) ||
                (!curEntry._adminEditedLocal &&
                  isProfileEntitled(fsProfile) &&
                  !isProfileEntitled(curEntry.profile) &&
                  fsTs >= curTs));
            if (shouldAdoptFirestore) {
              const mergedProf = mergeProfilesEntitlementSafe(
                fsProfile,
                nextProf,
                Boolean(curEntry._adminEditedLocal),
                curPendingGh
              );
              mergedProf.uid = curEntry.profile.uid;
              mergedProf.studentUid = curEntry.profile.studentUid || studentUid || curEntry.profile.uid;
              mergedProf.firestoreUid =
                fsUid !== mergedProf.studentUid ? fsUid : curEntry.profile.firestoreUid || fsUid;
              if (curEntry.profile.isNewUser === false) {
                mergedProf.isNewUser = false;
              }
              overlay.users[curEntry.profile.uid] = {
                profile: mergedProf,
                passwordHash: curEntry.passwordHash || '',
                _syncedToBackend: Boolean((curEntry as any)._syncedToBackend),
                _adminEditedLocal: Boolean(curEntry._adminEditedLocal),
                _pendingGithubSync: Boolean((curEntry as any)._pendingGithubSync),
                _githubSyncedAt: Number((curEntry as any)._githubSyncedAt) || 0
              };
              overlayChanged = true;
            } else if (!curEntry.profile.firestoreUid || curHasDiffReg) {
              overlay.users[curEntry.profile.uid] = {
                profile: nextProf,
                passwordHash: curEntry.passwordHash || '',
                _syncedToBackend: Boolean((curEntry as any)._syncedToBackend),
                _adminEditedLocal: Boolean(curEntry._adminEditedLocal),
                _pendingGithubSync: Boolean((curEntry as any)._pendingGithubSync),
                _githubSyncedAt: Number((curEntry as any)._githubSyncedAt) || 0
              };
              overlayChanged = true;
            }
          }
        } else {
          const targetUid = studentUid || fsUid;
          overlay.users[targetUid] = {
            profile: { ...fsProfile, uid: targetUid },
            passwordHash: ''
          };
          overlayChanged = true;
        }
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, 'users');
      } catch {
        // ignore if Firestore unreachable
      }
    }

    try {
      const reqSnap = await getDocs(collection(firestoreDb, 'subscriptionRequests'));
      fsReqsCount = reqSnap.size;
      const cancelledMap = overlay.cancelledRequestIds || {};
      reqSnap.forEach((docSnap) => {
        const raw = docSnap.data() as Record<string, unknown>;
        const requestId = String(raw.requestId || docSnap.id || '').trim();
        if (!requestId) return;
        const createdAt = firestoreTimestampToIso(raw.createdAt);
        const updatedAt = firestoreTimestampToIso(raw.updatedAt) || createdAt || new Date().toISOString();
        const cancelEntry = cancelledMap[requestId];
        if (cancelEntry && parseIsoTimestamp(cancelEntry.updatedAt) >= parseIsoTimestamp(updatedAt)) {
          return;
        }
        const fsUserId = String(raw.userId || '').trim();
        const fsStudentUid = String(raw.studentUid || '').trim();
        const fsEmail = String(raw.userEmail || '').trim().toLowerCase();
        const matchedKey = findMatchingUserKey(fsUserId, fsStudentUid, fsEmail);
        const resolvedStudentUid = matchedKey || fsStudentUid || fsUserId;
        const statusRaw = String(raw.status || 'pending').trim().toLowerCase();
        const fsStatus: SubscriptionRequest['status'] =
          statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
        const rawPlan = String(raw.planType || 'course').trim().toLowerCase();
        const planType: SubscriptionRequest['planType'] =
          rawPlan === 'annual' ||
          rawPlan === 'monthly' ||
          rawPlan === 'per_lesson' ||
          rawPlan === 'practice_lesson' ||
          rawPlan === 'practice_course' ||
          rawPlan === 'course'
            ? rawPlan
            : 'course';

        const existingLocal = overlay.requests[requestId] || dataset.requests[requestId];
        const existingIsProcessed = existingLocal && existingLocal.status !== 'pending';
        const existingLocalNewer =
          existingLocal &&
          (existingIsProcessed || parseIsoTimestamp(existingLocal.updatedAt) > parseIsoTimestamp(updatedAt));

        const baseReq: SubscriptionRequest = {
          requestId,
          userId: resolvedStudentUid,
          studentUid: resolvedStudentUid,
          firestoreUid: fsUserId,
          username: String(raw.username || ''),
          userEmail: fsEmail,
          userPhone: String(raw.userPhone || ''),
          planType,
          lessonId: String(raw.lessonId || ''),
          courseName: raw.courseName ? normalizeCourseName(raw.courseName) : 'HSK 2',
          lessonTitle: String(raw.lessonTitle || planType),
          amountLabel: String(raw.amountLabel || ''),
          contactChannel: raw.contactChannel === 'email' ? 'email' : raw.contactChannel === 'viber' ? 'viber' : 'telegram',
          contactHandle: String(raw.contactHandle || ''),
          note: String(raw.note || ''),
          status: fsStatus,
          adminNote: String(raw.adminNote || ''),
          deliveredVia: 'firestore',
          _firestoreSynced: true,
          _pendingServerSync: !baseWorkbookStore.requests[requestId],
          createdAt,
          updatedAt
        };

        if (existingLocalNewer && existingLocal) {
          overlay.requests[requestId] = {
            ...existingLocal,
            firestoreUid: fsUserId,
            studentUid: resolvedStudentUid,
            deliveredVia: existingLocal.deliveredVia || 'firestore',
            _firestoreSynced: true
          };
        } else {
          overlay.requests[requestId] = baseReq;
          if (fsStatus === 'pending') pendingPulledCount++;
        }
        overlayChanged = true;
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, 'subscriptionRequests');
      } catch {
        // ignore
      }
    }

    try {
      const upSnap = await getDocs(collection(firestoreDb, 'userProgress'));
      upSnap.forEach((docSnap) => {
        const rawFs = docSnap.data() as Record<string, unknown>;
        const fsUid = String(rawFs.uid || docSnap.id || '').trim();
        if (!fsUid) return;
        const matchedKey = findMatchingUserKey(fsUid, '', '') || fsUid;
        const updatedIso = firestoreTimestampToIso(rawFs.updatedAt);
        const normalizedFs = normalizeUserProgress(
          {
            uid: matchedKey,
            currentStreak: Number(rawFs.currentStreak) || 0,
            bestStreak: Number(rawFs.bestStreak) || 0,
            lastCompletedDate: String(rawFs.lastCompletedDate || ''),
            streakDates: Array.isArray(rawFs.streakDates) ? (rawFs.streakDates as string[]) : [],
            completedLessonIds: Array.isArray(rawFs.completedLessonIds) ? (rawFs.completedLessonIds as string[]) : [],
            reminderEnabled: rawFs.reminderEnabled !== false,
            reminderTime: String(rawFs.reminderTime || '18:00'),
            lastNotifiedDate: String(rawFs.lastNotifiedDate || ''),
            skillProgress: sanitizeSkillProgressMap(rawFs.skillProgress),
            missedItems: sanitizeMissedItemsList(rawFs.missedItems),
            updatedAt: updatedIso
          },
          matchedKey
        );
        const existingLocal = overlay.progress[matchedKey] || dataset.progress[matchedKey] || null;
        const best = pickBestUserProgress(matchedKey, normalizedFs, existingLocal);
        if (best) {
          overlay.progress[matchedKey] = best;
          overlayChanged = true;
        }
      });
    } catch {
      // non-fatal Firestore admin progress pull
    }

    lastAdminFirestorePullAt = Date.now();
    if (overlayChanged) {
      writeOverlayStore(overlay);
      const nextMerged = getMergedDataset();
      reconcileDatasetWithLessons(nextMerged);
      syncMemoryFromDataset(nextMerged);
      emitState();
    }
    return {
      requestsCount: fsReqsCount,
      usersCount: fsUsersCount,
      pendingPulledCount,
      firestoreAdminReady: true
    };
  })();

  pendingAdminFirestorePull = run;
  try {
    return await run;
  } finally {
    if (pendingAdminFirestorePull === run) pendingAdminFirestorePull = null;
  }
}

const mirroredAdminRequestIds = new Set<string>();
let activeAdminRequestsUnsub: (() => void) | null = null;
const adminLiveRequestListeners = new Set<
  (info: { pendingCount: number; newlyAdded: SubscriptionRequest[] }) => void
>();
let knownAdminPendingReqIds = new Set<string>();
let adminLiveRequestsPrimed = false;

async function mirrorAdminRequestsToFirestore(requests?: SubscriptionRequest[]): Promise<number> {
  if (!getComputedAdmin() || !isFirestoreAdminReady()) return 0;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable())) return 0;
  const list = Array.isArray(requests) ? requests : state.allRequests || [];
  const candidates = list
    .filter((r) => r && r.requestId && !r._firestoreSynced && !mirroredAdminRequestIds.has(r.requestId))
    .slice(0, 25);
  if (candidates.length === 0) return 0;

  let mirrored = 0;
  for (const r of candidates) {
    const cleanReqId = sanitizeDocId(r.requestId);
    if (!cleanReqId) continue;
    const rawUserId = sanitizeDocId(String(r.firestoreUid || r.userId || r.studentUid || ''));
    if (!rawUserId) continue;
    const studentUid = sanitizeDocId(String(r.studentUid || r.userId || ''));
    const ref = doc(firestoreDb, 'subscriptionRequests', cleanReqId);
    try {
      const existingSnap = await withFirestoreTimeout(getDoc(ref), 5000, 'check request mirror').catch(() => null);
      if (existingSnap && existingSnap.exists()) {
        mirroredAdminRequestIds.add(r.requestId);
        r._firestoreSynced = true;
        continue;
      }
      const rawStatus = String(r.status || 'pending').trim().toLowerCase();
      const status: 'pending' | 'approved' | 'rejected' =
        rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';
      const rawPlan = String(r.planType || 'course').trim().toLowerCase();
      const planType: SubscriptionRequest['planType'] =
        rawPlan === 'annual' ||
        rawPlan === 'monthly' ||
        rawPlan === 'per_lesson' ||
        rawPlan === 'practice_lesson' ||
        rawPlan === 'practice_course' ||
        rawPlan === 'course'
          ? rawPlan
          : 'course';
      await withFirestoreTimeout(
        setDoc(ref, {
          requestId: cleanReqId,
          userId: rawUserId,
          ...(studentUid ? { studentUid } : {}),
          username: String(r.username || 'Learner').slice(0, 60),
          userEmail: String(r.userEmail || '').trim().toLowerCase().slice(0, 160),
          userPhone: String(r.userPhone || '').slice(0, 32),
          planType,
          lessonId: String(r.lessonId || '').slice(0, 128),
          courseName: normalizeCourseName(r.courseName || 'HSK 2').slice(0, 80),
          lessonTitle: String(r.lessonTitle || planType).slice(0, 160),
          amountLabel: String(r.amountLabel || '').slice(0, 40),
          contactChannel: r.contactChannel === 'email' ? 'email' : r.contactChannel === 'viber' ? 'viber' : 'telegram',
          contactHandle: String(r.contactHandle || '').slice(0, 80),
          note: String(r.note || '').slice(0, 400),
          status,
          adminNote: String(r.adminNote || '').slice(0, 300),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }),
        8000,
        'admin mirror request'
      );
      mirroredAdminRequestIds.add(r.requestId);
      r._firestoreSynced = true;
      mirrored++;
    } catch {
      // Non-fatal: skip individual mirror failures
    }
  }
  return mirrored;
}

function subscribeAdminLiveRequests(
  onNewRequests?: (info: { pendingCount: number; newlyAdded: SubscriptionRequest[] }) => void
): () => void {
  if (typeof onNewRequests === 'function') {
    adminLiveRequestListeners.add(onNewRequests);
  }

  const ensureSnapshotListener = () => {
    if (activeAdminRequestsUnsub || !getComputedAdmin() || !isFirestoreAdminReady()) return;
    if (firestoreOfflineDetected) return;
    try {
      activeAdminRequestsUnsub = onSnapshot(
        collection(firestoreDb, 'subscriptionRequests'),
        (reqSnap) => {
          if (!getComputedAdmin()) return;
          const overlay = readOverlayStore();
          const dataset = getMergedDataset();
          const cancelledMap = overlay.cancelledRequestIds || {};
          let overlayChanged = false;
          let needsBackendPush = false;
          const newlyAdded: SubscriptionRequest[] = [];

          reqSnap.forEach((docSnap) => {
            const raw = docSnap.data() as Record<string, unknown>;
            const requestId = String(raw.requestId || docSnap.id || '').trim();
            if (!requestId) return;
            mirroredAdminRequestIds.add(requestId);
            const createdAt = firestoreTimestampToIso(raw.createdAt);
            const updatedAt = firestoreTimestampToIso(raw.updatedAt) || createdAt || new Date().toISOString();
            const cancelEntry = cancelledMap[requestId];
            if (cancelEntry && parseIsoTimestamp(cancelEntry.updatedAt) >= parseIsoTimestamp(updatedAt)) {
              return;
            }
            const fsUserId = String(raw.userId || '').trim();
            const fsStudentUid = String(raw.studentUid || '').trim();
            const fsEmail = String(raw.userEmail || '').trim().toLowerCase();
            let resolvedUid = fsStudentUid || fsUserId;
            for (const [k, rec] of Object.entries(dataset.users)) {
              if (
                (rec?.profile?.firestoreUid && rec.profile.firestoreUid === fsUserId) ||
                (fsEmail && String(rec?.profile?.email || '').trim().toLowerCase() === fsEmail)
              ) {
                resolvedUid = k;
                break;
              }
            }
            const statusRaw = String(raw.status || 'pending').trim().toLowerCase();
            const fsStatus: SubscriptionRequest['status'] =
              statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
            const rawPlan = String(raw.planType || 'course').trim().toLowerCase();
            const planType: SubscriptionRequest['planType'] =
              rawPlan === 'annual' ||
              rawPlan === 'monthly' ||
              rawPlan === 'per_lesson' ||
              rawPlan === 'practice_lesson' ||
              rawPlan === 'practice_course' ||
              rawPlan === 'course'
                ? rawPlan
                : 'course';
            const existingLocal = overlay.requests[requestId] || dataset.requests[requestId];
            const existingIsProcessed = existingLocal && existingLocal.status !== 'pending';
            const existingLocalNewer =
              existingLocal &&
              (existingIsProcessed || parseIsoTimestamp(existingLocal.updatedAt) > parseIsoTimestamp(updatedAt));

            const nextReq: SubscriptionRequest = {
              requestId,
              userId: resolvedUid,
              studentUid: resolvedUid,
              firestoreUid: fsUserId,
              username: String(raw.username || ''),
              userEmail: fsEmail,
              userPhone: String(raw.userPhone || ''),
              planType,
              lessonId: String(raw.lessonId || ''),
              courseName: raw.courseName ? normalizeCourseName(raw.courseName) : 'HSK 2',
              lessonTitle: String(raw.lessonTitle || planType),
              amountLabel: String(raw.amountLabel || ''),
              contactChannel:
                raw.contactChannel === 'email' ? 'email' : raw.contactChannel === 'viber' ? 'viber' : 'telegram',
              contactHandle: String(raw.contactHandle || ''),
              note: String(raw.note || ''),
              status: fsStatus,
              adminNote: String(raw.adminNote || ''),
              deliveredVia: existingLocal?.deliveredVia || 'firestore',
              _firestoreSynced: true,
              _pendingServerSync: !baseWorkbookStore.requests[requestId],
              createdAt,
              updatedAt
            };

            if (!existingLocalNewer) {
              if (
                !existingLocal ||
                existingLocal.status !== nextReq.status ||
                existingLocal.updatedAt !== nextReq.updatedAt ||
                existingLocal.note !== nextReq.note
              ) {
                overlay.requests[requestId] = nextReq;
                overlayChanged = true;
              }
            }
            if (fsStatus === 'pending') {
              if (!baseWorkbookStore.requests[requestId]) {
                needsBackendPush = true;
              }
              if (adminLiveRequestsPrimed && !knownAdminPendingReqIds.has(requestId)) {
                newlyAdded.push(nextReq);
              }
              knownAdminPendingReqIds.add(requestId);
            }
          });

          if (!adminLiveRequestsPrimed) {
            for (const existingR of state.allRequests || []) {
              if (existingR && existingR.status === 'pending' && existingR.requestId) {
                knownAdminPendingReqIds.add(existingR.requestId);
              }
            }
            adminLiveRequestsPrimed = true;
          }

          if (overlayChanged) {
            writeOverlayStore(overlay);
            const nextMerged = getMergedDataset();
            reconcileDatasetWithLessons(nextMerged);
            syncMemoryFromDataset(nextMerged);
            emitState();
          }

          if (newlyAdded.length > 0) {
            const pendingCount = (state.allRequests || []).filter((r) => r.status === 'pending').length;
            adminLiveRequestListeners.forEach((cb) => {
              try {
                cb({ pendingCount, newlyAdded });
              } catch {
                // ignore listener error
              }
            });
          }

          if (needsBackendPush && getBackendBridge().hasBackend && getApiToken()) {
            void syncLocalDataToDatabase({ silent: true }).catch(() => {});
          }
        },
        () => {
          // Non-fatal: background Cloudflare polling remains active
        }
      );
    } catch {
      activeAdminRequestsUnsub = null;
    }
  };

  ensureSnapshotListener();
  return () => {
    if (typeof onNewRequests === 'function') {
      adminLiveRequestListeners.delete(onNewRequests);
    }
    if (adminLiveRequestListeners.size === 0 && activeAdminRequestsUnsub) {
      try {
        activeAdminRequestsUnsub();
      } catch {
        // ignore
      }
      activeAdminRequestsUnsub = null;
    }
  };
}

async function findAllFirestoreUidsForUser(
  profile?: Partial<UserProfile> | null,
  reqDoc?: Partial<SubscriptionRequest> | null
): Promise<string[]> {
  const uids = new Set<string>();
  const candidates = [
    profile?.firestoreUid,
    reqDoc?.firestoreUid,
    reqDoc?.deliveredVia === 'firestore' ? reqDoc.userId : '',
    profile?.uid,
    profile?.studentUid
  ];
  for (const c of candidates) {
    const clean = sanitizeDocId(String(c || '').trim());
    if (clean) uids.add(clean);
  }
  const email = String(profile?.email || reqDoc?.userEmail || '').trim().toLowerCase();
  if (email && isFirestoreAdminReady()) {
    try {
      const snap = await getDocs(query(collection(firestoreDb, 'users'), where('email', '==', email)));
      snap.forEach((d) => {
        const clean = sanitizeDocId(d.id);
        if (clean) uids.add(clean);
      });
    } catch {
      // ignore query failure
    }
  }
  return Array.from(uids);
}

async function mirrorAdminApprovalToFirestore(
  reqDoc: SubscriptionRequest | null,
  updatedProfile: UserProfile | null,
  status: 'approved' | 'rejected',
  adminNote = ''
): Promise<boolean> {
  if (!isFirestoreAdminReady()) return false;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable())) return false;
  let mirroredAny = false;
  if (reqDoc?.requestId) {
    const cleanReqId = sanitizeDocId(reqDoc.requestId);
    const reqPath = `subscriptionRequests/${cleanReqId}`;
    try {
      const reqRef = doc(firestoreDb, 'subscriptionRequests', cleanReqId);
      const existingReq = await getDoc(reqRef).catch(() => null);
      if (existingReq && existingReq.exists()) {
        await setDoc(
          reqRef,
          {
            status,
            adminNote: String(adminNote || '').slice(0, 300),
            updatedAt: serverTimestamp()
          },
          { merge: true }
        );
        mirroredAny = true;
      }
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, reqPath);
      } catch {
        // non-fatal
      }
    }
  }

  if (updatedProfile) {
    const candidateUids = await findAllFirestoreUidsForUser(updatedProfile, reqDoc);
    const primaryUid = candidateUids[0] || sanitizeDocId(updatedProfile.uid || '');
    const targetEmail = String(updatedProfile.email || '').trim().toLowerCase().slice(0, 160);
    const resolvedRole = normalizeUserRole(updatedProfile.role, targetEmail);
    const resolvedAccountStatus = normalizeAccountStatus(updatedProfile.accountStatus, targetEmail);
    const resolvedExp = normalizeExcelDob(updatedProfile.membershipExpiresAt);
    const resolvedMemStatus = evaluateMembershipLifecycle(updatedProfile.membershipStatus, resolvedExp).status;
    const resolvedPlan = normalizePlan(updatedProfile.membershipPlan);
    const resolvedMemUpdatedAt = String(updatedProfile.membershipUpdatedAt || '').trim().slice(0, 40);
    const cleanDob = normalizeExcelDob(updatedProfile.dob);
    const validDob = /^\d{4}-\d{2}-\d{2}$/.test(cleanDob) ? cleanDob : '';
    const cleanStudentUid = sanitizeDocId(String(updatedProfile.studentUid || updatedProfile.uid || primaryUid));
    const safeUsername = String(updatedProfile.username || targetEmail.split('@')[0] || 'Learner').trim().slice(0, 60) || 'Learner';
    const safePhone = String(updatedProfile.phoneNumber || '').trim().slice(0, 32);
    const safeSubLessons = (updatedProfile.subscribedLessonIds || []).map((x) => sanitizeDocId(String(x))).filter(Boolean).slice(0, 100);
    const safeSubCourses = (updatedProfile.subscribedCourses || []).map((c) => normalizeCourseName(c).slice(0, 80)).filter(Boolean).slice(0, 50);
    const safePracLessons = (updatedProfile.practiceLessonIds || []).map((x) => sanitizeDocId(String(x))).filter(Boolean).slice(0, 100);
    const safePracCourses = (updatedProfile.practiceCourses || []).map((c) => normalizeCourseName(c).slice(0, 80)).filter(Boolean).slice(0, 50);
    const safeProviders =
      Array.isArray(updatedProfile.linkedProviders) && updatedProfile.linkedProviders.length > 0
        ? updatedProfile.linkedProviders.map((p) => String(p || '').slice(0, 40)).filter(Boolean).slice(0, 5)
        : ['password'];

    // Update all existing Firestore docs for this email/uid (eliminating stale 'free' shadow docs); create primary only if none exist yet
    const inspected = await Promise.all(
      candidateUids.map(async (cleanUid) => ({
        cleanUid,
        uRef: doc(firestoreDb, 'users', cleanUid),
        existingUser: await getDoc(doc(firestoreDb, 'users', cleanUid)).catch(() => null)
      }))
    );
    const existingTargets = inspected.filter((item) => item.existingUser && item.existingUser.exists());
    const targets = existingTargets.length > 0 ? existingTargets : inspected.slice(0, 1);

    for (const { cleanUid, uRef, existingUser } of targets) {
      const userPath = `users/${cleanUid}`;
      try {
        if (existingUser && existingUser.exists()) {
          const exData = (existingUser.data() || {}) as Record<string, unknown>;
          const earliestReg = pickEarliestRegistrationIso(
            exData.registeredAt,
            updatedProfile.registeredAt,
            updatedProfile.createdAt,
            exData.createdAt
          ).slice(0, 40);
          const existingPendingItems = parsePendingUnlockRequestsJson(exData.pendingUnlockRequestsJson);
          const resolvedPendingJson =
            updatedProfile.pendingUnlockRequestsJson !== undefined
              ? serializePendingUnlockRequestsJson(
                  parsePendingUnlockRequestsJson(updatedProfile.pendingUnlockRequestsJson).filter(
                    (it) => !reqDoc?.requestId || it.requestId !== reqDoc.requestId
                  )
                )
              : serializePendingUnlockRequestsJson(
                  existingPendingItems.filter((it) => !reqDoc?.requestId || it.requestId !== reqDoc.requestId)
                );
          const updatePayload: Record<string, unknown> = {
            username: safeUsername,
            email: targetEmail,
            phoneNumber: safePhone,
            dob: validDob,
            role: resolvedRole,
            accountStatus: resolvedAccountStatus,
            membershipStatus: resolvedMemStatus,
            membershipPlan: resolvedPlan,
            membershipExpiresAt: resolvedExp,
            ...(resolvedMemUpdatedAt ? { membershipUpdatedAt: resolvedMemUpdatedAt } : {}),
            subscribedLessonIds: safeSubLessons,
            subscribedCourses: safeSubCourses,
            practiceLessonIds: safePracLessons,
            practiceCourses: safePracCourses,
            pendingUnlockRequestsJson: resolvedPendingJson,
            mustChangePassword: Boolean(updatedProfile.mustChangePassword),
            isNewUser: Boolean(updatedProfile.isNewUser),
            ...(earliestReg ? { registeredAt: earliestReg } : {}),
            updatedAt: serverTimestamp()
          };
          if (cleanStudentUid && (!exData.studentUid || exData.studentUid === cleanStudentUid)) {
            updatePayload.studentUid = cleanStudentUid;
          }
          if (!exData.linkedProviders) {
            updatePayload.linkedProviders = safeProviders;
          }
          await setDoc(uRef, updatePayload, { merge: true });
        } else {
          const earliestReg = pickEarliestRegistrationIso(
            updatedProfile.registeredAt,
            updatedProfile.createdAt
          ).slice(0, 40);
          await setDoc(uRef, {
            uid: cleanUid,
            studentUid: cleanStudentUid,
            username: safeUsername,
            email: targetEmail,
            phoneNumber: safePhone,
            dob: validDob,
            role: resolvedRole,
            accountStatus: resolvedAccountStatus,
            membershipStatus: resolvedMemStatus,
            membershipPlan: resolvedPlan,
            membershipExpiresAt: resolvedExp,
            ...(resolvedMemUpdatedAt ? { membershipUpdatedAt: resolvedMemUpdatedAt } : {}),
            subscribedLessonIds: safeSubLessons,
            subscribedCourses: safeSubCourses,
            practiceLessonIds: safePracLessons,
            practiceCourses: safePracCourses,
            pendingUnlockRequestsJson:
              updatedProfile.pendingUnlockRequestsJson !== undefined
                ? serializePendingUnlockRequestsJson(
                    parsePendingUnlockRequestsJson(updatedProfile.pendingUnlockRequestsJson).filter(
                      (it) => !reqDoc?.requestId || it.requestId !== reqDoc.requestId
                    )
                  )
                : '[]',
            linkedProviders: safeProviders,
            mustChangePassword: Boolean(updatedProfile.mustChangePassword),
            isNewUser: Boolean(updatedProfile.isNewUser),
            ...(earliestReg ? { registeredAt: earliestReg } : {}),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
        if (targetEmail !== ADMIN_EMAIL) {
          const adminAllowRef = doc(firestoreDb, 'admins', cleanUid);
          if (resolvedRole === 'admin' && resolvedAccountStatus === 'active') {
            await setDoc(
              adminAllowRef,
              {
                uid: cleanUid,
                email: targetEmail,
                grantedAt: serverTimestamp()
              },
              { merge: true }
            ).catch(() => {});
          } else {
            await deleteDoc(adminAllowRef).catch(() => {});
          }
        }
        mirroredAny = true;
      } catch (err) {
        try {
          handleFirestoreError(err, OperationType.UPDATE, userPath);
        } catch {
          // non-fatal
        }
      }
    }
  }
  return mirroredAny;
}

function applyRequestEntitlementToProfile(
  profile: UserProfile,
  reqDoc: SubscriptionRequest
): UserProfile {
  const next: UserProfile = {
    ...profile,
    subscribedLessonIds: [...(profile.subscribedLessonIds || [])],
    subscribedCourses: [...(profile.subscribedCourses || [])],
    practiceLessonIds: [...(profile.practiceLessonIds || [])],
    practiceCourses: [...(profile.practiceCourses || [])],
    coursePasses: [...(profile.coursePasses || profile.subscribedCourses || [])]
  };
  next.membershipStatus = 'active';
  const plan = reqDoc.planType;
  const now = new Date();
  if (plan === 'monthly' || plan === 'annual') {
    next.membershipPlan = plan;
    const exp = new Date(now.getTime() + (plan === 'annual' ? 365 : 30) * 86400000);
    next.membershipExpiresAt = exp.toISOString().slice(0, 10);
  } else if (plan === 'per_lesson' && reqDoc.lessonId) {
    if (
      next.membershipPlan === 'none' ||
      next.membershipPlan === 'practice_lesson'
    ) {
      next.membershipPlan = 'per_lesson';
    }
    const lid = sanitizeDocId(reqDoc.lessonId);
    if (lid && !next.subscribedLessonIds!.some((x) => normalizeLessonIdKey(x) === normalizeLessonIdKey(lid))) {
      next.subscribedLessonIds!.push(lid);
    }
  } else if (plan === 'practice_lesson' && reqDoc.lessonId) {
    if (next.membershipPlan === 'none') {
      next.membershipPlan = 'practice_lesson';
    }
    const lid = sanitizeDocId(reqDoc.lessonId);
    if (lid && !(next.practiceLessonIds || []).some((x) => normalizeLessonIdKey(x) === normalizeLessonIdKey(lid))) {
      next.practiceLessonIds!.push(lid);
    }
  } else if (plan === 'practice_course') {
    if (next.membershipPlan === 'none' || next.membershipPlan === 'practice_lesson') {
      next.membershipPlan = 'practice_course';
    }
    const cName = normalizeCourseName(reqDoc.courseName || 'HSK 2');
    if (cName && !(next.practiceCourses || []).some((c) => courseSlug(c) === courseSlug(cName))) {
      next.practiceCourses!.push(cName);
    }
  } else if (plan === 'course') {
    if (
      next.membershipPlan !== 'monthly' &&
      next.membershipPlan !== 'annual'
    ) {
      next.membershipPlan = 'course';
    }
    const cName = normalizeCourseName(reqDoc.courseName || 'HSK 2');
    if (cName && !(next.subscribedCourses || []).some((c) => courseSlug(c) === courseSlug(cName))) {
      next.subscribedCourses!.push(cName);
    }
    if (cName && !(next.coursePasses || []).some((c) => courseSlug(c) === courseSlug(cName))) {
      next.coursePasses!.push(cName);
    }
  }
  const nowIso = now.toISOString();
  next.membershipUpdatedAt = nowIso;
  next.updatedAt = nowIso;
  return next;
}

let lastStudentAccessRefreshAt = 0;
let pendingStudentAccessRefresh: Promise<{
  upgraded: boolean;
  profile: UserProfile | null;
  requests: SubscriptionRequest[];
}> | null = null;

async function refreshStudentAccessAndRequests(
  options: { force?: boolean } = {}
): Promise<{
  upgraded: boolean;
  profile: UserProfile | null;
  requests: SubscriptionRequest[];
}> {
  if (!ensureActiveSessionFromBridge() || !state.user || !state.profile) {
    return { upgraded: false, profile: null, requests: [] };
  }
  const now = Date.now();
  if (!options.force && now - lastStudentAccessRefreshAt < 45000) {
    return {
      upgraded: false,
      profile: state.profile,
      requests: state.myRequests
    };
  }
  if (pendingStudentAccessRefresh) {
    return pendingStudentAccessRefresh;
  }

  pendingStudentAccessRefresh = (async () => {
    lastStudentAccessRefreshAt = Date.now();
    const startEpoch = authSessionEpoch;
    const startUid = String(state.user?.uid || '').trim();
    const isStaleOrLoggedOut = (): boolean =>
      explicitLoggedOutFlag || authSessionEpoch !== startEpoch || !state.user || state.user.uid !== startUid;
    const beforeEntitled = isProfileEntitled(state.profile);
    const beforeCourses = JSON.stringify(state.profile?.subscribedCourses || []);
    const beforeLessons = JSON.stringify(state.profile?.subscribedLessonIds || []);
    const beforePracCourses = JSON.stringify(state.profile?.practiceCourses || []);
    const beforePracLessons = JSON.stringify(state.profile?.practiceLessonIds || []);

    try {
      // 1. Always fetch cache-busted static data/users.json (& users.xlsx when forced) from GitHub / custom host
      await loadBaseWorkbookFromExcel(true, Boolean(options.force)).catch(() => {});
      if (isStaleOrLoggedOut()) {
        return { upgraded: false, profile: null, requests: [] };
      }

      // 2. Opportunistically check Cloudflare Worker if reachable & token exists (or IndexedDB / transient creds can obtain token)
      const { hasBackend } = getBackendBridge();
      if (hasBackend) {
        if (!getApiToken()) {
          const idbTok = await idbGetAuthValue('apiToken').catch(() => null);
          if (!isStaleOrLoggedOut() && typeof idbTok === 'string' && idbTok.trim()) {
            setApiToken(idbTok.trim());
          }
        }
        const hasTok = Boolean(getApiToken()) || (transientSessionCreds ? await ensureServerToken().catch(() => false) : false);
        if (isStaleOrLoggedOut()) {
          return { upgraded: false, profile: null, requests: [] };
        }
        if (hasTok) {
          const meRes = await backendApiFetch(
            '/api/auth/me?t=' + Date.now(),
            { method: 'GET' },
            { retries: 0, timeoutMs: 6500 }
          ).catch(() => null);
          if (isStaleOrLoggedOut()) {
            return { upgraded: false, profile: null, requests: [] };
          }
          if (meRes?.ok && meRes.data?.success && meRes.data?.user) {
            if (typeof meRes.data.token === 'string' && meRes.data.token.trim()) {
              setApiToken(meRes.data.token.trim());
            }
            applySessionPayload(meRes.data);
            syncBaseWorkbookFromServerPayload(meRes.data);
          } else if (meRes && !meRes.isHtml && meRes.status === 403 && meRes.data?.code === 'account-inactive') {
            await forceSignOutDisabledAccount(String(meRes.data?.error || ACCOUNT_DISABLED_MESSAGE));
            return { upgraded: false, profile: null, requests: [] };
          } else if (
            meRes &&
            !meRes.isHtml &&
            (meRes.status === 401 || meRes.status === 403) &&
            meRes.data &&
            (meRes.data.error || meRes.data.code) &&
            !getComputedAdmin()
          ) {
            await clearExpiredStudentSession(
              String(meRes.data?.error || 'Your sign-in session expired. Please sign in once to stay signed in for 30 days.')
            );
            return { upgraded: false, profile: null, requests: [] };
          }
        }
      }

      // 3. Check Firestore for this user's doc & subscriptionRequests (works without VPN!)
      await waitForFirebaseAuthReady(1200);
      if (isStaleOrLoggedOut()) {
        return { upgraded: false, profile: null, requests: [] };
      }
      const fbUser = firebaseAuth.currentUser;
      if (fbUser && (await probeFirestoreReachable(Boolean(options.force)))) {
        try {
          const uSnap = await getDoc(doc(firestoreDb, 'users', fbUser.uid)).catch(() => null);
          if (uSnap && uSnap.exists()) {
            const raw = uSnap.data() as Record<string, unknown>;
            const fsEmail = String(raw.email || state.profile?.email || '').toLowerCase();
            const fsAccStatus = normalizeAccountStatus(raw.accountStatus, fsEmail);
            if (fsAccStatus === 'inactive') {
              await forceSignOutDisabledAccount();
              return { upgraded: false, profile: null, requests: [] };
            }
            const fsExp = normalizeExcelDob(raw.membershipExpiresAt);
            const fsLifecycle = evaluateMembershipLifecycle(raw.membershipStatus, fsExp);
            const fsRegisteredAt = pickEarliestRegistrationIso(
              raw.registeredAt,
              firestoreTimestampToIso(raw.createdAt),
              state.profile?.registeredAt,
              state.profile?.createdAt
            );
            const fsMemUpdatedAt =
              firestoreTimestampToIso(raw.membershipUpdatedAt) ||
              (typeof raw.membershipUpdatedAt === 'string' ? raw.membershipUpdatedAt.trim().slice(0, 40) : '');
            const fsProfile: UserProfile = {
              uid: state.profile?.uid || fbUser.uid,
              firestoreUid: fbUser.uid,
              studentUid: String(raw.studentUid || state.profile?.uid || ''),
              username: String(raw.username || state.profile?.username || 'Learner').slice(0, 60),
              email: fsEmail,
              phoneNumber: String(raw.phoneNumber || state.profile?.phoneNumber || '').slice(0, 32),
              dob: normalizeExcelDob(raw.dob) || state.profile?.dob || '',
              role: normalizeUserRole(raw.role, fsEmail),
              accountStatus: fsAccStatus,
              membershipStatus: fsLifecycle.status,
              daysUntilExpiry: fsLifecycle.daysRemaining,
              membershipPlan: normalizePlan(raw.membershipPlan),
              membershipExpiresAt: fsExp,
              ...(fsMemUpdatedAt ? { membershipUpdatedAt: fsMemUpdatedAt } : {}),
              subscribedLessonIds: Array.isArray(raw.subscribedLessonIds)
                ? raw.subscribedLessonIds.map((x) => sanitizeDocId(String(x)))
                : [],
              subscribedCourses: Array.isArray(raw.subscribedCourses)
                ? raw.subscribedCourses.map((c) => normalizeCourseName(c))
                : [],
              practiceLessonIds: Array.isArray(raw.practiceLessonIds)
                ? raw.practiceLessonIds.map((x) => sanitizeDocId(String(x)))
                : [],
              practiceCourses: Array.isArray(raw.practiceCourses)
                ? raw.practiceCourses.map((c) => normalizeCourseName(c))
                : [],
              linkedProviders: Array.isArray(raw.linkedProviders)
                ? raw.linkedProviders.map(String)
                : ['password'],
              mustChangePassword: Boolean(raw.mustChangePassword),
              isNewUser: Boolean(raw.isNewUser),
              lastLessonId: String(raw.lastLessonId || '').trim().slice(0, 128),
              lastLessonTab: normalizeLearningTab(raw.lastLessonTab),
              lastLessonVideoIndex: normalizeLearningVideoIndex(raw.lastLessonVideoIndex),
              videoProgressJson: serializeVideoProgressMap(parseVideoProgressMap(raw.videoProgressJson)),
              lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(raw.lessonProgressJson)),
              srsJson: serializeSrsStateJson(raw.srsJson),
              pendingUnlockRequestsJson:
                raw.pendingUnlockRequestsJson !== undefined
                  ? serializePendingUnlockRequestsJson(parsePendingUnlockRequestsJson(raw.pendingUnlockRequestsJson))
                  : undefined,
              lastLessonUpdatedAt: String(raw.lastLessonUpdatedAt || '').trim().slice(0, 40),
              ...(fsRegisteredAt ? { registeredAt: fsRegisteredAt, createdAt: fsRegisteredAt } : {}),
              updatedAt: firestoreTimestampToIso(raw.updatedAt) || new Date().toISOString()
            };
            if (state.profile) {
              const shouldMergeEntitlements =
                isProfileEntitled(fsProfile) || fsProfile.membershipStatus === 'inactive' || Boolean(fsMemUpdatedAt);
              const regChanged = Boolean(
                fsRegisteredAt &&
                  (parseRegistrationMs(state.profile.createdAt) === 0 ||
                    parseRegistrationMs(fsRegisteredAt) < parseRegistrationMs(state.profile.createdAt))
              );
              const fsUpdatedMs = parseIsoTimestamp(fsProfile.updatedAt);
              const curUpdatedMs = parseIsoTimestamp(state.profile.updatedAt);
              const fsHasPendingField = raw.pendingUnlockRequestsJson !== undefined;
              const pendingUnlocksChanged = Boolean(
                fsHasPendingField &&
                  fsUpdatedMs >= curUpdatedMs &&
                  fsProfile.pendingUnlockRequestsJson !== state.profile.pendingUnlockRequestsJson
              );
              const nextProfile = shouldMergeEntitlements
                ? mergeProfilesEntitlementSafe(fsProfile, state.profile, false, false)
                : {
                    ...state.profile,
                    ...mergeLearningStateFields(fsProfile, state.profile),
                    ...(fsRegisteredAt
                      ? {
                          createdAt: pickEarliestRegistrationIso(fsRegisteredAt, state.profile.registeredAt, state.profile.createdAt),
                          registeredAt: pickEarliestRegistrationIso(fsRegisteredAt, state.profile.registeredAt, state.profile.createdAt)
                        }
                      : {})
                  };
              if (pendingUnlocksChanged && fsProfile.pendingUnlockRequestsJson !== undefined) {
                nextProfile.pendingUnlockRequestsJson = fsProfile.pendingUnlockRequestsJson;
              }
              const learningChanged =
                nextProfile.lastLessonId !== state.profile.lastLessonId ||
                nextProfile.lastLessonTab !== state.profile.lastLessonTab ||
                nextProfile.lastLessonVideoIndex !== state.profile.lastLessonVideoIndex ||
                nextProfile.videoProgressJson !== state.profile.videoProgressJson ||
                nextProfile.lessonProgressJson !== state.profile.lessonProgressJson ||
                nextProfile.srsJson !== state.profile.srsJson ||
                nextProfile.lastLessonUpdatedAt !== state.profile.lastLessonUpdatedAt;
              const membershipChanged =
                nextProfile.membershipStatus !== state.profile.membershipStatus ||
                nextProfile.membershipPlan !== state.profile.membershipPlan ||
                nextProfile.membershipExpiresAt !== state.profile.membershipExpiresAt ||
                Boolean(fsMemUpdatedAt && nextProfile.membershipUpdatedAt !== state.profile.membershipUpdatedAt);
              if (membershipChanged || learningChanged || regChanged || pendingUnlocksChanged) {
                state.profile = nextProfile;
                writeLocalLearningStateCache(nextProfile.uid, extractLearningStateFromSource(nextProfile));
                const ov = readOverlayStore();
                const prevOv = ov.users[nextProfile.uid];
                ov.users[nextProfile.uid] = {
                  profile: nextProfile,
                  passwordHash: prevOv?.passwordHash || '',
                  _syncedToBackend: Boolean(prevOv?._syncedToBackend),
                  _adminEditedLocal: Boolean(prevOv?._adminEditedLocal),
                  _pendingGithubSync: Boolean(prevOv?._pendingGithubSync),
                  _pendingProfileSync: Boolean(prevOv?._pendingProfileSync),
                  _pendingLearningStateSync: Boolean(prevOv?._pendingLearningStateSync)
                };
                writeOverlayStore(ov);
              }
            }
          }

          const reqQ = query(collection(firestoreDb, 'subscriptionRequests'), where('userId', '==', fbUser.uid));
          const reqSnap = await getDocs(reqQ).catch(() => null);
          if (reqSnap && !reqSnap.empty) {
            const ov = readOverlayStore();
            const cancelledMap = ov.cancelledRequestIds || {};
            let ovChanged = false;
            reqSnap.forEach((d) => {
              const raw = d.data() as Record<string, unknown>;
              const reqId = String(raw.requestId || d.id || '').trim();
              if (!reqId || cancelledMap[reqId]) return;
              const fsStatus =
                raw.status === 'approved' || raw.status === 'rejected' ? raw.status : 'pending';
              const createdAt = firestoreTimestampToIso(raw.createdAt);
              const updatedAt = firestoreTimestampToIso(raw.updatedAt) || createdAt;
              const cur = ov.requests[reqId];
              const baseR = baseWorkbookStore.requests[reqId];
              const fsMs = parseIsoTimestamp(updatedAt);
              const existingFinal =
                (baseR && (baseR.status === 'approved' || baseR.status === 'rejected') ? baseR : null) ||
                (cur && (cur.status === 'approved' || cur.status === 'rejected') ? cur : null);
              if (fsStatus === 'pending' && existingFinal && parseIsoTimestamp(existingFinal.updatedAt) >= fsMs) {
                return;
              }
              const nextReqObj: SubscriptionRequest = {
                requestId: reqId,
                userId: state.profile?.uid || fbUser.uid,
                studentUid: String(raw.studentUid || state.profile?.uid || ''),
                firestoreUid: fbUser.uid,
                username: String(raw.username || state.profile?.username || ''),
                userEmail: String(raw.userEmail || state.profile?.email || '').toLowerCase(),
                userPhone: String(raw.userPhone || state.profile?.phoneNumber || ''),
                planType: normalizePlan(raw.planType) === 'none' ? 'course' : (String(raw.planType || 'course') as SubscriptionRequest['planType']),
                lessonId: String(raw.lessonId || ''),
                courseName: raw.courseName ? normalizeCourseName(raw.courseName) : 'HSK 2',
                lessonTitle: String(raw.lessonTitle || ''),
                amountLabel: String(raw.amountLabel || ''),
                contactChannel: raw.contactChannel === 'email' ? 'email' : raw.contactChannel === 'viber' ? 'viber' : 'telegram',
                contactHandle: String(raw.contactHandle || ''),
                note: String(raw.note || ''),
                status: fsStatus,
                adminNote: String(raw.adminNote || ''),
                deliveredVia: 'firestore',
                requestCode: cur?.requestCode,
                _firestoreSynced: true,
                _pendingServerSync: fsStatus === 'pending' && !baseWorkbookStore.requests[reqId],
                createdAt,
                updatedAt
              };
              ov.requests[reqId] = nextReqObj;
              if ((fsStatus === 'approved' || fsStatus === 'rejected') && baseWorkbookStore.requests[reqId]) {
                baseWorkbookStore.requests[reqId] = { ...nextReqObj };
              }
              ovChanged = true;
            });
            if (ovChanged) {
              writeOverlayStore(ov);
              const myUid = String(state.profile?.uid || state.user?.uid || '');
              const myEmail = String(state.profile?.email || state.user?.email || '').trim().toLowerCase();
              const nextMyMap = new Map<string, SubscriptionRequest>();
              for (const existing of state.myRequests || []) {
                if (existing?.requestId && !cancelledMap[existing.requestId]) {
                  nextMyMap.set(existing.requestId, existing);
                }
              }
              for (const ovReq of Object.values(ov.requests || {})) {
                if (!ovReq?.requestId || cancelledMap[ovReq.requestId]) continue;
                const belongsToMe =
                  ovReq.userId === myUid ||
                  ovReq.studentUid === myUid ||
                  (myEmail && String(ovReq.userEmail || '').toLowerCase() === myEmail);
                if (!belongsToMe) continue;
                const cur = nextMyMap.get(ovReq.requestId);
                if (!cur) {
                  nextMyMap.set(ovReq.requestId, ovReq);
                } else {
                  const curFinal = cur.status === 'approved' || cur.status === 'rejected';
                  const ovFinal = ovReq.status === 'approved' || ovReq.status === 'rejected';
                  if ((ovFinal && !curFinal) || parseIsoTimestamp(ovReq.updatedAt) >= parseIsoTimestamp(cur.updatedAt)) {
                    nextMyMap.set(ovReq.requestId, ovReq);
                  }
                }
              }
              state.myRequests = Array.from(nextMyMap.values()).sort(
                (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
              );
              if (state.profile) {
                state.profile.pendingUnlockRequestsJson = buildPendingUnlockRequestsJsonForUser(state.myRequests);
              }
            }
          }
        } catch {
          // non-fatal Firestore student check
        }
      }

      // 3b. Pull userProgress mirror from Firestore when Firebase session matches
      if (fbUser && !isStaleOrLoggedOut() && state.user?.uid && !firestoreOfflineDetected && (await probeFirestoreReachable(Boolean(options.force)))) {
        const progPath = `userProgress/${fbUser.uid}`;
        try {
          const fsProgSnap = await getDoc(doc(firestoreDb, 'userProgress', fbUser.uid));
          if (!isStaleOrLoggedOut() && fsProgSnap.exists()) {
            const rawFs = fsProgSnap.data() as Record<string, unknown>;
            const updatedIso = firestoreTimestampToIso(rawFs.updatedAt);
            const normalizedFs = normalizeUserProgress(
              {
                uid: state.user.uid,
                currentStreak: Number(rawFs.currentStreak) || 0,
                bestStreak: Number(rawFs.bestStreak) || 0,
                lastCompletedDate: String(rawFs.lastCompletedDate || ''),
                streakDates: Array.isArray(rawFs.streakDates) ? (rawFs.streakDates as string[]) : [],
                completedLessonIds: Array.isArray(rawFs.completedLessonIds) ? (rawFs.completedLessonIds as string[]) : [],
                reminderEnabled: rawFs.reminderEnabled !== false,
                reminderTime: String(rawFs.reminderTime || '18:00'),
                lastNotifiedDate: String(rawFs.lastNotifiedDate || ''),
                skillProgress: sanitizeSkillProgressMap(rawFs.skillProgress),
                missedItems: sanitizeMissedItemsList(rawFs.missedItems),
                updatedAt: updatedIso
              },
              state.user.uid
            );
            const ovProg = readOverlayStore();
            const curLocal = state.userProgress || ovProg.progress?.[state.user.uid] || null;
            const fsTs = parseIsoTimestamp(normalizedFs.updatedAt);
            const localTs = parseIsoTimestamp(curLocal?.updatedAt);
            if (
              !curLocal ||
              (fsTs > localTs &&
                (normalizedFs.completedLessonIds.length > 0 ||
                  Object.keys(normalizedFs.skillProgress || {}).length > 0 ||
                  localTs === 0))
            ) {
              ovProg.progress[state.user.uid] = normalizedFs;
              writeOverlayStore(ovProg);
              state.userProgress = normalizedFs;
            }
          }
        } catch (err) {
          if (isFirestoreOfflineError(err)) {
            void markFirestoreOffline();
          } else {
            try {
              handleFirestoreError(err, OperationType.GET, progPath);
            } catch {
              // Non-fatal mirror read
            }
          }
        }
      }

      if (isStaleOrLoggedOut()) {
        return { upgraded: false, profile: null, requests: [] };
      }

      // 4. Re-merge baseWorkbookStore + overlay so newly pulled GitHub users.json entitlements show immediately
      const nextDataset = getMergedDataset();
      reconcileDatasetWithLessons(nextDataset);
      syncMemoryFromDataset(nextDataset);
      saveSessionCache();
      emitState();
    } finally {
      pendingStudentAccessRefresh = null;
    }

    const afterEntitled = isProfileEntitled(state.profile);
    const upgraded =
      (!beforeEntitled && afterEntitled) ||
      beforeCourses !== JSON.stringify(state.profile?.subscribedCourses || []) ||
      beforeLessons !== JSON.stringify(state.profile?.subscribedLessonIds || []) ||
      beforePracCourses !== JSON.stringify(state.profile?.practiceCourses || []) ||
      beforePracLessons !== JSON.stringify(state.profile?.practiceLessonIds || []);

    return {
      upgraded,
      profile: state.profile,
      requests: state.myRequests
    };
  })();

  return pendingStudentAccessRefresh;
}

function buildUnlockedLevelsLabelsForSummary(profile?: Partial<UserProfile> | null): string[] {
  if (!profile) return ['Free Preview'];
  const labels = new Set<string>();
  const eff = evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt).status;
  const active = eff === 'active' || eff === 'grace_period';
  if (active) {
    const planLabel = String(profile.membershipPlan || '').trim();
    if (planLabel && planLabel !== 'none') {
      labels.add(`Full Access (${planLabel.toUpperCase()})`);
    } else {
      labels.add('Full Membership');
    }
  }
  if (Array.isArray(profile.subscribedCourses)) {
    profile.subscribedCourses.forEach((c) => {
      const clean = normalizeCourseName(c);
      if (clean) labels.add(clean);
    });
  }
  if (Array.isArray(profile.practiceCourses)) {
    profile.practiceCourses.forEach((c) => {
      const clean = normalizeCourseName(c);
      if (clean) labels.add(`${clean} Practice`);
    });
  }
  if (Array.isArray(profile.coursePasses)) {
    profile.coursePasses.forEach((cp) => {
      if (cp && cp.courseName) {
        labels.add(normalizeCourseName(cp.courseName));
      }
    });
  }
  if (Array.isArray(profile.subscribedLessonIds) && profile.subscribedLessonIds.length > 0) {
    labels.add(`${profile.subscribedLessonIds.length} Lesson(s)`);
  }
  if (Array.isArray(profile.practiceLessonIds) && profile.practiceLessonIds.length > 0) {
    labels.add(`${profile.practiceLessonIds.length} Practice Deck(s)`);
  }
  if (labels.size === 0) labels.add('Free Preview');
  return Array.from(labels).slice(0, 30);
}

async function syncUserProgressToFirestore(progress: UserProgress): Promise<void> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser) return;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable())) return;
  const cleanSkills = sanitizeSkillProgressMap(progress.skillProgress);
  const cleanMissed = sanitizeMissedItemsList(progress.missedItems);
  const cleanCompleted = Array.isArray(progress.completedLessonIds) ? progress.completedLessonIds.slice(-200) : [];
  const lastCompleted = /^\d{4}-\d{2}-\d{2}$/.test(String(progress.lastCompletedDate || '')) ? progress.lastCompletedDate : '';
  const curStreak = Math.min(10000, Math.max(0, Math.round(progress.currentStreak || 0)));
  const bestStreak = Math.min(10000, Math.max(0, Math.round(progress.bestStreak || 0)));

  const docPath = `userProgress/${fbUser.uid}`;
  try {
    await setDoc(doc(firestoreDb, 'userProgress', fbUser.uid), {
      uid: fbUser.uid,
      currentStreak: curStreak,
      bestStreak,
      lastCompletedDate: lastCompleted,
      streakDates: Array.isArray(progress.streakDates) ? progress.streakDates.slice(-366) : [],
      completedLessonIds: cleanCompleted,
      reminderEnabled: Boolean(progress.reminderEnabled),
      reminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(progress.reminderTime || '')) ? progress.reminderTime : '18:00',
      lastNotifiedDate: /^\d{4}-\d{2}-\d{2}$/.test(String(progress.lastNotifiedDate || '')) ? progress.lastNotifiedDate : '',
      skillProgress: cleanSkills,
      missedItems: cleanMissed,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      void markFirestoreOffline();
    } else {
      try {
        handleFirestoreError(err, OperationType.WRITE, docPath);
      } catch {
        // Non-fatal mirror
      }
    }
  }

  // Also mirror PII-free summary for assigned teachers (strictly preserving admin-assigned batch fields)
  const writeSummaryDoc = async (targetUid: string) => {
    const cleanTargetUid = sanitizeDocId(targetUid);
    if (!cleanTargetUid) return;
    const sumRef = doc(firestoreDb, 'studentProgressSummaries', cleanTargetUid);
    const existingSumSnap = await getDoc(sumRef);
    const existingSum = existingSumSnap.exists() ? (existingSumSnap.data() as Record<string, unknown>) : null;
    const displayName =
      String(state.profile?.username || fbUser.displayName || existingSum?.displayName || 'Student').trim().slice(0, 80) ||
      'Student';
    const lsForSummary = extractLearningStateFromSource(state.profile);
    const mergedLpJson = serializeLessonProgressMap(
      mergeLessonProgressMaps(existingSum?.lessonProgressJson, lsForSummary.lessonProgressJson)
    );
    await setDoc(sumRef, {
      uid: cleanTargetUid,
      displayName,
      batchIds: existingSum && Array.isArray(existingSum.batchIds) ? (existingSum.batchIds as string[]).slice(0, 30) : [],
      assignedTeacherUids:
        existingSum && Array.isArray(existingSum.assignedTeacherUids)
          ? (existingSum.assignedTeacherUids as string[]).slice(0, 20)
          : [],
      currentStreak: curStreak,
      bestStreak,
      lastCompletedDate: lastCompleted,
      completedLessonIds: cleanCompleted,
      unlockedLevels: buildUnlockedLevelsLabelsForSummary(state.profile),
      attendanceStatus:
        existingSum && typeof existingSum.attendanceStatus === 'string' ? existingSum.attendanceStatus.slice(0, 40) : '',
      lessonProgressJson: mergedLpJson,
      lastActiveAt: String(state.profile?.lastLessonUpdatedAt || progress.updatedAt || new Date().toISOString()).slice(0, 40),
      skillProgress: cleanSkills,
      missedItems: cleanMissed,
      updatedAt: serverTimestamp()
    });
  };

  try {
    await writeSummaryDoc(fbUser.uid);
    const profileUid = String(state.profile?.uid || '').trim();
    if (profileUid && profileUid !== fbUser.uid && (await canWriteFirestoreAsAdmin())) {
      await writeSummaryDoc(profileUid);
    }
  } catch {
    // Non-fatal PII-free summary mirror
  }
}

async function syncCatalogToFirestore(items: LessonCatalogItem[]): Promise<void> {
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !items.length) return;
  if (firestoreOfflineDetected || !(await probeFirestoreReachable())) return;
  const allowed = await canWriteFirestoreAsAdmin();
  if (!allowed) return;
  for (const item of items) {
    const lessonId = sanitizeDocId(item.lessonId);
    if (!lessonId) continue;
    try {
      await setDoc(doc(firestoreDb, 'lessonCatalog', lessonId), {
        lessonId,
        title: String(item.title || lessonId).slice(0, 160),
        course: normalizeCourseName(item.course || 'HSK 2').slice(0, 80),
        audience: ['Adult', 'Kids', 'HSK 1', 'HSK 2'].includes(String(item.audience)) ? item.audience : 'Adult',
        accessType: item.accessType === 'paid' ? 'paid' : 'free',
        price: Math.max(0, Number(item.price) || 0),
        practicePrice: Math.max(0, Number(item.practicePrice) || 0),
        hasExercises: item.hasExercises !== false,
        showInLessonPage: item.showInLessonPage !== false,
        updatedBy: fbUser.uid,
        updatedAt: serverTimestamp()
      });
    } catch {
      // Ignore individual mirror failures
    }
  }
}

function parseWorkbookToDataset(wb: { SheetNames: string[]; Sheets: Record<string, unknown> }, xlsx: XlsxModuleLike): ExcelDataset {
  const dataset = createEmptyDataset();
  const findSheet = (name: string) => {
    const matchName = wb.SheetNames.find((n) => n.toLowerCase() === name.toLowerCase());
    return matchName ? wb.Sheets[matchName] : null;
  };

  // 1. Users Sheet
  const usersSheet = findSheet('Users') || (wb.SheetNames.length ? wb.Sheets[wb.SheetNames[0]] : null);
  if (usersSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(usersSheet, { defval: '' });
    for (const row of rows) {
      const email = String(row.email || row.Email || '').trim().toLowerCase().slice(0, 160);
      if (!email) continue;
      const uid = String(row.uid || row.UID || '').trim() || `usr_${email.replace(/[^a-z0-9]/g, '_')}`;
      const rawPwHash = String(row.passwordHash || '').trim();
      const rawPlainPw = String(row.password || row.Password || '').trim();
      // If Admin filled a plain `password` column in Excel, prioritize it; otherwise use `passwordHash`
      const effectiveCredential = rawPlainPw || rawPwHash;

      const role: UserRole = normalizeUserRole(row.role, email);
      const accountStatus: AccountStatus = normalizeAccountStatus(row.accountStatus || row.AccountStatus, email);
      const membershipExpiresAt = normalizeExcelDob(row.membershipExpiresAt);
      const lifecycle = evaluateMembershipLifecycle(row.membershipStatus, membershipExpiresAt);

      const membershipPlan = normalizePlan(row.membershipPlan);

      const profile: UserProfile = {
        uid,
        username: String(row.username || row.name || email.split('@')[0] || 'Learner').trim().slice(0, 60),
        email,
        phoneNumber: String(row.phoneNumber || row.phone || '').trim().slice(0, 32),
        dob: normalizeExcelDob(row.dob),
        role,
        accountStatus,
        membershipStatus: lifecycle.status,
        daysUntilExpiry: lifecycle.daysRemaining,
        membershipPlan,
        membershipExpiresAt,
        subscribedLessonIds: parseCommaList(row.subscribedLessonIds).map((id) => sanitizeDocId(id)),
        subscribedCourses: parseCommaList(row.subscribedCourses || row.SubscribedCourses).map((c) => normalizeCourseName(c)),
        practiceLessonIds: parseCommaList(row.practiceLessonIds || row.PracticeLessonIds).map((id) => sanitizeDocId(id)),
        practiceCourses: parseCommaList(row.practiceCourses || row.PracticeCourses).map((c) => normalizeCourseName(c)),
        linkedProviders: ['password'],
        mustChangePassword: normalizeBool(row.mustChangePassword, false),
        isNewUser: normalizeBool(row.isNewUser, false),
        lastLessonId: String(row.lastLessonId || '').trim().slice(0, 128),
        lastLessonTab: normalizeLearningTab(row.lastLessonTab),
        lastLessonVideoIndex: normalizeLearningVideoIndex(row.lastLessonVideoIndex),
        videoProgressJson: serializeVideoProgressMap(parseVideoProgressMap(row.videoProgressJson)),
        lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(row.lessonProgressJson)),
        lastLessonUpdatedAt: String(row.lastLessonUpdatedAt || '').trim().slice(0, 40),
        ...(String(row.membershipUpdatedAt || '').trim() ? { membershipUpdatedAt: String(row.membershipUpdatedAt || '').trim() } : {}),
        ...(pickEarliestRegistrationIso(row.registeredAt, row.createdAt)
          ? { registeredAt: pickEarliestRegistrationIso(row.registeredAt, row.createdAt) }
          : {}),
        createdAt: pickEarliestRegistrationIso(row.registeredAt, row.createdAt) || String(row.createdAt || '').trim(),
        updatedAt: String(row.updatedAt || '').trim()
      };

      dataset.users[uid] = { profile, passwordHash: effectiveCredential };
    }
  }

  // 2. Requests Sheet
  const reqSheet = findSheet('Requests');
  if (reqSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(reqSheet, { defval: '' });
    for (const row of rows) {
      const requestId = String(row.requestId || '').trim();
      const userId = String(row.userId || '').trim();
      if (!requestId || !userId) continue;
      const planRaw = String(row.planType || 'course').trim().toLowerCase();
      const planType: SubscriptionRequest['planType'] =
        planRaw === 'annual' ||
        planRaw === 'monthly' ||
        planRaw === 'per_lesson' ||
        planRaw === 'practice_lesson' ||
        planRaw === 'course' ||
        planRaw === 'practice_course'
          ? planRaw
          : 'course';
      const statusRaw = String(row.status || 'pending').trim().toLowerCase();
      const status: SubscriptionRequest['status'] =
        statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';
      dataset.requests[requestId] = {
        requestId,
        userId,
        username: String(row.username || '').trim(),
        userEmail: String(row.userEmail || '').trim().toLowerCase(),
        userPhone: String(row.userPhone || '').trim(),
        planType,
        lessonId: row.lessonId ? sanitizeDocId(String(row.lessonId)) : '',
        courseName: row.courseName ? normalizeCourseName(row.courseName) : '',
        lessonTitle: String(row.lessonTitle || '').trim(),
        amountLabel: String(row.amountLabel || '').trim(),
        contactChannel: (function () {
          const ch = String(row.contactChannel || '').trim().toLowerCase();
          return ch === 'email' ? 'email' : ch === 'viber' ? 'viber' : 'telegram';
        })(),
        contactHandle: String(row.contactHandle || '').trim(),
        note: String(row.note || '').trim(),
        status,
        adminNote: String(row.adminNote || '').trim(),
        createdAt: String(row.createdAt || '').trim(),
        updatedAt: String(row.updatedAt || '').trim()
      };
    }
  }

  // 3. Progress Sheet
  const progSheet = findSheet('Progress');
  if (progSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(progSheet, { defval: '' });
    for (const row of rows) {
      const uid = String(row.uid || '').trim();
      if (!uid) continue;
      dataset.progress[uid] = {
        uid,
        currentStreak: Number(row.currentStreak) || 0,
        bestStreak: Number(row.bestStreak) || 0,
        lastCompletedDate: normalizeExcelDob(row.lastCompletedDate),
        streakDates: parseCommaList(row.streakDates),
        completedLessonIds: parseCommaList(row.completedLessonIds),
        reminderEnabled: normalizeBool(row.reminderEnabled, true),
        reminderTime: sanitizeTimeStr(String(row.reminderTime || '18:00')),
        lastNotifiedDate: normalizeExcelDob(row.lastNotifiedDate),
        updatedAt: String(row.updatedAt || '').trim()
      };
    }
  }

  // 4. Catalog Sheet
  const catSheet = findSheet('Catalog');
  if (catSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(catSheet, { defval: '' });
    for (const row of rows) {
      const lessonId = sanitizeDocId(String(row.lessonId || ''));
      if (!row.lessonId) continue;
      const rawPrac = Number(String(row.practicePrice ?? '').replace(/,/g, '').trim());
      const rawHasEx = row.hasExercises;
      const hasExParsed =
        rawHasEx === '' || rawHasEx === undefined || rawHasEx === null
          ? undefined
          : normalizeBool(rawHasEx, true);
      const rawShow = row.showInLessonPage;
      const showParsed =
        rawShow === '' || rawShow === undefined || rawShow === null
          ? undefined
          : normalizeBool(rawShow, true);
      dataset.lessonCatalog[lessonId] = {
        lessonId,
        title: String(row.title || lessonId).trim(),
        course: row.course ? normalizeCourseName(row.course) : undefined,
        audience: String(row.audience || '').trim().toLowerCase() === 'kids' ? 'Kids' : 'Adult',
        accessType: String(row.accessType || '').trim().toLowerCase() === 'paid' ? 'paid' : 'free',
        price: Math.max(0, Number(row.price) || 0),
        practicePrice: Number.isFinite(rawPrac) && rawPrac > 0 ? Math.round(rawPrac) : 0,
        ...(typeof hasExParsed === 'boolean' ? { hasExercises: hasExParsed } : {}),
        ...(typeof showParsed === 'boolean' ? { showInLessonPage: showParsed } : {}),
        updatedBy: String(row.updatedBy || '').trim(),
        updatedAt: String(row.updatedAt || '').trim()
      };
    }
  }

  // 5. MediaIndex Sheet (register GitHub <-> Cloudflare fallback paths)
  const mediaSheet = findSheet('MediaIndex');
  if (mediaSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(mediaSheet, { defval: '' });
    const lb = typeof window !== 'undefined' ? (window as any).LinguaBackend : null;
    if (lb && typeof lb.registerMediaMapping === 'function') {
      for (const row of rows) {
        const gp = String(row.githubPath || '').trim();
        const cf = String(row.cloudflareUrl || '').trim();
        if (gp && cf) lb.registerMediaMapping(gp, cf);
      }
    }
  }

  // 6. SiteConfig Sheet (Excel fallback for logos & homepage config)
  const siteCfgSheet = findSheet('SiteConfig');
  if (siteCfgSheet) {
    const rows = xlsx.utils.sheet_to_json<Record<string, unknown>>(siteCfgSheet, { defval: '' });
    const parsedCfg: Record<string, unknown> = {};
    for (const row of rows) {
      const k = String(row.key || '').trim();
      if (!k) continue;
      const rawVal = row.value;
      if (typeof rawVal === 'string' && (rawVal.startsWith('[') || rawVal.startsWith('{'))) {
        try {
          parsedCfg[k] = JSON.parse(rawVal);
        } catch (_) {
          parsedCfg[k] = rawVal;
        }
      } else {
        parsedCfg[k] = rawVal;
      }
    }
    if (Object.keys(parsedCfg).length > 0) {
      (dataset as any).siteConfig = parsedCfg;
    }
  }

  return dataset;
}

let excelFallbackSiteConfig: Partial<SiteConfig> | null = null;

async function fetchWithBoundedTimeout(url: string, timeoutMs = 6000): Promise<Response> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => {
        try {
          controller.abort();
        } catch {
          // ignore
        }
      }, timeoutMs)
    : null;
  try {
    const res = await fetch(url, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    });
    if (timer) clearTimeout(timer);
    return res;
  } catch (err) {
    if (timer) clearTimeout(timer);
    throw err;
  }
}

async function loadUsersJsonFallback(
  ghPublic: string,
  ghRaw: string,
  ts: number,
  preferLatestMirror = false
): Promise<boolean> {
  const fetchCandidateJson = async (jsonUrl: string, timeoutMs = 4000): Promise<{ data: Record<string, any>; updatedMs: number } | null> => {
    try {
      const res = await fetchWithBoundedTimeout(jsonUrl, timeoutMs);
      if (!res.ok) return null;
      const ct = String(res.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) return null;
      const data = await res.json().catch(() => null);
      if (!data || !data.users || typeof data.users !== 'object') return null;
      return { data, updatedMs: parseIsoTimestamp(data.updatedAt) };
    } catch {
      return null;
    }
  };

  let bestData: Record<string, any> | null = null;
  let bestUpdatedMs = -1;
  let settled: PromiseSettledResult<{ data: Record<string, any>; updatedMs: number } | null>[] = [];

  const { isStaticHost } = getBackendBridge();
  if (!isStaticHost) {
    // On self-hosted Node/Worker backends, same-origin data/users.json is authoritative and immediately updated on writes/deletes;
    // do not let stale external GitHub CDN mirrors override it.
    const localCandidate = await fetchCandidateJson(`data/users.json?t=${ts}`, 3800);
    if (localCandidate) {
      bestData = localCandidate.data;
      bestUpdatedMs = localCandidate.updatedMs;
      settled = [{ status: 'fulfilled', value: localCandidate }];
    }
  }

  if (!bestData) {
    // Race same-origin and live GitHub raw in parallel so static/non-VPN devices always get newest users + lessonCatalog
    const parallelUrls = preferLatestMirror
      ? [`${ghRaw}/data/users.json?t=${ts}`, `data/users.json?t=${ts}`, `${ghPublic}/data/users.json?t=${ts}`]
      : [`data/users.json?t=${ts}`, `${ghRaw}/data/users.json?t=${ts}`, `${ghPublic}/data/users.json?t=${ts}`];

    settled = await Promise.allSettled(parallelUrls.map((u) => fetchCandidateJson(u, 3800)));
    for (const s of settled) {
      if (s.status !== 'fulfilled' || !s.value) continue;
      if (!bestData || s.value.updatedMs > bestUpdatedMs) {
        bestData = s.value.data;
        bestUpdatedMs = s.value.updatedMs;
      }
    }
  }

  if (!bestData) return false;
  const bestDeletedMap: Record<string, DeletedUserEntry> =
    bestData.deletedUsers && typeof bestData.deletedUsers === 'object'
      ? { ...(bestData.deletedUsers as Record<string, DeletedUserEntry>) }
      : {};
  const isTombstonedInBest = (uid: string, email: string): boolean => {
    if (uid && bestDeletedMap[uid]) return true;
    if (email && bestDeletedMap[email]) return true;
    for (const entry of Object.values(bestDeletedMap)) {
      if (!entry) continue;
      if (uid && entry.uid === uid) return true;
      if (email && entry.email && String(entry.email).trim().toLowerCase() === email) return true;
    }
    return false;
  };

  const usersMap: ExcelDataset['users'] = {};
  for (const [k, rawU] of Object.entries(bestData.users as Record<string, any>)) {
    const email = String(rawU?.email || '').trim().toLowerCase().slice(0, 160);
    if (!email) continue;
    const uid = String(rawU?.uid || k || '').trim() || `usr_${email.replace(/[^a-z0-9]/g, '_')}`;
    if (isTombstonedInBest(uid, email)) continue;
    const role: UserRole = normalizeUserRole(rawU?.role, email);
    const accountStatus: AccountStatus = normalizeAccountStatus(rawU?.accountStatus, email);
    const membershipExpiresAt = normalizeExcelDob(rawU?.membershipExpiresAt);
    const lifecycle = evaluateMembershipLifecycle(rawU?.membershipStatus, membershipExpiresAt);
    const pwHash = String(rawU?.passwordHash || '').trim();
    const pwSalt = String(rawU?.passwordSalt || '').trim();
    const effectiveCredential =
      pwHash.startsWith('sha256$') ? pwHash : pwSalt && pwHash ? `sha256$${pwSalt}$${pwHash}` : pwHash;
    usersMap[uid] = {
      profile: {
        uid,
        username: String(rawU?.username || email.split('@')[0] || 'Learner').trim().slice(0, 60),
        email,
        phoneNumber: String(rawU?.phoneNumber || '').trim().slice(0, 32),
        dob: normalizeExcelDob(rawU?.dob),
        role,
        accountStatus,
        membershipStatus: lifecycle.status,
        daysUntilExpiry: lifecycle.daysRemaining,
        membershipPlan: normalizePlan(rawU?.membershipPlan),
        membershipExpiresAt,
        subscribedLessonIds: Array.isArray(rawU?.subscribedLessonIds) ? rawU.subscribedLessonIds : [],
        subscribedCourses: Array.isArray(rawU?.subscribedCourses) ? rawU.subscribedCourses : [],
        practiceLessonIds: Array.isArray(rawU?.practiceLessonIds) ? rawU.practiceLessonIds : [],
        practiceCourses: Array.isArray(rawU?.practiceCourses) ? rawU.practiceCourses : [],
        linkedProviders: ['password'],
        mustChangePassword: Boolean(rawU?.mustChangePassword),
        isNewUser: Boolean(rawU?.isNewUser),
        emailVerified:
          role === 'admin' ||
          !(rawU?.emailVerified === false || String(rawU?.emailVerified ?? '').trim().toLowerCase() === 'false'),
        emailVerifiedAt: String(rawU?.emailVerifiedAt || '').trim().slice(0, 40),
        lastLessonId: String(rawU?.lastLessonId || '').trim().slice(0, 128),
        lastLessonTab: normalizeLearningTab(rawU?.lastLessonTab),
        lastLessonVideoIndex: normalizeLearningVideoIndex(rawU?.lastLessonVideoIndex),
        videoProgressJson: serializeVideoProgressMap(parseVideoProgressMap(rawU?.videoProgressJson)),
        lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(rawU?.lessonProgressJson)),
        lastLessonUpdatedAt: String(rawU?.lastLessonUpdatedAt || '').trim().slice(0, 40),
        ...(String(rawU?.membershipUpdatedAt || '').trim() ? { membershipUpdatedAt: String(rawU?.membershipUpdatedAt || '').trim() } : {}),
        ...(pickEarliestRegistrationIso(rawU?.registeredAt, rawU?.createdAt)
          ? { registeredAt: pickEarliestRegistrationIso(rawU?.registeredAt, rawU?.createdAt) }
          : {}),
        createdAt: pickEarliestRegistrationIso(rawU?.registeredAt, rawU?.createdAt) || String(rawU?.createdAt || ''),
        updatedAt: String(rawU?.updatedAt || '')
      },
      passwordHash: effectiveCredential
    };
  }
  if (Object.keys(usersMap).length > 0) {
    baseWorkbookStore.users = usersMap;
    baseWorkbookStore.deletedUsers = bestDeletedMap;
    if (Array.isArray(bestData.subscriptionRequests)) {
      const reqMap: ExcelDataset['requests'] = {};
      for (const r of bestData.subscriptionRequests) {
        if (r?.requestId) reqMap[String(r.requestId)] = { ...r };
      }
      baseWorkbookStore.requests = reqMap;
    }
    for (const s of settled) {
      if (s.status !== 'fulfilled' || !s.value?.data) continue;
      const candData = s.value.data;
      if (candData.lessonCatalog && typeof candData.lessonCatalog === 'object') {
        const catEntries = Array.isArray(candData.lessonCatalog)
          ? (candData.lessonCatalog as Record<string, any>[])
          : Object.values(candData.lessonCatalog as Record<string, any>);
        for (const rawC of catEntries) {
          if (!rawC || typeof rawC !== 'object') continue;
          const lessonId = sanitizeDocId(String(rawC.lessonId || rawC.id || ''));
          if (!lessonId) continue;
          const rawPrac = Number(String(rawC.practicePrice ?? '').replace(/,/g, '').trim());
          const item: LessonCatalogItem = {
            lessonId,
            title: String(rawC.title || lessonId).trim(),
            course: rawC.course ? normalizeCourseName(rawC.course) : undefined,
            audience: String(rawC.audience || '').trim().toLowerCase() === 'kids' ? 'Kids' : 'Adult',
            accessType: String(rawC.accessType || '').trim().toLowerCase() === 'paid' ? 'paid' : 'free',
            price: Math.max(0, Number(rawC.price) || 0),
            practicePrice: Number.isFinite(rawPrac) && rawPrac >= 0 ? Math.round(rawPrac) : 0,
            ...(typeof rawC.hasExercises === 'boolean' ? { hasExercises: rawC.hasExercises } : {}),
            ...(typeof rawC.showInLessonPage === 'boolean' ? { showInLessonPage: rawC.showInLessonPage } : {}),
            updatedBy: String(rawC.updatedBy || ''),
            updatedAt: String(rawC.updatedAt || candData.updatedAt || '')
          };
          const existing = baseWorkbookStore.lessonCatalog[lessonId];
          if (!existing || parseIsoTimestamp(item.updatedAt) >= parseIsoTimestamp(existing.updatedAt)) {
            baseWorkbookStore.lessonCatalog[lessonId] = item;
          }
        }
      }
    }
    baseWorkbookStore.loaded = true;
    baseWorkbookStore.lastLoadedAt = new Date().toISOString();
    baseWorkbookStore.lastError = '';
    return true;
  }
  return false;
}

async function loadBaseWorkbookFromExcel(forceReload = false, bypassTtl = false): Promise<void> {
  const loadedAgeMs = baseWorkbookStore.lastLoadedAt ? Date.now() - Date.parse(baseWorkbookStore.lastLoadedAt) : Infinity;
  if (baseWorkbookStore.loaded && !bypassTtl && (!forceReload || loadedAgeMs < 60000)) return;
  const lb = typeof window !== 'undefined' ? (window as any).LinguaBackend : null;
  const ghPublic = (lb && lb.GITHUB_PUBLIC_BASE_URL) || 'https://www.jiede-edu.com';
  const ghRaw = (lb && lb.GITHUB_RAW_BASE_URL) || 'https://raw.githubusercontent.com/suyi-kyaw/edu-learning-hub/main';
  const ts = Date.now();
  try {
    // FAST PATH (< 200ms): Load lightweight data/users.json (~3.6 KB, zero 900 KB SheetJS download needed!)
    const okJsonFast = await loadUsersJsonFallback(ghPublic, ghRaw, ts, bypassTtl);
    if (okJsonFast && Object.keys(baseWorkbookStore.users).length > 0) {
      return;
    }

    const xlsx = await ensureXlsxLoaded();
    if (!xlsx) {
      baseWorkbookStore.lastError = 'Excel reader (SheetJS) failed to load.';
      return;
    }
    const candidates = bypassTtl
      ? [
          `${ghRaw}/${USERS_EXCEL_PATH}?t=${ts}`,
          `${USERS_EXCEL_PATH}?t=${ts}`,
          `${ghPublic}/${USERS_EXCEL_PATH}?t=${ts}`
        ]
      : [
          `${USERS_EXCEL_PATH}?t=${ts}`,
          `${ghPublic}/${USERS_EXCEL_PATH}?t=${ts}`,
          `${ghRaw}/${USERS_EXCEL_PATH}?t=${ts}`
        ];
    let buf: ArrayBuffer | null = null;
    let lastStatus = 0;
    for (const candidateUrl of candidates) {
      try {
        const res = await fetchWithBoundedTimeout(candidateUrl, 3000);
        lastStatus = res.status;
        if (res.ok) {
          const ct = String(res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html')) continue;
          const arrBuf = await res.arrayBuffer();
          if (arrBuf && arrBuf.byteLength > 0) {
            buf = arrBuf;
            break;
          }
        }
      } catch (_) {}
    }
    if (!buf || !buf.byteLength) {
      baseWorkbookStore.lastError = `Could not load ${USERS_EXCEL_PATH} (HTTP ${lastStatus || 'network'}).`;
      return;
    }
    const wb = xlsx.read(buf, { type: 'array' });
    const parsed = parseWorkbookToDataset(wb, xlsx);
    baseWorkbookStore.users = parsed.users;
    baseWorkbookStore.requests = parsed.requests;
    baseWorkbookStore.progress = parsed.progress;
    baseWorkbookStore.lessonCatalog = parsed.lessonCatalog;
    if ((parsed as any).siteConfig) {
      excelFallbackSiteConfig = (parsed as any).siteConfig as Partial<SiteConfig>;
    }
    baseWorkbookStore.loaded = true;
    baseWorkbookStore.lastLoadedAt = new Date().toISOString();
    baseWorkbookStore.lastError = '';
  } catch (err) {
    baseWorkbookStore.lastError = err instanceof Error ? err.message : 'Failed to parse users.xlsx.';
  }
}

function getMergedDataset(): ExcelDataset {
  const overlay = readOverlayStore();
  const merged = createEmptyDataset();

  // Merge Users (entitlement-preserving merge so approved GitHub/Excel/Firestore unlocks are never hidden by stale free local cache)
  for (const [uid, rec] of Object.entries(baseWorkbookStore.users)) {
    if (isDeletedUserInDataset(overlay, uid, rec.profile?.email) || isDeletedUserInDataset(baseWorkbookStore, uid, rec.profile?.email)) {
      continue;
    }
    merged.users[uid] = { profile: { ...rec.profile }, passwordHash: rec.passwordHash };
  }
  for (const [uid, ovRec] of Object.entries(overlay.users)) {
    if (!ovRec?.profile?.email) continue;
    if (isDeletedUserInDataset(overlay, uid, ovRec.profile?.email) || isDeletedUserInDataset(baseWorkbookStore, uid, ovRec.profile?.email)) {
      continue;
    }
    const existingByUid = merged.users[uid];
    const existingByEmailKey = Object.keys(merged.users).find(
      (k) => merged.users[k].profile.email.toLowerCase() === ovRec.profile.email.toLowerCase()
    );
    const targetKey = existingByUid ? uid : existingByEmailKey || uid;
    const baseTarget = merged.users[targetKey];
    if (!baseTarget) {
      merged.users[targetKey] = { profile: { ...ovRec.profile }, passwordHash: ovRec.passwordHash };
    } else {
      merged.users[targetKey] = {
        profile: mergeProfilesEntitlementSafe(
          baseTarget.profile,
          ovRec.profile,
          Boolean(ovRec._adminEditedLocal),
          Boolean(ovRec._pendingGithubSync)
        ),
        passwordHash: ovRec.passwordHash || baseTarget.passwordHash
      };
    }
  }

  // Merge Requests (preserving pending local requests and filtering local pending cancellations)
  const cancelledMap = overlay.cancelledRequestIds || {};
  for (const [id, r] of Object.entries(baseWorkbookStore.requests)) {
    const cancelEntry = cancelledMap[id];
    if (cancelEntry && parseIsoTimestamp(cancelEntry.updatedAt) >= parseIsoTimestamp(r.updatedAt)) {
      continue;
    }
    merged.requests[id] = { ...r };
  }
  for (const [id, r] of Object.entries(overlay.requests)) {
    const cancelEntry = cancelledMap[id];
    if (cancelEntry && parseIsoTimestamp(cancelEntry.updatedAt) >= parseIsoTimestamp(r.updatedAt)) {
      continue;
    }
    const baseR = merged.requests[id];
    const baseFinal = baseR && (baseR.status === 'approved' || baseR.status === 'rejected');
    const ovFinal = r.status === 'approved' || r.status === 'rejected';
    if (baseFinal && !ovFinal && parseIsoTimestamp(baseR.updatedAt) >= parseIsoTimestamp(r.updatedAt)) {
      continue;
    }
    if (
      !baseR ||
      (ovFinal && !baseFinal) ||
      ((r as any)._pendingServerSync && !baseFinal) ||
      parseIsoTimestamp(r.updatedAt) >= parseIsoTimestamp(baseR.updatedAt)
    ) {
      merged.requests[id] = { ...r };
    }
  }

  // Merge Progress
  for (const [uid, p] of Object.entries(baseWorkbookStore.progress)) {
    merged.progress[uid] = { ...p };
  }
  for (const [uid, p] of Object.entries(overlay.progress)) {
    const baseP = merged.progress[uid];
    if (!baseP || parseIsoTimestamp(p.updatedAt) >= parseIsoTimestamp(baseP.updatedAt)) {
      merged.progress[uid] = { ...p };
    }
  }

  // Merge Catalog
  for (const [id, c] of Object.entries(baseWorkbookStore.lessonCatalog)) {
    merged.lessonCatalog[id] = { ...c };
  }
  for (const [id, c] of Object.entries(overlay.lessonCatalog)) {
    const baseC = merged.lessonCatalog[id];
    if (!baseC || parseIsoTimestamp(c.updatedAt) >= parseIsoTimestamp(baseC.updatedAt)) {
      merged.lessonCatalog[id] = { ...c };
    }
  }

  merged.deletedUsers = { ...(overlay.deletedUsers || {}) };
  merged.siteConfig = overlay.siteConfig;
  return merged;
}

function getExcelSyncSummary(): ExcelSyncSummary {
  const overlay = readOverlayStore();
  const merged = getMergedDataset();
  const baseCount = Object.keys(baseWorkbookStore.users).length;
  let delta = 0;
  for (const [uid, ovRec] of Object.entries(overlay.users)) {
    const baseRec =
      baseWorkbookStore.users[uid] ||
      Object.values(baseWorkbookStore.users).find(
        (b) => b.profile.email.toLowerCase() === ovRec.profile.email.toLowerCase()
      );
    const isRecentSyncedShield =
      !ovRec._pendingGithubSync &&
      Boolean(ovRec._adminEditedLocal) &&
      Number(ovRec._githubSyncedAt) > 0 &&
      Date.now() - Number(ovRec._githubSyncedAt) < 10 * 60 * 1000;
    if (isRecentSyncedShield) {
      continue;
    }
    if (!baseRec) {
      delta++;
    } else if (parseIsoTimestamp(ovRec.profile.updatedAt) > parseIsoTimestamp(baseRec.profile.updatedAt)) {
      delta++;
    }
  }
  return {
    baseUsersCount: baseCount,
    overlayDeltaCount: delta,
    totalMergedUsers: Object.keys(merged.users).length,
    workbookLoaded: baseWorkbookStore.loaded,
    lastLoadedAt: baseWorkbookStore.lastLoadedAt
  };
}

function isAdminClaimedInDataset(dataset: ExcelDataset): boolean {
  return Object.values(dataset.users).some(
    (entry) =>
      entry?.profile?.role === 'admin' ||
      String(entry?.profile?.email || '').trim().toLowerCase() === ADMIN_EMAIL
  );
}

function sortedRequestsList(dataset: ExcelDataset): SubscriptionRequest[] {
  return Object.values(dataset.requests).sort(
    (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
  );
}

function buildSessionPayload(dataset: ExcelDataset, uid: string): Record<string, unknown> | null {
  let entry = dataset.users[uid];
  const cached = readSessionCache();
  const lookupEmail = String(cached?.profile?.email || state.profile?.email || state.user?.email || '').trim().toLowerCase();
  if ((!entry || !entry.profile) && lookupEmail) {
    const emailMatch = Object.values(dataset.users).find(
      (u) => String(u?.profile?.email || '').trim().toLowerCase() === lookupEmail
    );
    if (emailMatch) {
      entry = emailMatch;
    } else if (cached?.profile && (cached.profile.uid === uid || String(cached.profile.email || '').trim().toLowerCase() === lookupEmail)) {
      entry = { profile: { ...cached.profile }, passwordHash: '' };
    } else if (state.profile && (state.profile.uid === uid || String(state.profile.email || '').trim().toLowerCase() === lookupEmail)) {
      entry = { profile: { ...state.profile }, passwordHash: '' };
    }
  }
  if (!entry || !entry.profile) return null;
  let profile = { ...entry.profile };
  if (cached?.profile && cached.profile.email.toLowerCase() === profile.email.toLowerCase()) {
    const ovMatch = readOverlayStore().users?.[profile.uid];
    profile = mergeProfilesEntitlementSafe(
      profile,
      cached.profile,
      Boolean(ovMatch?._adminEditedLocal),
      Boolean(ovMatch?._pendingGithubSync)
    );
  }
  const resolvedUid = profile.uid || uid;
  const myEmail = String(profile.email || '').trim().toLowerCase();
  const isAdm = normalizeUserRole(profile.role, myEmail) === 'admin';
  const accountStatus = normalizeAccountStatus(profile.accountStatus, myEmail);
  if (accountStatus === 'inactive') {
    return null;
  }
  const lifecycle = evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt);
  profile = {
    ...profile,
    role: normalizeUserRole(profile.role, myEmail),
    accountStatus,
    membershipStatus: lifecycle.status,
    daysUntilExpiry: lifecycle.daysRemaining
  };
  const allReqs = sortedRequestsList(dataset);
  const overlayCancelled = readOverlayStore().cancelledRequestIds || {};
  const mergedMyReqMap = new Map<string, SubscriptionRequest>();
  for (const r of allReqs) {
    if (
      r.userId === resolvedUid ||
      r.userId === uid ||
      (cached?.profile?.uid && r.userId === cached.profile.uid) ||
      (myEmail && String(r.userEmail || '').trim().toLowerCase() === myEmail)
    ) {
      mergedMyReqMap.set(r.requestId, r);
    }
  }
  if (cached?.myRequests) {
    for (const r of cached.myRequests) {
      if (r?.requestId && !overlayCancelled[r.requestId] && !mergedMyReqMap.has(r.requestId)) {
        mergedMyReqMap.set(r.requestId, r);
      }
    }
  }
  const myRequests = Array.from(mergedMyReqMap.values()).sort(
    (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
  );
  const userProgress =
    dataset.progress[resolvedUid] ||
    dataset.progress[uid] ||
    (cached?.profile?.uid ? dataset.progress[cached.profile.uid] : undefined) ||
    cached?.userProgress ||
    createDefaultUserProgress(resolvedUid);
  const allUsers = isAdm
    ? Object.values(dataset.users).map((u) => {
        const uLife = evaluateMembershipLifecycle(u.profile.membershipStatus, u.profile.membershipExpiresAt);
        return {
          ...u.profile,
          role: normalizeUserRole(u.profile.role, u.profile.email),
          accountStatus: normalizeAccountStatus(u.profile.accountStatus, u.profile.email),
          membershipStatus: uLife.status,
          daysUntilExpiry: uLife.daysRemaining
        };
      })
    : [];

  return {
    user: {
      uid: resolvedUid,
      email: profile.email,
      displayName: profile.username,
      role: profile.role,
      accountStatus,
      mustChangePassword: Boolean(profile.mustChangePassword)
    },
    profile,
    userProgress,
    myRequests,
    lessonCatalog: dataset.lessonCatalog || {},
    adminClaimed: isAdminClaimedInDataset(dataset),
    allUsers,
    allRequests: isAdm ? allReqs : [],
    allProgress: isAdm ? (dataset.progress || {}) : {}
  };
}

// --- Client Reactive Store ---

export interface AuthState {
  ready: boolean;
  user: AuthUserSummary | null;
  profile: UserProfile | null;
  userProgress: UserProgress | null;
  isAdmin: boolean;
  isTeacher: boolean;
  adminClaimed: boolean;
  excelSummary: ExcelSyncSummary;
  myRequests: SubscriptionRequest[];
  allRequests: SubscriptionRequest[];
  allUsers: UserProfile[];
  allProgress: Record<string, UserProgress>;
  lessonCatalog: Record<string, LessonCatalogItem>;
  siteConfig: SiteConfig;
  rbac?: any;
  lastError: string | null;
}

function readAllCachedSiteConfigs(): Partial<SiteConfig>[] {
  const candidates: Partial<SiteConfig>[] = [];
  if (typeof window !== 'undefined') {
    const winCfg = (window as any).__INITIAL_SITE_CONFIG_CACHE__;
    if (winCfg && typeof winCfg === 'object') candidates.push(winCfg);
    const lb = (window as any).LinguaBackend;
    if (lb && typeof lb.getCachedSiteConfig === 'function') {
      try {
        const lbCfg = lb.getCachedSiteConfig();
        if (lbCfg && typeof lbCfg === 'object') candidates.push(lbCfg);
      } catch {}
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const pubRaw = localStorage.getItem('linguapath_pub_cache_site_config_v1');
      if (pubRaw) {
        const parsedPub = JSON.parse(pubRaw);
        if (parsedPub?.config && typeof parsedPub.config === 'object') candidates.push(parsedPub.config);
      }
    } catch {}
    try {
      const directRaw = localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
      if (directRaw) {
        const parsedDirect = JSON.parse(directRaw);
        if (parsedDirect && typeof parsedDirect === 'object') candidates.push(parsedDirect);
      }
    } catch {}
    try {
      const ov = readOverlayStore();
      if (ov?.siteConfig && typeof ov.siteConfig === 'object') candidates.push(ov.siteConfig);
    } catch {}
  }
  return candidates;
}

function pickNewestSiteConfigCandidate(candidates: Array<Partial<SiteConfig> | null | undefined>): Partial<SiteConfig> | null {
  let best: Partial<SiteConfig> | null = null;
  let bestMs = -1;
  let bestPending = false;
  for (const cand of candidates) {
    if (!cand || typeof cand !== 'object') continue;
    const ms = parseIsoTimestamp(cand.updatedAt);
    const isPending = Boolean((cand as any)._pendingServerSync);
    if (!best || (isPending && ms >= bestMs) || (ms > bestMs && (!bestPending || ms > bestMs))) {
      best = cand;
      bestMs = ms;
      bestPending = isPending;
    }
  }
  return best;
}

function readBootCachedSiteConfigRaw(): Partial<SiteConfig> | null {
  return pickNewestSiteConfigCandidate(readAllCachedSiteConfigs());
}

function persistSiteConfigToCaches(cfg: SiteConfig, syncOverlay = false): void {
  const cleanCfg: SiteConfig = { ...cfg };
  delete (cleanCfg as any)._pendingServerSync;
  delete (cleanCfg as any)._savedLocallyOnly;

  if (typeof window !== 'undefined') {
    (window as any).__INITIAL_SITE_CONFIG_CACHE__ = cleanCfg;
    const lb = (window as any).LinguaBackend;
    if (lb && typeof lb.saveSiteConfigCache === 'function') {
      try {
        lb.saveSiteConfigCache(cleanCfg);
      } catch {}
    }
  }
  if (typeof localStorage !== 'undefined') {
    try {
      safeLocalStorageSetItem(SITE_CONFIG_STORAGE_KEY, JSON.stringify(cleanCfg));
    } catch {}
    try {
      safeLocalStorageSetItem(
        'linguapath_pub_cache_site_config_v1',
        JSON.stringify({ config: cleanCfg, cachedAt: Date.now() })
      );
    } catch {}
  }
  if (syncOverlay) {
    try {
      const ov = readOverlayStore();
      const ovMs = parseIsoTimestamp(ov.siteConfig?.updatedAt);
      const cfgMs = parseIsoTimestamp(cleanCfg.updatedAt);
      if (!ov.siteConfig || !(ov.siteConfig as any)?._pendingServerSync || cfgMs > ovMs) {
        ov.siteConfig = { ...cleanCfg };
        writeOverlayStore(ov);
      }
    } catch {}
  }
}

const initialBootCfg = readBootCachedSiteConfigRaw();

const state: AuthState = {
  ready: false,
  user: null,
  profile: null,
  userProgress: null,
  isAdmin: false,
  isTeacher: false,
  adminClaimed: false,
  excelSummary: {
    baseUsersCount: 0,
    overlayDeltaCount: 0,
    totalMergedUsers: 0,
    workbookLoaded: false,
    lastLoadedAt: ''
  },
  myRequests: [],
  allRequests: [],
  allUsers: [],
  allProgress: {},
  lessonCatalog: {},
  siteConfig: initialBootCfg ? { ...DEFAULT_SITE_CONFIG, ...initialBootCfg } : { ...DEFAULT_SITE_CONFIG },
  rbac: null,
  lastError: null
};

const subscribers = new Set<(s: AuthState) => void>();

function getComputedAdmin(): boolean {
  const email = String(state.user?.email || state.profile?.email || '').trim().toLowerCase();
  if (!state.user && !state.profile) return false;
  if (normalizeAccountStatus(state.profile?.accountStatus ?? state.user?.accountStatus, email) === 'inactive') {
    return false;
  }
  if (email === ADMIN_EMAIL) return true;
  return Boolean(state.user?.role === 'admin' || state.profile?.role === 'admin');
}

function getComputedTeacher(): boolean {
  if (!state.user && !state.profile) return false;
  const email = String(state.user?.email || state.profile?.email || '').trim().toLowerCase();
  if (normalizeAccountStatus(state.profile?.accountStatus ?? state.user?.accountStatus, email) === 'inactive') {
    return false;
  }
  if (getComputedAdmin()) return true;
  return Boolean(state.user?.role === 'teacher' || state.profile?.role === 'teacher');
}

function refreshExcelSummaryState(): void {
  state.excelSummary = getExcelSyncSummary();
}

function emitState(): void {
  refreshExcelSummaryState();
  const snapshot: AuthState = {
    ...state,
    isAdmin: getComputedAdmin(),
    isTeacher: getComputedTeacher()
  };
  for (const cb of subscribers) {
    try {
      cb(snapshot);
    } catch (err) {
      console.error('LinguaAuth subscriber error:', err);
    }
  }
  if (typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lingua-auth-change', { detail: snapshot }));
  }
}

let linguaSyncChannel: BroadcastChannel | null = null;
try {
  if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
    linguaSyncChannel = new BroadcastChannel('lingua-sync');
    linguaSyncChannel.onmessage = (event) => {
      if (event?.data?.type === 'site-config' && event?.data?.config) {
        state.siteConfig = { ...state.siteConfig, ...event.data.config };
        persistSiteConfigToCaches(state.siteConfig, false);
        emitSiteConfigChange(false);
      }
    };
  }
} catch (_) {}

function emitSiteConfigChange(broadcast = true): void {
  if (typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lingua-site-config-change', { detail: state.siteConfig }));
  }
  if (broadcast && linguaSyncChannel) {
    try {
      linguaSyncChannel.postMessage({ type: 'site-config', config: state.siteConfig });
    } catch (_) {}
  }
  try {
    if (typeof localStorage !== 'undefined' && broadcast) {
      localStorage.setItem('linguapath_sync_timestamp', String(Date.now()));
    }
  } catch (_) {}
}

function normalizeStrList(
  raw: unknown,
  maxItems: number,
  maxLen: number,
  fallback: string[],
  dedupeCaseInsensitive = false
): string[] {
  if (!Array.isArray(raw)) return [...fallback];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    const clean = String(x || '').trim().slice(0, maxLen);
    if (!clean) continue;
    if (dedupeCaseInsensitive) {
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeLogoUrl(val: unknown): string {
  if (typeof val !== 'string') return DEFAULT_SITE_CONFIG.siteLogoUrl;
  const clean = val.trim();
  if (!clean) return '';
  if (/^\/?public\/assets\/aistudio\//i.test(clean)) {
    return DEFAULT_SITE_CONFIG.siteLogoUrl;
  }
  if (/^data:image\//i.test(clean)) {
    return clean.length <= 2500000 ? clean : DEFAULT_SITE_CONFIG.siteLogoUrl;
  }
  return clean.slice(0, 1000);
}

function sanitizeBannerUrl(val: unknown): string {
  if (typeof val !== 'string') return DEFAULT_SITE_CONFIG.heroBannerUrl;
  const clean = val.trim();
  if (!clean) return DEFAULT_SITE_CONFIG.heroBannerUrl;
  if (/^data:image\//i.test(clean)) {
    return clean.length <= 2500000 ? clean : DEFAULT_SITE_CONFIG.heroBannerUrl;
  }
  return clean.slice(0, 1000);
}

function normalizePricingChartClient(rawChart: unknown): Record<string, any> {
  const src = rawChart && typeof rawChart === 'object' ? (rawChart as Record<string, any>) : {};
  const toNum = (v: unknown, fb: number): number => {
    if (v === null || v === undefined || v === '') return fb;
    const cleaned = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fb;
  };
  const toNonNegInt = (v: unknown, fb: number): number => Math.max(0, Math.round(toNum(v, fb)));
  const clampPct = (v: unknown, fb: number): number => {
    const n = toNum(v, fb);
    if (!Number.isFinite(n)) return fb;
    return Math.round(Math.max(0, Math.min(100, n)) * 100) / 100;
  };
  const toOptOv = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const cleaned = typeof v === 'string' ? v.replace(/,/g, '').trim() : v;
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(n);
  };
  const normStep = (v: unknown, fb: number): number => {
    const s = Math.round(toNum(v, fb));
    return [1, 10, 50, 100, 500, 1000].includes(s) ? s : fb;
  };
  const sanitizePctGroup = (raw: unknown, fb: { normalCourse: number; friend: number; family: number }) => {
    const g = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      normalCourse: clampPct(g.normalCourse, fb.normalCourse),
      friend: clampPct(g.friend, fb.friend),
      family: clampPct(g.family, fb.family)
    };
  };
  const defaultEst = { normalCourse: 6.67, friend: 10, family: 15 };
  const defaultLive = { normalCourse: 6.67, friend: 10, family: 15 };
  const baseEst = sanitizePctGroup(src.estimatePct, defaultEst);
  const baseLive = sanitizePctGroup(src.livePct, defaultLive);
  const chart: Record<string, any> = {
    defaultLessons: Math.max(1, Math.min(200, Math.round(toNum(src.defaultLessons, 15)))),
    defaultBillingMonths: Math.max(1, Math.min(36, Math.round(toNum(src.defaultBillingMonths, 4)))),
    lessonsPerMonth: Math.max(1, Math.min(31, Math.round(toNum(src.lessonsPerMonth, 4)))),
    roundingStep: normStep(src.roundingStep, 100),
    estimatePct: baseEst,
    livePct: baseLive,
    subjectSettings: {} as Record<string, any>,
    rows: {} as Record<string, any>
  };

  if (src.subjectSettings && typeof src.subjectSettings === 'object') {
    let sc = 0;
    for (const [rawSid, rawVal] of Object.entries(src.subjectSettings)) {
      if (sc >= 24) break;
      const sid = String(rawSid || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 60);
      if (!sid || !rawVal || typeof rawVal !== 'object') continue;
      const sv = rawVal as Record<string, any>;
      chart.subjectSettings[sid] = {
        defaultLessons: Math.max(1, Math.min(200, Math.round(toNum(sv.defaultLessons, chart.defaultLessons)))),
        defaultBillingMonths: Math.max(1, Math.min(36, Math.round(toNum(sv.defaultBillingMonths, chart.defaultBillingMonths)))),
        lessonsPerMonth: Math.max(1, Math.min(31, Math.round(toNum(sv.lessonsPerMonth, chart.lessonsPerMonth)))),
        roundingStep: normStep(sv.roundingStep !== undefined ? sv.roundingStep : chart.roundingStep, chart.roundingStep),
        estimatePct: sanitizePctGroup(sv.estimatePct, baseEst),
        livePct: sanitizePctGroup(sv.livePct, baseLive)
      };
      sc++;
    }
  }

  if (src.rows && typeof src.rows === 'object') {
    let rc = 0;
    for (const [rawName, rawRow] of Object.entries(src.rows)) {
      if (rc >= 80) break;
      const name = String(rawName || '').trim().slice(0, 80);
      if (!name || !rawRow || typeof rawRow !== 'object') continue;
      const r = rawRow as Record<string, any>;
      const ov = r.overrides && typeof r.overrides === 'object' ? (r.overrides as Record<string, any>) : {};
      const ls = r.liveStudent && typeof r.liveStudent === 'object' ? (r.liveStudent as Record<string, any>) : {};
      const cleanSubj = String(r.subjectId || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 60);
      const rowObj: Record<string, any> = {
        lessons: Math.max(1, Math.min(200, Math.round(toNum(r.lessons, chart.defaultLessons)))),
        billingMonths: Math.max(1, Math.min(36, Math.round(toNum(r.billingMonths, chart.defaultBillingMonths)))),
        originalLessonWhole: toNonNegInt(r.originalLessonWhole, 0),
        originalLessonPractice: toNonNegInt(r.originalLessonPractice, 0),
        overrides: {
          liveLessonWhole: toOptOv(ov.liveLessonWhole),
          liveLessonPractice: toOptOv(ov.liveLessonPractice),
          liveCourseWhole: toOptOv(ov.liveCourseWhole),
          liveCoursePractice: toOptOv(ov.liveCoursePractice),
          liveFriendLessonWhole: toOptOv(ov.liveFriendLessonWhole),
          liveFriendLessonPractice: toOptOv(ov.liveFriendLessonPractice),
          liveFamilyLessonWhole: toOptOv(ov.liveFamilyLessonWhole),
          liveFamilyLessonPractice: toOptOv(ov.liveFamilyLessonPractice),
          monthlyOriginalWhole: toOptOv(ov.monthlyOriginalWhole),
          monthlyOriginalPractice: toOptOv(ov.monthlyOriginalPractice),
          monthlyFriendWhole: toOptOv(ov.monthlyFriendWhole),
          monthlyFriendPractice: toOptOv(ov.monthlyFriendPractice),
          monthlyFamilyWhole: toOptOv(ov.monthlyFamilyWhole),
          monthlyFamilyPractice: toOptOv(ov.monthlyFamilyPractice)
        },
        liveStudent: {
          groupA: toNonNegInt(ls.groupA, 0),
          groupB: toNonNegInt(ls.groupB, 0),
          groupC: toNonNegInt(ls.groupC, 0)
        }
      };
      if (cleanSubj) rowObj.subjectId = cleanSubj;
      chart.rows[name] = rowObj;
      rc++;
    }
  }
  return chart;
}

function normalizeSiteConfig(raw: Partial<SiteConfig> | null | undefined): SiteConfig {
  const s = (val: unknown, maxLen: number, fb: string): string => {
    if (typeof val !== 'string') return fb;
    const trimmed = val.trim();
    return (trimmed || fb).slice(0, maxLen);
  };
  return {
    configId: 'homepage',
    heroEyebrow: s(raw?.heroEyebrow, 100, DEFAULT_SITE_CONFIG.heroEyebrow),
    heroTitleLine1: s(raw?.heroTitleLine1, 120, DEFAULT_SITE_CONFIG.heroTitleLine1),
    heroTitleHighlight: s(raw?.heroTitleHighlight, 120, DEFAULT_SITE_CONFIG.heroTitleHighlight),
    heroSubtitle: s(raw?.heroSubtitle, 400, DEFAULT_SITE_CONFIG.heroSubtitle),
    heroPrimaryCta: s(raw?.heroPrimaryCta, 60, DEFAULT_SITE_CONFIG.heroPrimaryCta),
    heroSecondaryCta: s(raw?.heroSecondaryCta, 60, DEFAULT_SITE_CONFIG.heroSecondaryCta),
    heroBannerUrl: sanitizeBannerUrl(raw?.heroBannerUrl),
    siteLogoUrl: raw && 'siteLogoUrl' in raw ? sanitizeLogoUrl(raw.siteLogoUrl) : DEFAULT_SITE_CONFIG.siteLogoUrl,
    workerApiBaseUrl: typeof raw?.workerApiBaseUrl === 'string' && /^https?:\/\/[^/\s]+/i.test(raw.workerApiBaseUrl.trim())
      ? raw.workerApiBaseUrl.trim().replace(/\/+$/, '').slice(0, 240)
      : '',
    storiesLabel: s(raw?.storiesLabel, 100, DEFAULT_SITE_CONFIG.storiesLabel),
    storiesTitle: s(raw?.storiesTitle, 120, DEFAULT_SITE_CONFIG.storiesTitle),
    storiesSubtitle: s(raw?.storiesSubtitle, 400, DEFAULT_SITE_CONFIG.storiesSubtitle),
    reelsLabel: s(raw?.reelsLabel, 100, DEFAULT_SITE_CONFIG.reelsLabel || 'Short Reels'),
    reelsTitle: s(raw?.reelsTitle, 120, DEFAULT_SITE_CONFIG.reelsTitle || 'Short Reels'),
    reelsSubtitle: s(raw?.reelsSubtitle, 400, DEFAULT_SITE_CONFIG.reelsSubtitle || ''),
    gamesLabel: s(raw?.gamesLabel, 100, DEFAULT_SITE_CONFIG.gamesLabel),
    gamesTitle: s(raw?.gamesTitle, 120, DEFAULT_SITE_CONFIG.gamesTitle),
    gamesSubtitle: s(raw?.gamesSubtitle, 400, DEFAULT_SITE_CONFIG.gamesSubtitle),
    lessonsLabel: s(raw?.lessonsLabel, 100, DEFAULT_SITE_CONFIG.lessonsLabel),
    lessonsTitle: s(raw?.lessonsTitle, 120, DEFAULT_SITE_CONFIG.lessonsTitle),
    lessonsSubtitle: s(raw?.lessonsSubtitle, 400, DEFAULT_SITE_CONFIG.lessonsSubtitle),
    lessonsBadge: s(raw?.lessonsBadge, 100, (raw as any)?.lessonsBadge || 'HSK 2 • Structured Course'),
    lessonsCardTitle: s(raw?.lessonsCardTitle, 140, (raw as any)?.lessonsCardTitle || 'Explore HSK 2 Courses & Lessons'),
    lessonsCardSubtitle: s(raw?.lessonsCardSubtitle, 140, (raw as any)?.lessonsCardSubtitle || ''),
    lessonsCardDesc: s(raw?.lessonsCardDesc, 400, (raw as any)?.lessonsCardDesc || ''),
    lessonsBullets: Array.isArray(raw?.lessonsBullets) ? normalizeStrList(raw.lessonsBullets, 6, 140, []) : undefined,
    lessonsCta: s(raw?.lessonsCta, 80, (raw as any)?.lessonsCta || 'Go to Lessons →'),
    courses: Array.isArray(raw?.courses) ? normalizeStrList(raw.courses, 60, 80, ['HSK 2']) : ['HSK 2'],
    coursePrices: (() => {
      const rawMap = raw?.coursePrices && typeof raw.coursePrices === 'object' ? raw.coursePrices : (DEFAULT_SITE_CONFIG.coursePrices || { 'HSK 2': 280000 });
      const cleanMap: Record<string, number> = {};
      const slugToKey: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawMap)) {
        const key = String(k || '').trim();
        if (!key) continue;
        const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, '');
        const cleanVal = typeof v === 'string' ? Number(String(v).replace(/,/g, '').trim()) : Number(v);
        if (!Number.isFinite(cleanVal) || cleanVal < 0) continue;
        if (slug && slugToKey[slug] && slugToKey[slug] !== key) {
          delete cleanMap[slugToKey[slug]];
        }
        if (slug) slugToKey[slug] = key;
        cleanMap[key] = Math.round(cleanVal);
      }
      return Object.keys(cleanMap).length > 0 ? cleanMap : { ...(DEFAULT_SITE_CONFIG.coursePrices || { 'HSK 2': 280000 }) };
    })(),
    coursePracticePrices: (() => {
      const rawMap =
        raw?.coursePracticePrices && typeof raw.coursePracticePrices === 'object'
          ? raw.coursePracticePrices
          : DEFAULT_SITE_CONFIG.coursePracticePrices || { 'HSK 2': 200000 };
      const cleanMap: Record<string, number> = {};
      const slugToKey: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawMap)) {
        const key = String(k || '').trim();
        if (!key) continue;
        const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, '');
        const cleanVal = typeof v === 'string' ? Number(String(v).replace(/,/g, '').trim()) : Number(v);
        if (!Number.isFinite(cleanVal) || cleanVal < 0) continue;
        if (slug && slugToKey[slug] && slugToKey[slug] !== key) {
          delete cleanMap[slugToKey[slug]];
        }
        if (slug) slugToKey[slug] = key;
        cleanMap[key] = Math.round(cleanVal);
      }
      return Object.keys(cleanMap).length > 0 ? cleanMap : { ...(DEFAULT_SITE_CONFIG.coursePracticePrices || { 'HSK 2': 200000 }) };
    })(),
    courseIntroVideos: (() => {
      const rawMap =
        raw?.courseIntroVideos && typeof raw.courseIntroVideos === 'object'
          ? raw.courseIntroVideos
          : {};
      const cleanMap: Record<string, string> = {};
      const slugToKey: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawMap)) {
        const key = String(k || '').trim();
        const url = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
        if (!key || !url) continue;
        const slug = key.toLowerCase().replace(/[^a-z0-9]+/g, '');
        if (slug && slugToKey[slug] && slugToKey[slug] !== key) {
          delete cleanMap[slugToKey[slug]];
        }
        if (slug) slugToKey[slug] = key;
        cleanMap[key] = url;
      }
      return cleanMap;
    })(),
    hiddenCourses: (() => {
      if (!Array.isArray(raw?.hiddenCourses)) return [];
      const out: string[] = [];
      const seen = new Set<string>();
      for (const item of raw.hiddenCourses) {
        const clean = normalizeCourseName(item).slice(0, 80);
        const slug = courseSlug(clean);
        if (!clean || !slug || seen.has(slug)) continue;
        seen.add(slug);
        out.push(clean);
        if (out.length >= 50) break;
      }
      return out;
    })(),
    lessonPrice: (() => {
      const n = typeof raw?.lessonPrice === 'string' ? Number(String(raw.lessonPrice).replace(/,/g, '').trim()) : Number(raw?.lessonPrice);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : 75000;
    })(),
    practicePrice: (() => {
      const n = typeof raw?.practicePrice === 'string' ? Number(String(raw.practicePrice).replace(/,/g, '').trim()) : Number(raw?.practicePrice);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : 55000;
    })(),
    adultBadge: s(raw?.adultBadge, 80, DEFAULT_SITE_CONFIG.adultBadge || 'Adults • Comprehensive'),
    adultTitle: s(raw?.adultTitle, 140, DEFAULT_SITE_CONFIG.adultTitle || 'Mandarin for Adults & Professionals'),
    adultSubtitle: s(raw?.adultSubtitle, 140, DEFAULT_SITE_CONFIG.adultSubtitle || ''),
    adultDesc: s(raw?.adultDesc, 400, DEFAULT_SITE_CONFIG.adultDesc || ''),
    adultBullets: normalizeStrList(raw?.adultBullets, 6, 140, DEFAULT_SITE_CONFIG.adultBullets || []),
    adultCta: s(raw?.adultCta, 80, DEFAULT_SITE_CONFIG.adultCta || 'Start Learning →'),
    kidsBadge: s(raw?.kidsBadge, 80, DEFAULT_SITE_CONFIG.kidsBadge || 'Kids • Playful Immersion'),
    kidsTitle: s(raw?.kidsTitle, 140, DEFAULT_SITE_CONFIG.kidsTitle || 'Chinese for Kids & Young Learners'),
    kidsSubtitle: s(raw?.kidsSubtitle, 140, DEFAULT_SITE_CONFIG.kidsSubtitle || ''),
    kidsDesc: s(raw?.kidsDesc, 400, DEFAULT_SITE_CONFIG.kidsDesc || ''),
    kidsBullets: normalizeStrList(raw?.kidsBullets, 6, 140, DEFAULT_SITE_CONFIG.kidsBullets || []),
    kidsCta: s(raw?.kidsCta, 80, DEFAULT_SITE_CONFIG.kidsCta || 'Start Learning →'),
    contactEmail: s(raw?.contactEmail, 160, DEFAULT_SITE_CONFIG.contactEmail),
    contactPhone: s(raw?.contactPhone, 40, DEFAULT_SITE_CONFIG.contactPhone),
    contactTelegram: s(raw?.contactTelegram || raw?.contactPhone || raw?.contactViber, 40, DEFAULT_SITE_CONFIG.contactTelegram || DEFAULT_SITE_CONFIG.contactPhone),
    contactViber: s(raw?.contactViber || raw?.contactTelegram || raw?.contactPhone, 40, DEFAULT_SITE_CONFIG.contactViber),
    footerDescription:
      typeof raw?.footerDescription === 'string'
        ? raw.footerDescription.replace(/\r\n?/g, '\n').trim().slice(0, 1000)
        : DEFAULT_SITE_CONFIG.footerDescription,
    footerCopyright:
      typeof raw?.footerCopyright === 'string'
        ? raw.footerCopyright.trim().slice(0, 200)
        : DEFAULT_SITE_CONFIG.footerCopyright,
    featuredReelIds: Array.isArray(raw?.featuredReelIds)
      ? normalizeStrList(raw.featuredReelIds, 24, 128, [], true)
      : [...DEFAULT_SITE_CONFIG.featuredReelIds],
    featuredStoryIds: Array.isArray(raw?.featuredStoryIds)
      ? normalizeStrList(raw.featuredStoryIds, 24, 128, [], true)
      : [...DEFAULT_SITE_CONFIG.featuredStoryIds],
    featuredGameIds: Array.isArray(raw?.featuredGameIds)
      ? normalizeStrList(raw.featuredGameIds, 24, 128, [], true)
      : [...DEFAULT_SITE_CONFIG.featuredGameIds],
    ...(Array.isArray(raw?.reelCategories)
      ? { reelCategories: normalizeReelCategoriesList(raw.reelCategories) || [] }
      : {}),
    ...(Array.isArray(raw?.subjects)
      ? { subjects: normalizeSubjectsListClient(raw.subjects) || [] }
      : {}),
    ...(raw?.courseSubjects && typeof raw.courseSubjects === 'object'
      ? { courseSubjects: normalizeCourseSubjectsMapClient(raw.courseSubjects) || {} }
      : {}),
    ...(Array.isArray(raw?.learningRanks)
      ? { learningRanks: normalizeLearningRanksClient(raw.learningRanks) || [] }
      : {}),
    ...(raw?.pricingChart && typeof raw.pricingChart === 'object'
      ? { pricingChart: normalizePricingChartClient(raw.pricingChart) }
      : {}),
    inactivityTimeoutMinutes: (() => {
      const rawTimeout = Number(raw?.inactivityTimeoutMinutes);
      if (Number.isFinite(rawTimeout)) {
        return Math.max(5, Math.min(1440, Math.round(rawTimeout)));
      }
      return DEFAULT_SITE_CONFIG.inactivityTimeoutMinutes || 60;
    })(),
    updatedBy: raw?.updatedBy,
    updatedAt: raw?.updatedAt
  };
}

function getInitialSynchronousSiteConfig(): SiteConfig {
  try {
    if (typeof window !== 'undefined' && (window as any).__INITIAL_SITE_CONFIG_CACHE__) {
      return normalizeSiteConfig((window as any).__INITIAL_SITE_CONFIG_CACHE__);
    }
    if (typeof localStorage !== 'undefined') {
      const backupRaw = localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
      if (backupRaw) {
        const parsed = JSON.parse(backupRaw);
        if (parsed && typeof parsed === 'object') {
          return normalizeSiteConfig(parsed);
        }
      }
      const overlayRaw = localStorage.getItem(OVERLAY_STORAGE_KEY);
      if (overlayRaw) {
        const parsedOverlay = JSON.parse(overlayRaw);
        if (parsedOverlay?.siteConfig && typeof parsedOverlay.siteConfig === 'object') {
          return normalizeSiteConfig(parsedOverlay.siteConfig);
        }
      }
    }
  } catch (_) {}
  return { ...DEFAULT_SITE_CONFIG };
}

state.siteConfig = getInitialSynchronousSiteConfig();

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === SITE_CONFIG_STORAGE_KEY || e.key === 'linguapath_sync_timestamp') {
      try {
        const freshRaw = localStorage.getItem(SITE_CONFIG_STORAGE_KEY);
        if (freshRaw) {
          const parsed = JSON.parse(freshRaw);
          if (parsed && typeof parsed === 'object') {
            state.siteConfig = normalizeSiteConfig(parsed);
            (window as any).__INITIAL_SITE_CONFIG_CACHE__ = state.siteConfig;
            emitSiteConfigChange(false);
          }
        }
      } catch (_) {}
    }
    if (e.key === 'linguapath_cms_lessons_v2') {
      try {
        const draftRaw = localStorage.getItem('linguapath_cms_lessons_v2');
        if (draftRaw) {
          const parsed = JSON.parse(draftRaw) as { sheets?: { Lessons?: unknown[]; Exercises?: Array<{ lessonId?: string }> } };
          if (Array.isArray(parsed?.sheets?.Lessons)) {
            updateActiveLessonsRegistry(parsed.sheets.Lessons, {
              allowEmpty: true,
              exercises: Array.isArray(parsed?.sheets?.Exercises) ? parsed.sheets.Exercises : undefined
            });
          }
        }
      } catch (_) {}
    }
    if (e.key === OVERLAY_STORAGE_KEY || e.key === 'linguapath_sync_timestamp') {
      try {
        const merged = getMergedDataset();
        reconcileDatasetWithLessons(merged);
        syncMemoryFromDataset(merged);
        emitState();
      } catch (_) {}
    }
  });

  window.addEventListener('linguapath-content-change', (e: Event) => {
    const detail = (e as CustomEvent)?.detail as {
      domain?: string;
      sheets?: { Lessons?: unknown[]; Exercises?: Array<{ lessonId?: string }> };
    } | undefined;
    if (detail?.domain === 'lessons' && Array.isArray(detail?.sheets?.Lessons)) {
      updateActiveLessonsRegistry(detail.sheets.Lessons, {
        allowEmpty: true,
        exercises: Array.isArray(detail?.sheets?.Exercises) ? detail.sheets.Exercises : undefined
      });
    }
  });
}

// --- Active Curriculum Lesson Registry & Deleted-Lesson Reconciliation ---

let validLessonIdsLoaded = false;
let validExercisesLoaded = false;
const validLessonIdMap = new Map<string, string>(); // normalized lower key -> canonical id
const validLessonTitleMap = new Map<string, string>(); // normalized lower key -> display title
const validLessonCourseMap = new Map<string, string>(); // normalized lower key -> normalized course name
const validLessonExerciseMap = new Map<string, number>(); // normalized lower key -> exercise count
const validCourseExerciseMap = new Map<string, number>(); // course slug -> total exercises in course
let validStoryIdSet: Set<string> | null = null;

function isLessonIdActive(lessonId: string): boolean {
  const key = normalizeLessonIdKey(lessonId);
  if (!key) return false;
  if (!validLessonIdsLoaded) return true;
  return validLessonIdMap.has(key);
}

function getValidLessonIds(): string[] | null {
  if (!validLessonIdsLoaded) return null;
  return Array.from(validLessonIdMap.values());
}

function getLessonTitle(lessonId: string): string {
  const key = normalizeLessonIdKey(lessonId);
  if (!key) return '';
  if (validLessonTitleMap.has(key)) {
    return validLessonTitleMap.get(key) || '';
  }
  const cat = state.lessonCatalog[sanitizeDocId(lessonId)] || state.lessonCatalog[lessonId];
  return cat?.title ? String(cat.title) : '';
}

function getLessonExerciseCount(lessonOrId: string | { id?: string; lessonId?: string }): number | null {
  const rawId = typeof lessonOrId === 'string' ? lessonOrId : String(lessonOrId?.id || lessonOrId?.lessonId || '');
  const key = normalizeLessonIdKey(rawId);
  if (!key) return 0;
  if (validExercisesLoaded) {
    return validLessonExerciseMap.get(key) || 0;
  }
  return null;
}

function lessonHasExercises(
  lessonOrId: string | { id?: string; lessonId?: string; hasExercises?: boolean; exerciseCount?: number }
): boolean {
  if (!lessonOrId) return false;
  if (typeof lessonOrId === 'object' && typeof lessonOrId.exerciseCount === 'number') {
    return lessonOrId.exerciseCount > 0;
  }
  const rawId = typeof lessonOrId === 'string' ? lessonOrId : String(lessonOrId?.id || lessonOrId?.lessonId || '');
  const key = normalizeLessonIdKey(rawId);
  if (!key) return false;
  if (validExercisesLoaded) {
    return (validLessonExerciseMap.get(key) || 0) > 0;
  }
  if (typeof lessonOrId === 'object' && typeof lessonOrId.hasExercises === 'boolean') {
    return lessonOrId.hasExercises;
  }
  const cat = state.lessonCatalog[sanitizeDocId(rawId)] || state.lessonCatalog[rawId];
  if (cat && typeof cat.hasExercises === 'boolean') {
    return cat.hasExercises;
  }
  return true;
}

function courseHasExercises(courseName: string): boolean {
  const slug = courseSlug(normalizeCourseName(courseName));
  if (!slug) return false;
  if (validExercisesLoaded) {
    return (validCourseExerciseMap.get(slug) || 0) > 0;
  }
  const matchingCatalog = Object.values(state.lessonCatalog).filter(
    (c) => courseSlug(normalizeCourseName(c.course || 'HSK 2')) === slug
  );
  if (matchingCatalog.length > 0 && matchingCatalog.some((c) => typeof c.hasExercises === 'boolean')) {
    return matchingCatalog.some((c) => c.hasExercises === true);
  }
  return true;
}

function isTimePassActive(profile: UserProfile): boolean {
  if (profile.membershipPlan !== 'monthly' && profile.membershipPlan !== 'annual') return false;
  if (!profile.membershipExpiresAt) return true;
  const days = getDaysUntilExpiry(profile.membershipExpiresAt);
  if (days === null) return true;
  return days >= 0;
}

function arraysEqualStr(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function reconcileProfileEntitlements(
  profile: UserProfile,
  explicitDeletedSet: Set<string>
): { profile: UserProfile; changed: boolean } {
  const origLessons = Array.isArray(profile.subscribedLessonIds) ? profile.subscribedLessonIds : [];
  const origPracticeLessons = Array.isArray(profile.practiceLessonIds) ? profile.practiceLessonIds : [];
  const origCourses = Array.isArray(profile.subscribedCourses) ? profile.subscribedCourses : [];
  const origPracticeCourses = Array.isArray(profile.practiceCourses) ? profile.practiceCourses : [];

  const filterLessonArr = (arr: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const rawId of arr) {
      const cleanId = String(rawId || '').trim();
      const key = normalizeLessonIdKey(cleanId);
      if (!key) continue;
      if (explicitDeletedSet.has(key)) continue;
      if (validLessonIdsLoaded && !validLessonIdMap.has(key)) continue;
      const canonical = validLessonIdMap.get(key) || sanitizeDocId(cleanId);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(canonical);
      }
    }
    return out;
  };

  const dedupeCourses = (arr: string[]): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const c of arr) {
      const norm = normalizeCourseName(c);
      const slug = courseSlug(norm);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      out.push(norm);
    }
    return out;
  };

  const nextLessons = filterLessonArr(origLessons);
  const nextPracticeLessons = filterLessonArr(origPracticeLessons);
  const nextCourses = dedupeCourses(origCourses);
  const nextPracticeCourses = dedupeCourses(origPracticeCourses);

  let changed =
    !arraysEqualStr(nextLessons, origLessons) ||
    !arraysEqualStr(nextPracticeLessons, origPracticeLessons) ||
    !arraysEqualStr(nextCourses, origCourses) ||
    !arraysEqualStr(nextPracticeCourses, origPracticeCourses);

  const accStatus = normalizeAccountStatus(profile.accountStatus, profile.email);
  const rawExp = normalizeExcelDob(profile.membershipExpiresAt);
  const lifecycle = evaluateMembershipLifecycle(profile.membershipStatus, rawExp);
  let nextStatus: MembershipStatus = lifecycle.status;
  let nextPlan = normalizePlan(profile.membershipPlan);

  const isAdm = normalizeUserRole(profile.role, profile.email) === 'admin';
  if (!isAdm) {
    const hasFullCourses = nextCourses.length > 0;
    const hasPracCourses = nextPracticeCourses.length > 0;
    const hasFullLessons = nextLessons.length > 0;
    const hasPracLessons = nextPracticeLessons.length > 0;
    const hasAnyEntitlement = hasFullCourses || hasPracCourses || hasFullLessons || hasPracLessons;
    const isTimePassPlan = nextPlan === 'monthly' || nextPlan === 'annual';

    // Preserve Admin-saved 'active' status and selected plan (including Monthly/Annual passes and manual Active grants without checkboxes).
    if (hasAnyEntitlement && !isTimePassPlan && (nextStatus === 'active' || nextStatus === 'grace_period')) {
      const matchesCurrent =
        (nextPlan === 'course' && hasFullCourses) ||
        (nextPlan === 'practice_course' && hasPracCourses) ||
        (nextPlan === 'per_lesson' && hasFullLessons) ||
        (nextPlan === 'practice_lesson' && hasPracLessons);
      if (!matchesCurrent && nextPlan === 'none') {
        nextPlan = hasFullCourses
          ? 'course'
          : hasPracCourses
          ? 'practice_course'
          : hasFullLessons
          ? 'per_lesson'
          : 'practice_lesson';
        changed = true;
      }
    }
  }

  const prevPlanNorm = normalizePlan(profile.membershipPlan);
  if (
    (profile.membershipPlan !== undefined && nextPlan !== prevPlanNorm) ||
    nextStatus !== profile.membershipStatus ||
    (profile.accountStatus !== undefined && accStatus !== profile.accountStatus)
  ) {
    changed = true;
  }

  const nextProfile: UserProfile = {
    ...profile,
    accountStatus: accStatus,
    membershipStatus: nextStatus,
    daysUntilExpiry: lifecycle.daysRemaining,
    membershipPlan: nextPlan,
    membershipExpiresAt: rawExp,
    subscribedLessonIds: nextLessons,
    subscribedCourses: nextCourses,
    practiceLessonIds: nextPracticeLessons,
    practiceCourses: nextPracticeCourses
  };

  return { profile: nextProfile, changed };
}

function cleanLocalLessonArtifacts(explicitDeletedSet: Set<string>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const pricingRaw = localStorage.getItem('linguapath_local_lesson_pricing');
    if (pricingRaw) {
      const pricingMap = JSON.parse(pricingRaw) as Record<string, unknown>;
      if (pricingMap && typeof pricingMap === 'object') {
        let mapChanged = false;
        for (const key of Object.keys(pricingMap)) {
          const normKey = normalizeLessonIdKey(key);
          if (explicitDeletedSet.has(normKey) || (validLessonIdsLoaded && !validLessonIdMap.has(normKey))) {
            delete pricingMap[key];
            mapChanged = true;
          }
        }
        if (mapChanged) {
          localStorage.setItem('linguapath_local_lesson_pricing', JSON.stringify(pricingMap));
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  try {
    const activeRaw = localStorage.getItem('linguapath_active_lesson');
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw) as { id?: string; lessonId?: string };
      const activeKey = normalizeLessonIdKey(parsed?.id || parsed?.lessonId || '');
      if (activeKey && (explicitDeletedSet.has(activeKey) || (validLessonIdsLoaded && !validLessonIdMap.has(activeKey)))) {
        localStorage.removeItem('linguapath_active_lesson');
      }
    }
  } catch {
    // ignore storage errors
  }
}

function reconcileDatasetWithLessons(
  dataset: ExcelDataset,
  explicitDeletedIds: string[] = []
): { dataset: ExcelDataset; changed: boolean } {
  const explicitDeletedSet = new Set(
    (explicitDeletedIds || []).map((id) => normalizeLessonIdKey(id)).filter(Boolean)
  );
  if (!validLessonIdsLoaded && explicitDeletedSet.size === 0) {
    return { dataset, changed: false };
  }

  const nowIso = new Date().toISOString();
  const overlay = readOverlayStore();
  let overlayDirty = false;
  let datasetDirty = false;

  // 1. Prune lessonCatalog
  for (const catKey of Object.keys(dataset.lessonCatalog || {})) {
    const normKey = normalizeLessonIdKey(catKey);
    if (explicitDeletedSet.has(normKey) || (validLessonIdsLoaded && !validLessonIdMap.has(normKey))) {
      delete dataset.lessonCatalog[catKey];
      datasetDirty = true;
    }
  }
  for (const catKey of Object.keys(overlay.lessonCatalog || {})) {
    const normKey = normalizeLessonIdKey(catKey);
    if (explicitDeletedSet.has(normKey) || (validLessonIdsLoaded && !validLessonIdMap.has(normKey))) {
      delete overlay.lessonCatalog[catKey];
      overlayDirty = true;
    }
  }
  for (const catKey of Object.keys(baseWorkbookStore.lessonCatalog || {})) {
    const normKey = normalizeLessonIdKey(catKey);
    if (explicitDeletedSet.has(normKey) || (validLessonIdsLoaded && !validLessonIdMap.has(normKey))) {
      delete baseWorkbookStore.lessonCatalog[catKey];
    }
  }

  // 2. Reconcile user accounts in merged dataset & overlay without wiping Admin flags or membershipUpdatedAt
  for (const [uid, rec] of Object.entries(dataset.users || {})) {
    if (!rec?.profile) continue;
    const { profile: cleaned, changed } = reconcileProfileEntitlements(rec.profile, explicitDeletedSet);
    if (changed) {
      cleaned.updatedAt = nowIso;
      if (rec.profile.membershipUpdatedAt) {
        cleaned.membershipUpdatedAt = rec.profile.membershipUpdatedAt;
      }
      dataset.users[uid] = { ...rec, profile: cleaned };
      if (overlay.users[uid]) {
        overlay.users[uid] = {
          ...overlay.users[uid],
          profile: cleaned,
          passwordHash: rec.passwordHash || overlay.users[uid].passwordHash
        };
        overlayDirty = true;
      } else if (explicitDeletedSet.size > 0) {
        overlay.users[uid] = {
          profile: cleaned,
          passwordHash: rec.passwordHash,
          _adminEditedLocal: true,
          _pendingGithubSync: true
        };
        overlayDirty = true;
      }
      datasetDirty = true;
    }
  }
  for (const [uid, ovRec] of Object.entries(overlay.users || {})) {
    if (!ovRec?.profile) continue;
    const { profile: cleaned, changed } = reconcileProfileEntitlements(ovRec.profile, explicitDeletedSet);
    if (changed) {
      cleaned.updatedAt = nowIso;
      if (ovRec.profile.membershipUpdatedAt) {
        cleaned.membershipUpdatedAt = ovRec.profile.membershipUpdatedAt;
      }
      overlay.users[uid] = { ...ovRec, profile: cleaned };
      overlayDirty = true;
    }
  }

  // 3. Prune deleted lessons from userProgress.completedLessonIds (preserve story IDs!)
  const pruneCompleted = (ids: string[] | undefined): { next: string[]; changed: boolean } => {
    const orig = Array.isArray(ids) ? ids : [];
    const next = orig.filter((id) => {
      const key = normalizeLessonIdKey(id);
      if (!key) return false;
      if (explicitDeletedSet.has(key)) return false;
      if (
        validLessonIdsLoaded &&
        validLessonIdMap.size > 0 &&
        validStoryIdSet &&
        validStoryIdSet.size > 0 &&
        !validLessonIdMap.has(key) &&
        !validStoryIdSet.has(key)
      ) {
        return false;
      }
      return true;
    });
    return { next, changed: !arraysEqualStr(next, orig) };
  };

  for (const [uid, prog] of Object.entries(dataset.progress || {})) {
    if (!prog) continue;
    const { next, changed } = pruneCompleted(prog.completedLessonIds);
    if (changed) {
      const updated = { ...prog, completedLessonIds: next, updatedAt: nowIso };
      dataset.progress[uid] = updated;
      overlay.progress[uid] = updated;
      overlayDirty = true;
      datasetDirty = true;
    }
  }
  for (const [uid, prog] of Object.entries(overlay.progress || {})) {
    if (!prog) continue;
    const { next, changed } = pruneCompleted(prog.completedLessonIds);
    if (changed) {
      overlay.progress[uid] = { ...prog, completedLessonIds: next, updatedAt: nowIso };
      overlayDirty = true;
    }
  }

  // 4. Mark pending lesson-specific requests for deleted lessons as rejected
  const checkReqDeleted = (req: SubscriptionRequest | undefined): SubscriptionRequest | null => {
    if (!req || req.status !== 'pending') return null;
    if (req.planType !== 'per_lesson' && req.planType !== 'practice_lesson') return null;
    const key = normalizeLessonIdKey(req.lessonId);
    if (!key) return null;
    if (explicitDeletedSet.has(key) || (validLessonIdsLoaded && !validLessonIdMap.has(key))) {
      return {
        ...req,
        status: 'rejected',
        adminNote: 'Lesson removed from curriculum',
        updatedAt: nowIso
      };
    }
    return null;
  };

  for (const [reqId, req] of Object.entries(dataset.requests || {})) {
    const updatedReq = checkReqDeleted(req);
    if (updatedReq) {
      dataset.requests[reqId] = updatedReq;
      overlay.requests[reqId] = updatedReq;
      overlayDirty = true;
      datasetDirty = true;
    }
  }
  for (const [reqId, req] of Object.entries(overlay.requests || {})) {
    const updatedReq = checkReqDeleted(req);
    if (updatedReq) {
      overlay.requests[reqId] = updatedReq;
      overlayDirty = true;
    }
  }

  cleanLocalLessonArtifacts(explicitDeletedSet);

  if (overlayDirty) {
    writeOverlayStore(overlay);
  }

  return { dataset, changed: datasetDirty || overlayDirty };
}

function updateActiveLessonsRegistry(
  lessonsOrIds: unknown[],
  options?: { allowEmpty?: boolean; explicitDeletedIds?: string[]; exercises?: Array<{ lessonId?: string }>; updatedAt?: string }
): boolean {
  if (!Array.isArray(lessonsOrIds)) return false;
  if (lessonsOrIds.length === 0 && !options?.allowEmpty) {
    if (options?.explicitDeletedIds?.length) {
      const merged = getMergedDataset();
      const { changed } = reconcileDatasetWithLessons(merged, options.explicitDeletedIds);
      if (changed) {
        syncMemoryFromDataset(merged);
        emitState();
      }
      return changed;
    }
    return false;
  }

  const prevKeys = validLessonIdsLoaded ? new Set(validLessonIdMap.keys()) : new Set<string>();
  const nextIdMap = new Map<string, string>();
  const nextTitleMap = new Map<string, string>();
  const nextCourseMap = new Map<string, string>();
  const fallbackUpdatedAt = String(options?.updatedAt || '').trim();
  const overlayRef = readOverlayStore();
  let overlayCatPruned = false;

  for (const entry of lessonsOrIds) {
    if (typeof entry === 'string') {
      const rawId = entry.trim();
      const key = normalizeLessonIdKey(rawId);
      if (key) nextIdMap.set(key, rawId);
    } else if (entry && typeof entry === 'object') {
      const obj = entry as {
        id?: string;
        lessonId?: string;
        title?: string;
        course?: string;
        category?: string;
        audience?: string;
        accessType?: string;
        access_type?: string;
        price?: unknown;
        practicePrice?: unknown;
        practice_price?: unknown;
        showInLessonPage?: unknown;
        show_in_lesson_page?: unknown;
        updatedAt?: string;
        updated_at?: string;
      };
      const rawId = String(obj.id || obj.lessonId || '').trim();
      const key = normalizeLessonIdKey(rawId);
      if (key) {
        nextIdMap.set(key, rawId);
        if (obj.title) {
          nextTitleMap.set(key, String(obj.title).trim());
        }
        const cName = getLessonCourseName(obj);
        if (cName) {
          nextCourseMap.set(key, cName);
        }
        const cleanId = sanitizeDocId(rawId);
        const rawShow = obj.showInLessonPage ?? obj.show_in_lesson_page;
        const hasShowProp = rawShow !== undefined;
        const parsedShow =
          rawShow === undefined || rawShow === null || String(rawShow).trim() === ''
            ? true
            : normalizeBool(rawShow, true);
        const hasPricingProps =
          hasShowProp ||
          obj.accessType !== undefined ||
          obj.access_type !== undefined ||
          obj.price !== undefined ||
          obj.practicePrice !== undefined ||
          obj.practice_price !== undefined;
        if (cleanId && hasPricingProps) {
          const rawAccess = String(obj.accessType || obj.access_type || '').trim().toLowerCase();
          const accessType: 'free' | 'paid' = rawAccess === 'free' ? 'free' : 'paid';
          const pNum = Number(String(obj.price ?? '').replace(/,/g, '').trim());
          const pracRaw = obj.practicePrice ?? obj.practice_price;
          const pracNum = Number(String(pracRaw ?? '').replace(/,/g, '').trim());
          const itemUpdatedAt = String(obj.updatedAt || obj.updated_at || fallbackUpdatedAt || '');
          const existingCat = baseWorkbookStore.lessonCatalog[cleanId];
          const itemMs = parseIsoTimestamp(itemUpdatedAt);
          const existMs = parseIsoTimestamp(existingCat?.updatedAt);
          if (!existingCat || (itemMs > 0 && itemMs >= existMs)) {
            const nextEntry: LessonCatalogItem = {
              lessonId: cleanId,
              title: String(obj.title || existingCat?.title || cleanId).trim(),
              course: cName || existingCat?.course || 'HSK 2',
              audience: String(obj.audience || existingCat?.audience || '').toLowerCase() === 'kids' ? 'Kids' : 'Adult',
              accessType,
              price: accessType === 'free' ? 0 : Number.isFinite(pNum) && pNum > 0 ? Math.round(pNum) : getDefaultLessonPrice(),
              practicePrice: accessType === 'free' ? 0 : Number.isFinite(pracNum) && pracNum >= 0 ? Math.round(pracNum) : 0,
              showInLessonPage: hasShowProp ? parsedShow : existingCat?.showInLessonPage ?? true,
              updatedBy: existingCat?.updatedBy || '',
              updatedAt: itemUpdatedAt || existingCat?.updatedAt || ''
            };
            baseWorkbookStore.lessonCatalog[cleanId] = nextEntry;
            const stateCat = state.lessonCatalog[cleanId];
            const stateMs = parseIsoTimestamp(stateCat?.updatedAt);
            if (!stateCat || (itemMs > 0 && itemMs >= stateMs)) {
              state.lessonCatalog[cleanId] = { ...nextEntry };
            }
            const ovCat = overlayRef.lessonCatalog?.[cleanId];
            if (ovCat && itemMs > 0 && itemMs >= parseIsoTimestamp(ovCat.updatedAt)) {
              delete overlayRef.lessonCatalog[cleanId];
              overlayCatPruned = true;
            }
          }
        }
      }
    }
  }
  if (overlayCatPruned) {
    writeOverlayStore(overlayRef);
  }

  const newlyMissing: string[] = [...(options?.explicitDeletedIds || [])];
  if (validLessonIdsLoaded) {
    for (const oldKey of prevKeys) {
      if (!nextIdMap.has(oldKey)) {
        newlyMissing.push(oldKey);
      }
    }
  }

  validLessonIdMap.clear();
  for (const [k, v] of nextIdMap.entries()) validLessonIdMap.set(k, v);
  validLessonTitleMap.clear();
  for (const [k, v] of nextTitleMap.entries()) validLessonTitleMap.set(k, v);
  validLessonCourseMap.clear();
  for (const [k, v] of nextCourseMap.entries()) validLessonCourseMap.set(k, v);
  validLessonIdsLoaded = true;

  if (Array.isArray(options?.exercises)) {
    validLessonExerciseMap.clear();
    validCourseExerciseMap.clear();
    for (const ex of options.exercises) {
      const key = normalizeLessonIdKey(ex?.lessonId || '');
      if (!key) continue;
      validLessonExerciseMap.set(key, (validLessonExerciseMap.get(key) || 0) + 1);
      const cName = validLessonCourseMap.get(key) || state.lessonCatalog[key]?.course || '';
      const cSlug = courseSlug(normalizeCourseName(cName));
      if (cSlug) {
        validCourseExerciseMap.set(cSlug, (validCourseExerciseMap.get(cSlug) || 0) + 1);
      }
    }
    validExercisesLoaded = true;
  }

  const merged = getMergedDataset();
  const { changed } = reconcileDatasetWithLessons(merged, newlyMissing);
  if (changed) {
    syncMemoryFromDataset(merged);
    emitState();
  }
  return changed;
}

async function resolveActiveCurriculumForHydration(): Promise<void> {
  const lb = typeof window !== 'undefined' ? (window as any).LinguaBackend : null;
  const hasBackend = lb && typeof lb.hasBackend === 'function' ? lb.hasBackend() : false;
  let loadedLessons: unknown[] | null = null;
  let loadedExercises: Array<{ lessonId?: string }> | undefined = undefined;
  let loadedUpdatedAt = '';
  let authoritativeEmptyAllowed = false;

  // Fetch story IDs lightly in parallel (D1 with Excel/JSON fallback) so completedLessonIds keeps valid Story IDs
  const storiesPromise = (async () => {
    try {
      let sLessons: Array<{ id?: string }> | null = null;
      if (hasBackend) {
        const sD1 = await backendApiFetch(`/api/database/bundle?domain=stories&t=${Date.now()}`, { method: 'GET' }, { retries: 1, timeoutMs: 6500 }).catch(() => null);
        if (sD1?.ok && Array.isArray(sD1.data?.sheets?.Lessons)) {
          sLessons = sD1.data.sheets.Lessons;
        }
      }
      if (!sLessons) {
        const sRes = await fetch(`data/stories.json?t=${Date.now()}`, { cache: 'no-store' });
        if (sRes.ok) {
          const sJson = (await sRes.json().catch(() => null)) as { sheets?: { Lessons?: Array<{ id?: string }> } } | null;
          if (Array.isArray(sJson?.sheets?.Lessons)) {
            sLessons = sJson.sheets.Lessons;
          }
        }
      }
      if (Array.isArray(sLessons)) {
        validStoryIdSet = new Set(
          sLessons.map((s) => normalizeLessonIdKey(s?.id)).filter(Boolean)
        );
      }
    } catch {
      // ignore story preload error
    }
  })();

  // 1. Live D1 / Express backend lessons bundle when backend exists (auto-retry transient errors)
  if (hasBackend) {
    try {
      const apiRes = await backendApiFetch(
        `/api/database/bundle?domain=lessons&t=${Date.now()}`,
        { method: 'GET' },
        { retries: 2, timeoutMs: 8000 }
      );
      if (apiRes.ok && apiRes.data?.success && Array.isArray(apiRes.data?.sheets?.Lessons)) {
        loadedLessons = apiRes.data.sheets.Lessons;
        if (Array.isArray(apiRes.data?.sheets?.Exercises)) loadedExercises = apiRes.data.sheets.Exercises;
        loadedUpdatedAt = String(apiRes.data?.updatedAt || '').trim();
        authoritativeEmptyAllowed = true;
      }
    } catch {
      // fall through to Excel / JSON fallback
    }
  }

  // 2. Pending or static local draft if no live server data
  if (!loadedLessons) {
    try {
      const draftRaw = localStorage.getItem('linguapath_cms_lessons_v3') || localStorage.getItem('linguapath_cms_lessons_v2');
      if (draftRaw) {
        const draft = JSON.parse(draftRaw) as {
          sheets?: { Lessons?: unknown[]; Exercises?: Array<{ lessonId?: string }> };
          pendingSync?: boolean;
          updatedAt?: string;
        };
        if (Array.isArray(draft?.sheets?.Lessons) && (!hasBackend || draft?.pendingSync)) {
          loadedLessons = draft.sheets.Lessons;
          if (Array.isArray(draft?.sheets?.Exercises)) loadedExercises = draft.sheets.Exercises;
          loadedUpdatedAt = String(draft?.updatedAt || '').trim();
          authoritativeEmptyAllowed = true;
        }
      }
    } catch {
      // ignore
    }
  }

  // 3. Express /api/lessons-data or static data/lessons.json
  if (!loadedLessons) {
    try {
      const res = await fetch(`data/lessons.json?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as {
          updatedAt?: string;
          sheets?: { Lessons?: unknown[]; Exercises?: Array<{ lessonId?: string }> };
        } | null;
        if (Array.isArray(data?.sheets?.Lessons)) {
          loadedLessons = data.sheets.Lessons;
          if (Array.isArray(data?.sheets?.Exercises)) loadedExercises = data.sheets.Exercises;
          loadedUpdatedAt = String(data?.updatedAt || '').trim();
          authoritativeEmptyAllowed = true;
        }
      }
    } catch {
      // ignore
    }
  }

  // 4. Fallback to data/lessons.xlsx if SheetJS is present
  if (!loadedLessons) {
    try {
      const xlsx = getXlsxGlobal();
      if (xlsx) {
        const res = await fetch(`data/lessons.xlsx?t=${Date.now()}`, { cache: 'no-store' });
        if (res.ok) {
          const buf = await res.arrayBuffer();
          const wb = xlsx.read(buf, { type: 'array' });
          const sheetName = wb.SheetNames.find((n) => n.toLowerCase() === 'lessons');
          if (sheetName) {
            loadedLessons = xlsx.utils.sheet_to_json(wb.Sheets[sheetName], { defval: '' });
            const exSheetName = wb.SheetNames.find((n) => n.toLowerCase() === 'exercises');
            if (exSheetName) {
              loadedExercises = xlsx.utils.sheet_to_json(wb.Sheets[exSheetName], { defval: '' });
            }
            authoritativeEmptyAllowed = true;
          }
        }
      }
    } catch {
      // ignore
    }
  }

  await storiesPromise;

  if (loadedLessons && (loadedLessons.length > 0 || authoritativeEmptyAllowed)) {
    updateActiveLessonsRegistry(loadedLessons, {
      allowEmpty: authoritativeEmptyAllowed,
      exercises: loadedExercises,
      updatedAt: loadedUpdatedAt
    });
  }
}

function mergeIncomingAllUsersWithOverlay(incomingUsers: UserProfile[]): UserProfile[] {
  const overlay = readOverlayStore();
  const overlayEntries = Object.entries(overlay.users || {});
  const byUidOrEmail = new Map<string, UserProfile>();
  const matchedOverlayKeys = new Set<string>();

  const normalizeIncoming = (u: UserProfile): UserProfile => {
    const uLife = evaluateMembershipLifecycle(u.membershipStatus, u.membershipExpiresAt);
    const earliestReg = pickEarliestRegistrationIso(u.registeredAt, u.createdAt);
    return {
      ...u,
      role: normalizeUserRole(u.role, u.email),
      accountStatus: normalizeAccountStatus(u.accountStatus, u.email),
      membershipStatus: uLife.status,
      daysUntilExpiry: uLife.daysRemaining,
      membershipPlan: normalizePlan(u.membershipPlan),
      createdAt: earliestReg || u.createdAt || '',
      ...(earliestReg ? { registeredAt: earliestReg } : {})
    };
  };

  for (const rawU of incomingUsers) {
    if (!rawU?.uid || !rawU?.email) continue;
    const normU = normalizeIncoming(rawU);
    const emailLower = String(normU.email || '').trim().toLowerCase();
    const ovMatchEntry = overlayEntries.find(
      ([k, rec]) =>
        k === normU.uid ||
        rec?.profile?.uid === normU.uid ||
        (emailLower && String(rec?.profile?.email || '').trim().toLowerCase() === emailLower)
    );
    if (ovMatchEntry && ovMatchEntry[1]?.profile) {
      matchedOverlayKeys.add(ovMatchEntry[0]);
      const ovRec = ovMatchEntry[1];
      const merged = mergeProfilesEntitlementSafe(
        normU,
        ovRec.profile,
        Boolean(ovRec._adminEditedLocal),
        Boolean(ovRec._pendingGithubSync)
      );
      byUidOrEmail.set(merged.uid || normU.uid, merged);
    } else {
      byUidOrEmail.set(normU.uid, normU);
    }
  }

  for (const [k, ovRec] of overlayEntries) {
    if (matchedOverlayKeys.has(k) || !ovRec?.profile?.uid || !ovRec?.profile?.email) continue;
    byUidOrEmail.set(ovRec.profile.uid, normalizeIncoming(ovRec.profile));
  }

  return Array.from(byUidOrEmail.values());
}

function syncBaseWorkbookFromServerPayload(data: Record<string, unknown>): void {
  if (!data || typeof data !== 'object') return;
  if (Array.isArray(data.allUsers)) {
    const nextUsers: Record<string, ExcelUserRecord> = {};
    for (const rawU of data.allUsers as UserProfile[]) {
      if (!rawU?.uid || !rawU?.email) continue;
      const existing =
        baseWorkbookStore.users[rawU.uid] ||
        Object.values(baseWorkbookStore.users).find(
          (b) => b?.profile?.email && b.profile.email.toLowerCase() === String(rawU.email).trim().toLowerCase()
        );
      const prevHash = existing?.passwordHash || '';
      const chosenProf = existing?.profile
        ? mergeProfilesEntitlementSafe(rawU, existing.profile, false, false)
        : (() => {
            const earliestReg = pickEarliestRegistrationIso(rawU.registeredAt, rawU.createdAt);
            return {
              ...rawU,
              createdAt: earliestReg || rawU.createdAt || '',
              ...(earliestReg ? { registeredAt: earliestReg } : {})
            };
          })();
      nextUsers[rawU.uid] = { profile: chosenProf, passwordHash: prevHash };
    }
    baseWorkbookStore.users = nextUsers;
    baseWorkbookStore.loaded = true;
    baseWorkbookStore.lastLoadedAt = new Date().toISOString();
    if (data.deletedUsers && typeof data.deletedUsers === 'object') {
      baseWorkbookStore.deletedUsers = { ...(data.deletedUsers as Record<string, DeletedUserEntry>) };
    }
    // Auto-heal stale local browser tombstones for accounts that STILL actively exist in the authoritative server DB
    // so a previously failed delete can never hide a live database user from the Admin Portal.
    try {
      const liveUids = new Set<string>();
      const liveEmails = new Set<string>();
      for (const rawU of data.allUsers as UserProfile[]) {
        if (rawU?.uid) liveUids.add(String(rawU.uid).trim());
        if (rawU?.email) liveEmails.add(String(rawU.email).trim().toLowerCase());
      }
      const ovHeal = readOverlayStore();
      let ovHealed = false;
      if (ovHeal.deletedUsers && typeof ovHeal.deletedUsers === 'object') {
        for (const dk of Object.keys(ovHeal.deletedUsers)) {
          const dv = ovHeal.deletedUsers[dk];
          const dkLower = String(dk || '').trim().toLowerCase();
          const dvEmail = String(dv?.email || '').trim().toLowerCase();
          const dvUid = String(dv?.uid || '').trim();
          if (liveUids.has(dk) || liveUids.has(dvUid) || liveEmails.has(dkLower) || (dvEmail && liveEmails.has(dvEmail))) {
            delete ovHeal.deletedUsers[dk];
            ovHealed = true;
          }
        }
      }
      if (ovHealed) {
        writeOverlayStore(ovHeal);
      }
      if (baseWorkbookStore.deletedUsers && typeof baseWorkbookStore.deletedUsers === 'object') {
        for (const dk of Object.keys(baseWorkbookStore.deletedUsers)) {
          const dv = baseWorkbookStore.deletedUsers[dk];
          const dkLower = String(dk || '').trim().toLowerCase();
          const dvEmail = String(dv?.email || '').trim().toLowerCase();
          const dvUid = String(dv?.uid || '').trim();
          if (liveUids.has(dk) || liveUids.has(dvUid) || liveEmails.has(dkLower) || (dvEmail && liveEmails.has(dvEmail))) {
            delete baseWorkbookStore.deletedUsers[dk];
          }
        }
      }
    } catch {}
  } else if (data.profile && typeof data.profile === 'object') {
    const prof = data.profile as UserProfile;
    if (prof.uid && prof.email) {
      const profEmailLower = String(prof.email).trim().toLowerCase();
      // Remove any stale alternate-UID entries with the same email (e.g. after delete + re-register)
      for (const [k, rec] of Object.entries(baseWorkbookStore.users)) {
        if (k !== prof.uid && rec?.profile?.email && rec.profile.email.trim().toLowerCase() === profEmailLower) {
          delete baseWorkbookStore.users[k];
          delete baseWorkbookStore.progress[k];
        }
      }
      if (baseWorkbookStore.deletedUsers) {
        delete baseWorkbookStore.deletedUsers[prof.uid];
        delete baseWorkbookStore.deletedUsers[profEmailLower];
        for (const [dk, dv] of Object.entries(baseWorkbookStore.deletedUsers)) {
          if (dv?.uid === prof.uid || (dv?.email && dv.email.toLowerCase() === profEmailLower)) {
            delete baseWorkbookStore.deletedUsers[dk];
          }
        }
      }
      const existing = baseWorkbookStore.users[prof.uid];
      const prevHash = existing?.passwordHash || '';
      const chosenProf = existing?.profile
        ? mergeProfilesEntitlementSafe(prof, existing.profile, false, false)
        : (() => {
            const earliestReg = pickEarliestRegistrationIso(prof.registeredAt, prof.createdAt);
            return {
              ...prof,
              createdAt: earliestReg || prof.createdAt || '',
              ...(earliestReg ? { registeredAt: earliestReg } : {})
            };
          })();
      baseWorkbookStore.users[prof.uid] = { profile: chosenProf, passwordHash: prevHash };
      baseWorkbookStore.loaded = true;
    }
  }
  if (Array.isArray(data.allRequests)) {
    const nextReqs: Record<string, SubscriptionRequest> = {};
    for (const r of data.allRequests as SubscriptionRequest[]) {
      if (r?.requestId) nextReqs[r.requestId] = { ...r };
    }
    baseWorkbookStore.requests = nextReqs;
  }
  if (data.lessonCatalog && typeof data.lessonCatalog === 'object') {
    const entries = Array.isArray(data.lessonCatalog)
      ? (data.lessonCatalog as LessonCatalogItem[])
      : Object.values(data.lessonCatalog as Record<string, LessonCatalogItem>);
    for (const c of entries) {
      if (!c || typeof c !== 'object') continue;
      const cid = sanitizeDocId(String(c.lessonId || (c as any).id || ''));
      if (!cid) continue;
      const existing = baseWorkbookStore.lessonCatalog[cid];
      if (!existing || parseIsoTimestamp(c.updatedAt) >= parseIsoTimestamp(existing.updatedAt)) {
        baseWorkbookStore.lessonCatalog[cid] = { ...c, lessonId: cid };
      }
    }
  }
}

function applyAdminMutationPayload(data: Record<string, unknown>): void {
  const activeUid = String(state.user?.uid || state.profile?.uid || '').trim();
  const incomingObj = (data.profile && typeof data.profile === 'object'
    ? data.profile
    : data.user && typeof data.user === 'object'
    ? data.user
    : null) as UserProfile | null;
  if (activeUid && incomingObj?.uid && String(incomingObj.uid) === activeUid) {
    const pEmail = String(incomingObj.email || state.user?.email || '').trim().toLowerCase();
    const pAccStatus = normalizeAccountStatus(incomingObj.accountStatus, pEmail);
    const pLife = evaluateMembershipLifecycle(incomingObj.membershipStatus, incomingObj.membershipExpiresAt);
    const earliestReg = pickEarliestRegistrationIso(
      state.profile?.registeredAt,
      state.profile?.createdAt,
      incomingObj.registeredAt,
      incomingObj.createdAt
    );
    if (incomingObj.membershipStatus !== undefined || incomingObj.role !== undefined || incomingObj.username !== undefined) {
      state.profile = {
        ...(state.profile || ({} as UserProfile)),
        ...incomingObj,
        role: normalizeUserRole(incomingObj.role, pEmail),
        accountStatus: pAccStatus,
        membershipStatus: pLife.status,
        daysUntilExpiry: pLife.daysRemaining,
        createdAt: earliestReg || state.profile?.createdAt || incomingObj.createdAt || '',
        ...(earliestReg ? { registeredAt: earliestReg } : {})
      };
      if (state.user) {
        state.user.displayName = state.profile.username;
        state.user.role = state.profile.role;
        state.user.accountStatus = pAccStatus;
      }
    }
  }
  if (data.lessonCatalog && typeof data.lessonCatalog === 'object') {
    const entries = Array.isArray(data.lessonCatalog)
      ? (data.lessonCatalog as LessonCatalogItem[])
      : Object.values(data.lessonCatalog as Record<string, LessonCatalogItem>);
    const nextMap: Record<string, LessonCatalogItem> = { ...(state.lessonCatalog || {}) };
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const cid = sanitizeDocId(String(item.lessonId || (item as any).id || ''));
      if (!cid) continue;
      const existing = nextMap[cid];
      if (!existing || parseIsoTimestamp(item.updatedAt) >= parseIsoTimestamp(existing.updatedAt)) {
        nextMap[cid] = { ...item, lessonId: cid };
      }
    }
    state.lessonCatalog = nextMap;
  }
  if (typeof data.adminClaimed === 'boolean') {
    state.adminClaimed = data.adminClaimed;
  }
  if (getComputedAdmin()) {
    if (Array.isArray(data.allRequests)) {
      const overlay = readOverlayStore();
      const cancelledMap = overlay.cancelledRequestIds || {};
      const allMap = new Map<string, SubscriptionRequest>();
      for (const r of data.allRequests as SubscriptionRequest[]) {
        if (r?.requestId && !cancelledMap[r.requestId]) allMap.set(r.requestId, r);
      }
      for (const r of Object.values(overlay.requests || {})) {
        if (r?.requestId && (r as any)._pendingServerSync && !cancelledMap[r.requestId] && !allMap.has(r.requestId)) {
          allMap.set(r.requestId, r);
        }
      }
      state.allRequests = Array.from(allMap.values()).sort(
        (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
      );
    }
    if (Array.isArray(data.allUsers)) {
      state.allUsers = mergeIncomingAllUsersWithOverlay(data.allUsers as UserProfile[]);
    }
  }
  state.isAdmin = getComputedAdmin();
  state.isTeacher = getComputedTeacher();
  state.lastError = null;
  if (state.profile?.uid) {
    saveSessionCache();
  }
}

function applySessionPayload(
  data: Record<string, unknown>,
  options?: { forceReplaceSession?: boolean }
): void {
  if (explicitLoggedOutFlag) return;
  const activeUid = String(state.user?.uid || state.profile?.uid || '').trim();
  const incomingUserUid =
    data.user && typeof data.user === 'object' ? String((data.user as { uid?: unknown }).uid || '').trim() : '';
  if (
    !options?.forceReplaceSession &&
    activeUid &&
    incomingUserUid &&
    incomingUserUid !== activeUid &&
    (Array.isArray(data.allUsers) || Array.isArray(data.allRequests))
  ) {
    applyAdminMutationPayload(data);
    return;
  }
  if (options?.forceReplaceSession && activeUid && incomingUserUid && incomingUserUid !== activeUid) {
    state.allUsers = [];
    state.allRequests = [];
    state.myRequests = [];
    state.userProgress = null;
  }
  if (data.user && typeof data.user === 'object') {
    const rawUser = data.user as AuthUserSummary;
    const uEmail = String(rawUser.email || '').trim().toLowerCase();
    state.user = {
      ...rawUser,
      role: normalizeUserRole(rawUser.role, uEmail),
      accountStatus: normalizeAccountStatus(rawUser.accountStatus, uEmail)
    };
  }
  if (data.profile && typeof data.profile === 'object') {
    const incomingProf = data.profile as UserProfile;
    const incomingEmailLower = String(incomingProf.email || state.user?.email || '').trim().toLowerCase();
    const overlay = readOverlayStore();
    const pendingUserRec =
      overlay.users[incomingProf.uid] ||
      Object.values(overlay.users || {}).find(
        (u) => incomingEmailLower && String(u?.profile?.email || '').trim().toLowerCase() === incomingEmailLower
      );
    const prevSameUserProfile =
      !options?.forceReplaceSession &&
      state.profile &&
      (state.profile.uid === incomingProf.uid ||
        (incomingEmailLower && String(state.profile.email || '').trim().toLowerCase() === incomingEmailLower))
        ? state.profile
        : null;
    let mergedProf = incomingProf;
    if (pendingUserRec?.profile) {
      mergedProf = mergeProfilesEntitlementSafe(
        mergedProf,
        pendingUserRec.profile,
        Boolean(pendingUserRec._adminEditedLocal),
        Boolean(pendingUserRec._pendingGithubSync)
      );
      if (
        pendingUserRec._pendingProfileSync &&
        parseIsoTimestamp(pendingUserRec.profile.updatedAt) >= parseIsoTimestamp(incomingProf.updatedAt)
      ) {
        mergedProf = {
          ...mergedProf,
          username: pendingUserRec.profile.username,
          phoneNumber: pendingUserRec.profile.phoneNumber,
          dob: pendingUserRec.profile.dob
        };
      }
    }
    if (prevSameUserProfile) {
      mergedProf = mergeProfilesEntitlementSafe(mergedProf, prevSameUserProfile, false, false);
    }
    const pEmail = String(mergedProf.email || state.user?.email || '').trim().toLowerCase();
    const pAccStatus = normalizeAccountStatus(mergedProf.accountStatus ?? state.user?.accountStatus, pEmail);
    if (pAccStatus === 'inactive') {
      void forceSignOutDisabledAccount(ACCOUNT_DISABLED_MESSAGE);
      return;
    }
    const pLife = evaluateMembershipLifecycle(mergedProf.membershipStatus, mergedProf.membershipExpiresAt);
    const localCachedLs = readLocalLearningStateCache(mergedProf.uid);
    const earliestReg = pickEarliestRegistrationIso(
      prevSameUserProfile?.registeredAt,
      prevSameUserProfile?.createdAt,
      pendingUserRec?.profile?.registeredAt,
      pendingUserRec?.profile?.createdAt,
      mergedProf.registeredAt,
      mergedProf.createdAt,
      incomingProf.registeredAt,
      incomingProf.createdAt
    );
    const baseMergedLs = mergeLearningStateFields(
      mergeLearningStateFields(mergedProf, pendingUserRec?.profile),
      mergeLearningStateFields(prevSameUserProfile, localCachedLs)
    );
    state.profile = {
      ...mergedProf,
      ...baseMergedLs,
      role: normalizeUserRole(mergedProf.role, pEmail),
      accountStatus: pAccStatus,
      membershipStatus: pLife.status,
      daysUntilExpiry: pLife.daysRemaining,
      createdAt: earliestReg || mergedProf.createdAt || prevSameUserProfile?.createdAt || '',
      ...(earliestReg ? { registeredAt: earliestReg } : {})
    };
    writeLocalLearningStateCache(state.profile.uid, extractLearningStateFromSource(state.profile));
    if (state.user) {
      state.user.displayName = state.profile.username;
      state.user.role = state.profile.role;
      state.user.accountStatus = pAccStatus;
    }
  } else if (state.user && normalizeAccountStatus(state.user.accountStatus, state.user.email) === 'inactive') {
    void forceSignOutDisabledAccount(ACCOUNT_DISABLED_MESSAGE);
    return;
  }
  const targetProgressUid = state.user?.uid || '';
  if (targetProgressUid) {
    const ovProgress = readOverlayStore().progress?.[targetProgressUid] || null;
    const sameUserExisting =
      !options?.forceReplaceSession &&
      state.userProgress &&
      state.userProgress.uid === targetProgressUid
        ? state.userProgress
        : null;
    const incomingRaw =
      data.userProgress && typeof data.userProgress === 'object'
        ? (data.userProgress as Partial<UserProgress>)
        : null;
    const picked = pickBestUserProgress(targetProgressUid, incomingRaw, sameUserExisting, ovProgress);
    state.userProgress = picked || createDefaultUserProgress(targetProgressUid);
  } else {
    state.userProgress = null;
  }
  if (Array.isArray(data.myRequests)) {
    const overlay = readOverlayStore();
    const cancelledMap = overlay.cancelledRequestIds || {};
    const myUid = String(state.user?.uid || state.profile?.uid || '');
    const myEmail = String(state.user?.email || state.profile?.email || '').trim().toLowerCase();
    const mergedMap = new Map<string, SubscriptionRequest>();
    let overlayCleaned = false;
    for (const r of data.myRequests as SubscriptionRequest[]) {
      if (!r?.requestId || cancelledMap[r.requestId]) continue;
      mergedMap.set(r.requestId, r);
      const ovCur = overlay.requests[r.requestId];
      const serverFinal = r.status === 'approved' || r.status === 'rejected';
      if (ovCur && serverFinal && ovCur.status === 'pending') {
        delete overlay.requests[r.requestId];
        overlayCleaned = true;
      }
      if (serverFinal && baseWorkbookStore.requests[r.requestId]?.status === 'pending') {
        baseWorkbookStore.requests[r.requestId] = { ...r };
      }
    }
    for (const r of Object.values(overlay.requests || {})) {
      if (!r?.requestId || cancelledMap[r.requestId]) continue;
      const belongsToMe =
        r.userId === myUid ||
        r.studentUid === myUid ||
        (myEmail && String(r.userEmail || '').toLowerCase() === myEmail);
      if (!belongsToMe) continue;
      const existing = mergedMap.get(r.requestId);
      if (!existing && (r as any)._pendingServerSync) {
        mergedMap.set(r.requestId, r);
      } else if (existing && (r.status === 'approved' || r.status === 'rejected') && existing.status === 'pending') {
        if (parseIsoTimestamp(r.updatedAt) >= parseIsoTimestamp(existing.updatedAt)) {
          mergedMap.set(r.requestId, r);
        }
      }
    }
    if (overlayCleaned) {
      writeOverlayStore(overlay);
    }
    state.myRequests = Array.from(mergedMap.values()).sort(
      (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
    );
    if (state.profile) {
      state.profile.pendingUnlockRequestsJson = buildPendingUnlockRequestsJsonForUser(state.myRequests);
    }
  }
  if (data.lessonCatalog && typeof data.lessonCatalog === 'object') {
    const entries = Array.isArray(data.lessonCatalog)
      ? (data.lessonCatalog as LessonCatalogItem[])
      : Object.values(data.lessonCatalog as Record<string, LessonCatalogItem>);
    const nextMap: Record<string, LessonCatalogItem> = { ...(state.lessonCatalog || {}) };
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const cid = sanitizeDocId(String(item.lessonId || (item as any).id || ''));
      if (!cid) continue;
      const existing = nextMap[cid];
      if (!existing || parseIsoTimestamp(item.updatedAt) >= parseIsoTimestamp(existing.updatedAt)) {
        nextMap[cid] = { ...item, lessonId: cid };
      }
    }
    state.lessonCatalog = nextMap;
  }
  if (typeof data.adminClaimed === 'boolean') {
    state.adminClaimed = data.adminClaimed;
  }
  if (getComputedAdmin()) {
    if (Array.isArray(data.allRequests)) {
      const overlay = readOverlayStore();
      const cancelledMap = overlay.cancelledRequestIds || {};
      const allMap = new Map<string, SubscriptionRequest>();
      for (const r of data.allRequests as SubscriptionRequest[]) {
        if (r?.requestId && !cancelledMap[r.requestId]) allMap.set(r.requestId, r);
      }
      for (const r of Object.values(overlay.requests || {})) {
        if (r?.requestId && (r as any)._pendingServerSync && !cancelledMap[r.requestId] && !allMap.has(r.requestId)) {
          allMap.set(r.requestId, r);
        }
      }
      state.allRequests = Array.from(allMap.values()).sort(
        (a, b) => parseIsoTimestamp(b.createdAt) - parseIsoTimestamp(a.createdAt)
      );
    }
    if (Array.isArray(data.allUsers)) {
      state.allUsers = mergeIncomingAllUsersWithOverlay(data.allUsers as UserProfile[]);
    }
    const nextProgressMap: Record<string, UserProgress> = { ...(state.allProgress || {}) };
    if (data.allProgress && typeof data.allProgress === 'object' && !Array.isArray(data.allProgress)) {
      for (const [pUid, pVal] of Object.entries(data.allProgress as Record<string, Partial<UserProgress>>)) {
        if (!pUid || !pVal) continue;
        const picked = pickBestUserProgress(pUid, pVal, nextProgressMap[pUid]);
        if (picked) nextProgressMap[pUid] = picked;
      }
    }
    if (Array.isArray(data.progress)) {
      for (const pVal of data.progress as Array<Partial<UserProgress>>) {
        const pUid = String(pVal?.uid || '').trim();
        if (!pUid) continue;
        const picked = pickBestUserProgress(pUid, pVal, nextProgressMap[pUid]);
        if (picked) nextProgressMap[pUid] = picked;
      }
    }
    state.allProgress = nextProgressMap;
  } else {
    state.allRequests = [];
    state.allUsers = [];
    state.allProgress = {};
  }
  if (data.rbac && typeof data.rbac === 'object') {
    state.rbac = data.rbac;
  }
  state.isAdmin = getComputedAdmin();
  state.isTeacher = getComputedTeacher();
  state.lastError = null;
  if (state.profile?.uid) {
    saveSessionCache();
  }
}

function clearAuthSession(): void {
  explicitLoggedOutFlag = true;
  authSessionEpoch += 1;
  progressMutationSeq += 1;
  stopActiveSessionWatcher();
  setSessionUid(null);
  setActiveSessionId(null);
  clearSessionCache();
  setTransientSessionCredentials(null, null);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('linguapath_local_session_uid');
      localStorage.removeItem('linguapath_session_profile_cache_v1');
      localStorage.removeItem('linguapath_api_token');
      localStorage.removeItem('linguapath_session_creds_v1');
      localStorage.removeItem(ACTIVE_SESSION_ID_KEY);
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('linguapath_local_session_uid');
      sessionStorage.removeItem('linguapath_session_profile_cache_v1');
      sessionStorage.removeItem('linguapath_api_token');
      sessionStorage.removeItem('linguapath_session_creds_v1');
      sessionStorage.removeItem(ACTIVE_SESSION_ID_KEY);
    }
    void idbPutAuthValue('sessionUid', null);
    void idbPutAuthValue('sessionCache', null);
    void idbPutAuthValue('apiToken', null);
  } catch {
    // ignore cleanup errors
  }
  state.user = null;
  state.profile = null;
  state.userProgress = null;
  state.isAdmin = false;
  state.isTeacher = false;
  state.myRequests = [];
  state.allRequests = [];
  state.allUsers = [];
  state.allProgress = {};
  state.rbac = null;
}

let activeSessionPollTimer: ReturnType<typeof setInterval> | null = null;
let activeSessionFirestoreUnsub: (() => void) | null = null;
let activeSessionWatchFbUid = '';
let sessionSupersededInProgress = false;
let sessionStatusCheckInFlight = false;

function stopActiveSessionWatcher(): void {
  if (activeSessionPollTimer) {
    clearInterval(activeSessionPollTimer);
    activeSessionPollTimer = null;
  }
  if (activeSessionFirestoreUnsub) {
    try {
      activeSessionFirestoreUnsub();
    } catch {}
    activeSessionFirestoreUnsub = null;
  }
  activeSessionWatchFbUid = '';
}

async function forceSignOutSessionSuperseded(rawSession?: Partial<ActiveSessionSummary> | null): Promise<void> {
  if (sessionSupersededInProgress) return;
  if (!state.user && !getApiToken() && !getSessionUid()) return;
  if (getComputedAdmin()) return;

  sessionSupersededInProgress = true;
  try {
    const info: ActiveSessionSummary = {
      deviceName: String(rawSession?.deviceName || 'Another device').trim().slice(0, 80) || 'Another device',
      browserName: String(rawSession?.browserName || 'Another browser').trim().slice(0, 80) || 'Another browser',
      loggedInAt: String(rawSession?.loggedInAt || new Date().toISOString()).trim().slice(0, 40)
    };
    setApiToken(null);
    clearAuthSession();
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(SESSION_KICKED_NOTICE_KEY, JSON.stringify(info));
      }
    } catch {}
    await signOut(firebaseAuth).catch(() => {});
    state.lastError = `Your account was signed in on ${info.browserName} (${info.deviceName}).`;
    state.ready = true;
    emitState();
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('lingua-session-superseded', { detail: info }));
    }
  } finally {
    setTimeout(() => {
      sessionSupersededInProgress = false;
    }, 1500);
  }
}

async function syncActiveSessionToFirestore(sessionRecord?: Partial<ActiveSessionSummary> | null): Promise<void> {
  if (pageUnloading || !state.user || getComputedAdmin()) return;
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !fbUser.uid) return;
  const reachable = await testFirestoreConnection().catch(() => false);
  if (!reachable || pageUnloading) return;

  const meta = getClientDeviceMeta();
  const sid = String(sessionRecord?.sessionId || getActiveSessionId() || `sess_${meta.deviceId}`);
  setActiveSessionId(sid);
  const loggedInAt = String(sessionRecord?.loggedInAt || new Date().toISOString()).slice(0, 40);
  const path = `activeSessions/${fbUser.uid}`;
  try {
    await setDoc(doc(firestoreDb, 'activeSessions', fbUser.uid), {
      uid: fbUser.uid,
      sessionId: sid,
      deviceId: meta.deviceId,
      deviceName: meta.deviceName.slice(0, 80),
      browserName: meta.browserName.slice(0, 80),
      loggedInAt,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/permission|insufficient/i.test(msg)) {
      try {
        handleFirestoreError(err, OperationType.WRITE, path);
      } catch {}
    }
  }
}

async function checkServerActiveSessionStatus(): Promise<void> {
  if (pageUnloading || sessionStatusCheckInFlight || sessionSupersededInProgress) return;
  if (!state.user || getComputedAdmin()) return;
  const { hasBackend } = getBackendBridge();
  const token = getApiToken();
  if (!hasBackend || !token) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

  sessionStatusCheckInFlight = true;
  try {
    const res = await backendApiFetch(
      '/api/auth/session-status',
      { method: 'GET' },
      { retries: 0, timeoutMs: 6000 }
    );
    if (res.status === 401 && res.data?.code === 'session-superseded') {
      await forceSignOutSessionSuperseded(res.data.activeSession || null);
    } else if (res.ok && res.data?.activeSession?.sessionId) {
      const serverSid = String(res.data.activeSession.sessionId || '').trim();
      const serverDeviceId = String(res.data.activeSession.deviceId || '').trim();
      const myDeviceId = getClientDeviceMeta().deviceId;
      if (serverDeviceId && serverDeviceId !== myDeviceId) {
        await forceSignOutSessionSuperseded(res.data.activeSession);
      } else if (serverSid) {
        setActiveSessionId(serverSid);
      }
    }
  } catch {
    // Ignore transient network errors during background heartbeat
  } finally {
    sessionStatusCheckInFlight = false;
  }
}

function attachFirestoreActiveSessionListener(): void {
  if (pageUnloading || !state.user || getComputedAdmin()) return;
  const fbUser = firebaseAuth.currentUser;
  if (!fbUser || !fbUser.uid) return;
  if (activeSessionFirestoreUnsub && activeSessionWatchFbUid === fbUser.uid) return;

  if (activeSessionFirestoreUnsub) {
    try {
      activeSessionFirestoreUnsub();
    } catch {}
    activeSessionFirestoreUnsub = null;
  }
  const targetUid = fbUser.uid;
  activeSessionWatchFbUid = targetUid;
  const docPath = `activeSessions/${targetUid}`;

  void testFirestoreConnection()
    .then((reachable) => {
      if (pageUnloading || !reachable || !state.user || getComputedAdmin()) return;
      if (firebaseAuth.currentUser?.uid !== targetUid) return;
      if (activeSessionFirestoreUnsub) return;

      activeSessionFirestoreUnsub = onSnapshot(
        doc(firestoreDb, 'activeSessions', targetUid),
        (snap) => {
          if (!snap.exists() || !state.user || getComputedAdmin() || pageUnloading) return;
          const data = snap.data() as Record<string, unknown>;
          const remoteDeviceId = String(data?.deviceId || '').trim();
          const remoteSessionId = String(data?.sessionId || '').trim();
          const myDeviceId = getClientDeviceMeta().deviceId;
          const mySessionId = getActiveSessionId();
          if (remoteDeviceId && remoteDeviceId !== myDeviceId && remoteSessionId && remoteSessionId !== mySessionId) {
            void forceSignOutSessionSuperseded({
              deviceName: String(data?.deviceName || 'Another device'),
              browserName: String(data?.browserName || 'Another browser'),
              loggedInAt: String(data?.loggedInAt || firestoreTimestampToIso(data?.updatedAt) || '')
            });
          }
        },
        (err) => {
          const msg = err instanceof Error ? err.message : String(err || '');
          if (/permission|insufficient/i.test(msg)) {
            try {
              handleFirestoreError(err, OperationType.GET, docPath);
            } catch {}
          }
        }
      );
    })
    .catch(() => {});
}

function startActiveSessionWatcher(): void {
  if (typeof window === 'undefined' || pageUnloading) return;
  if (!state.user || getComputedAdmin()) {
    stopActiveSessionWatcher();
    return;
  }
  if (!activeSessionPollTimer) {
    activeSessionPollTimer = setInterval(() => {
      void checkServerActiveSessionStatus();
    }, 12000);
  }
  attachFirestoreActiveSessionListener();
}

async function forceSignOutDisabledAccount(reasonMsg = ACCOUNT_DISABLED_MESSAGE): Promise<void> {
  const msg = String(reasonMsg || ACCOUNT_DISABLED_MESSAGE);
  setApiToken(null);
  clearAuthSession();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('linguapath_local_session_uid');
      localStorage.removeItem('linguapath_session_profile_cache_v1');
      localStorage.removeItem('linguapath_api_token');
      localStorage.removeItem('linguapath_session_creds_v1');
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('linguapath_local_session_uid');
      sessionStorage.removeItem('linguapath_session_profile_cache_v1');
      sessionStorage.removeItem('linguapath_api_token');
      sessionStorage.removeItem('linguapath_session_creds_v1');
    }
  } catch {}
  await signOut(firebaseAuth).catch(() => {});
  state.lastError = msg;
  state.ready = true;
  emitState();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lingua-account-disabled', { detail: { message: msg } }));
  }
}

async function clearAuthSessionIdb(): Promise<void> {
  await Promise.allSettled([
    idbPutAuthValue('sessionUid', null),
    idbPutAuthValue('sessionCache', null),
    idbPutAuthValue('apiToken', null)
  ]);
}

async function clearExpiredStudentSession(
  reasonMsg = 'Your sign-in session expired. Please sign in once to stay signed in for 30 days.'
): Promise<void> {
  if (getComputedAdmin()) {
    setApiToken(null);
    return;
  }
  const msg = String(reasonMsg || 'Your sign-in session expired. Please sign in once to stay signed in for 30 days.');
  authSessionEpoch += 1;
  explicitLoggedOutFlag = true;
  setTransientSessionCredentials(null, null);
  stopActiveSessionWatcher();
  setApiToken(null);
  clearAuthSession();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem('linguapath_local_session_uid');
      localStorage.removeItem('linguapath_session_profile_cache_v1');
      localStorage.removeItem('linguapath_api_token');
      localStorage.removeItem('linguapath_session_creds_v1');
    }
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('linguapath_local_session_uid');
      sessionStorage.removeItem('linguapath_session_profile_cache_v1');
      sessionStorage.removeItem('linguapath_api_token');
      sessionStorage.removeItem('linguapath_session_creds_v1');
    }
  } catch {}
  await clearAuthSessionIdb().catch(() => {});
  await signOut(firebaseAuth).catch(() => {});
  state.ready = true;
  emitState();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lingua-session-expired', { detail: { message: msg } }));
  }
}

function syncMemoryFromDataset(dataset: ExcelDataset, uidOverride?: string | null): void {
  state.lessonCatalog = dataset.lessonCatalog || {};
  state.adminClaimed = isAdminClaimedInDataset(dataset);
  if (explicitLoggedOutFlag) {
    state.user = null;
    state.profile = null;
    state.userProgress = null;
    state.isAdmin = false;
    state.isTeacher = false;
    state.myRequests = [];
    state.allRequests = [];
    state.allUsers = [];
    state.allProgress = {};
    return;
  }
  const cached = readSessionCache();
  const uid =
    uidOverride !== undefined
      ? uidOverride
      : getSessionUid() || cached?.profile?.uid || state.user?.uid || null;
  if (uid) {
    const rawUserEntry = dataset.users[uid];
    if (rawUserEntry?.profile && normalizeAccountStatus(rawUserEntry.profile.accountStatus, rawUserEntry.profile.email) === 'inactive') {
      void forceSignOutDisabledAccount(ACCOUNT_DISABLED_MESSAGE);
      return;
    }
    const payload = buildSessionPayload(dataset, uid);
    if (payload) {
      applySessionPayload(payload);
      return;
    }
  }
  // Never wipe an active or cached session on offline/partial dataset sync (match by UID or Email)
  if (cached?.profile?.uid && cached?.profile?.email && !explicitLoggedOutFlag) {
    if (normalizeAccountStatus(cached.profile.accountStatus, cached.profile.email) === 'inactive') {
      void forceSignOutDisabledAccount(ACCOUNT_DISABLED_MESSAGE);
      return;
    }
    if (!getSessionUid()) {
      setSessionUid(cached.profile.uid);
    }
    applySessionPayload({
      user: cached.user,
      profile: cached.profile,
      myRequests: cached.myRequests,
      userProgress: cached.userProgress,
      rbac: cached.rbac || null,
      lessonCatalog: dataset.lessonCatalog || {}
    });
    return;
  }
  if (state.user && state.profile && !explicitLoggedOutFlag) {
    if (normalizeAccountStatus(state.profile.accountStatus, state.profile.email) === 'inactive') {
      void forceSignOutDisabledAccount(ACCOUNT_DISABLED_MESSAGE);
      return;
    }
    saveSessionCache();
    return;
  }
  if (!uid && !cached) {
    clearAuthSession();
  }
}

async function recoverAuthFromMirrorsIfNeeded(): Promise<boolean> {
  if (explicitLoggedOutFlag) return false;
  const hasSyncUid = Boolean(getSessionUid());
  const hasSyncCache = Boolean(readSessionCache());
  const hasSyncToken = Boolean(getApiToken());
  if (state.user && state.profile && hasSyncUid && hasSyncCache && hasSyncToken) {
    return true;
  }
  try {
    const [idbUid, idbSnap, idbToken, idbUsers] = await Promise.all([
      idbGetAuthValue<string>('sessionUid'),
      idbGetAuthValue<CachedSessionSnapshot>('sessionCache'),
      idbGetAuthValue<string>('apiToken'),
      idbGetAuthValue<Record<string, ExcelUserRecord>>('overlayUsers')
    ]);
    if (explicitLoggedOutFlag) return false;

    const recoveredUid = String(idbUid || idbSnap?.profile?.uid || '').trim();
    if (!recoveredUid && !idbSnap?.profile?.email) return false;

    const ovCheck = readOverlayStore();
    if (isDeletedUserInDataset(ovCheck, recoveredUid, idbSnap?.profile?.email)) {
      clearAuthSession();
      void clearAuthSessionIdb();
      return false;
    }

    if (idbToken && !getApiToken()) {
      setApiToken(String(idbToken));
    }
    if (idbUsers && typeof idbUsers === 'object') {
      const ov = readOverlayStore();
      let ovChanged = false;
      for (const [k, rec] of Object.entries(idbUsers)) {
        if (!ov.users[k] && rec?.profile?.email) {
          if (isDeletedUserInDataset(ov, k, rec.profile.email)) continue;
          ov.users[k] = rec;
          ovChanged = true;
        }
      }
      if (ovChanged) {
        writeOverlayStore(ov);
      }
    }
    if (recoveredUid && !getSessionUid()) {
      setSessionUid(recoveredUid);
    }
    if (idbSnap?.profile?.uid && idbSnap?.profile?.email && !readSessionCache()) {
      safeLocalStorageSetItem(SESSION_CACHE_KEY, JSON.stringify(idbSnap));
      safeSessionStorageSet(SESSION_CACHE_KEY, JSON.stringify(idbSnap));
    }
    const dataset = getMergedDataset();
    const payload = recoveredUid ? buildSessionPayload(dataset, recoveredUid) : null;
    if (payload) {
      applySessionPayload(payload);
    } else if (idbSnap?.profile && idbSnap?.user) {
      applySessionPayload({
        user: idbSnap.user,
        profile: idbSnap.profile,
        myRequests: idbSnap.myRequests,
        userProgress: idbSnap.userProgress,
        rbac: idbSnap.rbac || null,
        lessonCatalog: dataset.lessonCatalog || {}
      });
    }
    if (state.user && state.profile) {
      state.ready = true;
      emitState();
      return true;
    }
  } catch {
    // ignore recovery failure
  }
  return false;
}

function syncSessionFromExternal(externalPayload: Record<string, unknown>, creds?: { email?: string; password?: string }): void {
  if (!externalPayload || typeof externalPayload !== 'object') return;
  const prof = (externalPayload.profile && typeof externalPayload.profile === 'object'
    ? externalPayload.profile
    : null) as UserProfile | null;
  const usr = (externalPayload.user && typeof externalPayload.user === 'object'
    ? externalPayload.user
    : null) as AuthUserSummary | null;
  const uid = String(usr?.uid || prof?.uid || '').trim();
  if (!uid) return;
  const prevUid = state.user?.uid || '';
  if (explicitLoggedOutFlag || prevUid !== uid) {
    authSessionEpoch += 1;
  }
  explicitLoggedOutFlag = false;
  if (typeof externalPayload.token === 'string' && externalPayload.token.trim()) {
    setApiToken(externalPayload.token.trim());
  }
  const extActiveSess = externalPayload.activeSession as { sessionId?: string } | null | undefined;
  if (extActiveSess?.sessionId) {
    setActiveSessionId(String(extActiveSess.sessionId));
  }
  if (creds?.email && creds?.password) {
    setTransientSessionCredentials(creds.email, creds.password);
  }
  setSessionUid(uid);
  const dataset = getMergedDataset();
  const localPayload = buildSessionPayload(dataset, uid);
  const ovProgress = readOverlayStore().progress?.[uid] || null;
  const bestProgress = pickBestUserProgress(
    uid,
    externalPayload.userProgress as Partial<UserProgress> | null | undefined,
    prevUid === uid ? state.userProgress : null,
    ovProgress,
    localPayload?.userProgress as Partial<UserProgress> | null | undefined
  );
  applySessionPayload(
    {
      ...(localPayload || {}),
      ...externalPayload,
      user: usr || localPayload?.user,
      profile: prof || localPayload?.profile,
      ...(bestProgress ? { userProgress: bestProgress } : {})
    },
    { forceReplaceSession: prevUid !== uid }
  );
  if (Array.isArray(externalPayload.allUsers) || prof) {
    syncBaseWorkbookFromServerPayload(externalPayload);
  }
  state.ready = true;
  emitState();
  if (creds?.email && creds?.password) {
    void ensureFirebaseAuthSession(creds.email, creds.password, prof?.username || usr?.displayName, 'login').catch(() => {});
  }
  if (getBackendBridge().hasBackend && getApiToken()) {
    void syncPendingLocalActionsToBackend().catch(() => {});
  }
  void refreshStudentAccessAndRequests({ force: false }).catch(() => {});
}

function ensureActiveSessionFromBridge(): boolean {
  if (explicitLoggedOutFlag) return false;
  if (state.user && state.profile) return true;
  const savedUid = getSessionUid();
  const cached = readSessionCache();
  const targetUid = savedUid || cached?.profile?.uid || state.user?.uid || '';
  if (targetUid) {
    const dataset = getMergedDataset();
    const payload = buildSessionPayload(dataset, targetUid);
    if (payload) {
      applySessionPayload(payload);
      return Boolean(state.user && state.profile);
    }
  }
  if (cached?.profile && cached?.user) {
    applySessionPayload({
      user: cached.user,
      profile: cached.profile,
      myRequests: cached.myRequests,
      userProgress: cached.userProgress,
      rbac: cached.rbac || null
    });
    return Boolean(state.user && state.profile);
  }
  return Boolean(state.user && state.profile);
}

async function ensureServerToken(options: { forceRefresh?: boolean } = {}): Promise<boolean> {
  if (explicitLoggedOutFlag) return false;
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) return false;
  const forceRefresh = Boolean(options.forceRefresh);
  const currentTok = getApiToken();
  if (!forceRefresh && currentTok) return true;
  if (pendingTokenRecoveryPromise) {
    return pendingTokenRecoveryPromise;
  }

  const startEpoch = authSessionEpoch;
  pendingTokenRecoveryPromise = (async () => {
    try {
      const idbTok = await idbGetAuthValue('apiToken').catch(() => null);
      if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch) return false;
      const cleanIdbTok = typeof idbTok === 'string' ? idbTok.trim() : '';
      if (cleanIdbTok && (!forceRefresh || cleanIdbTok !== currentTok)) {
        setApiToken(cleanIdbTok);
        return true;
      }

      const activeEmail = String(
        state.user?.email || state.profile?.email || transientSessionCreds?.email || ''
      )
        .trim()
        .toLowerCase();
      if (activeEmail) {
        await migrateOverlayAccountsToBackend(activeEmail).catch(() => false);
      }
      if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch) return false;

      const pw =
        transientSessionCreds && transientSessionCreds.email === activeEmail ? transientSessionCreds.password : '';

      if (activeEmail && pw) {
        const deviceMeta = getClientDeviceMeta();
        const res = await backendApiFetch(
          '/api/auth/login',
          {
            method: 'POST',
            body: JSON.stringify({
              email: activeEmail,
              password: pw,
              deviceId: deviceMeta.deviceId,
              deviceName: deviceMeta.deviceName,
              browserName: deviceMeta.browserName,
              forceTakeover: true
            })
          },
          { retries: 1, timeoutMs: 12000 }
        ).catch(() => null);
        if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch) return false;
        if (res?.ok && res.data?.success && res.data?.token) {
          setApiToken(String(res.data.token));
          if (res.data.user?.uid) setSessionUid(String(res.data.user.uid));
          if (res.data.activeSession?.sessionId) setActiveSessionId(String(res.data.activeSession.sessionId));
          applySessionPayload(res.data);
          syncBaseWorkbookFromServerPayload(res.data);
          emitState();
          return true;
        }
      }
    } catch {
      // Ignore silent recovery errors
    } finally {
      pendingTokenRecoveryPromise = null;
    }
    return !explicitLoggedOutFlag && Boolean(getApiToken()) && (!forceRefresh || getApiToken() !== currentTok);
  })();

  return pendingTokenRecoveryPromise;
}

async function reauthenticateWithPassword(
  password: string,
  emailHint?: string
): Promise<{ ok: boolean; error?: string }> {
  const rawPassword = String(password || '');
  if (!rawPassword) {
    throw new Error('Please enter your account password to continue.');
  }
  if (!ensureActiveSessionFromBridge() && !String(emailHint || '').trim()) {
    throw new Error('Please sign in first.');
  }
  const activeEmail = String(emailHint || state.profile?.email || state.user?.email || '').trim().toLowerCase();
  if (!activeEmail) {
    throw new Error('Could not find your account email. Please sign out and sign in again.');
  }
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Server connection is required to verify your session.');
  }
  await migrateOverlayAccountsToBackend(activeEmail).catch(() => false);
  const deviceMeta = getClientDeviceMeta();
  const res = await backendApiFetch(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({
        email: activeEmail,
        password: rawPassword,
        deviceId: deviceMeta.deviceId,
        deviceName: deviceMeta.deviceName,
        browserName: deviceMeta.browserName,
        forceTakeover: true
      })
    },
    { retries: 1, timeoutMs: 15000 }
  );
  if (res.ok && res.data?.success && res.data?.token) {
    explicitLoggedOutFlag = false;
    setTransientSessionCredentials(activeEmail, rawPassword);
    setApiToken(String(res.data.token));
    if (res.data.user?.uid) setSessionUid(String(res.data.user.uid));
    if (res.data.activeSession?.sessionId) setActiveSessionId(String(res.data.activeSession.sessionId));
    applySessionPayload(res.data);
    syncBaseWorkbookFromServerPayload(res.data);
    saveSessionCache();
    emitState();
    return { ok: true };
  }
  if (!res.isHtml && (res.status === 401 || res.status === 403)) {
    throw new Error(String(res.data?.error || 'Incorrect password. Please try again.'));
  }
  throw new Error(String(res.data?.error || 'Could not reach the sign-in server. Please check your connection and try again.'));
}

async function syncPendingLocalActionsToBackend(): Promise<void> {
  if (explicitLoggedOutFlag) return;
  if (pendingSyncPromise) return pendingSyncPromise;
  const { hasBackend } = getBackendBridge();
  if (!hasBackend || !getApiToken()) return;
  const startEpoch = authSessionEpoch;
  const startUid = String(state.user?.uid || state.profile?.uid || getSessionUid() || '').trim();

  pendingSyncPromise = (async () => {
    try {
      await migrateOverlayAccountsToBackend().catch(() => false);
      if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch) return;

      const activeUid = String(state.user?.uid || state.profile?.uid || getSessionUid() || '').trim();
      const overlay = readOverlayStore();
      let overlayChanged = false;

      // 1. Sync pending profile edits
      if (activeUid && overlay.users[activeUid]?._pendingProfileSync) {
        const p = overlay.users[activeUid].profile;
        const profRes = await backendApiFetch(
          '/api/auth/profile',
          {
            method: 'PUT',
            body: JSON.stringify({
              username: p.username,
              phoneNumber: p.phoneNumber || '',
              dob: p.dob || ''
            })
          },
          { retries: 0, timeoutMs: 8000 }
        ).catch(() => null);
        if (profRes?.ok && profRes.data?.success && profRes.data?.profile) {
          const serverProf = profRes.data.profile as UserProfile;
          const freshOv = readOverlayStore();
          const curOv = freshOv.users[activeUid];
          const nextProf = mergeProfilesEntitlementSafe(
            serverProf,
            state.profile && state.profile.uid === activeUid ? state.profile : p,
            Boolean(curOv?._adminEditedLocal),
            Boolean(curOv?._pendingGithubSync)
          );
          if (curOv) {
            freshOv.users[activeUid].profile = nextProf;
            delete freshOv.users[activeUid]._pendingProfileSync;
            writeOverlayStore(freshOv);
          }
          state.profile = nextProf;
          if (state.user) state.user.displayName = state.profile.username;
          syncBaseWorkbookFromServerPayload({ profile: state.profile });
          overlayChanged = true;
        }
      }

      // 1b. Sync pending learning state (current lesson, tab, video index, watched video map)
      if (activeUid && overlay.users[activeUid]?._pendingLearningStateSync) {
        const p = overlay.users[activeUid].profile;
        const ls = extractLearningStateFromSource(p);
        const lsRes = await backendApiFetch(
          '/api/auth/learning-state',
          {
            method: 'PUT',
            body: JSON.stringify({
              lastLessonId: ls.lastLessonId,
              lastLessonTab: ls.lastLessonTab,
              lastLessonVideoIndex: ls.lastLessonVideoIndex,
              videoProgressJson: ls.videoProgressJson,
              lessonProgressJson: ls.lessonProgressJson,
              lastLessonUpdatedAt: ls.lastLessonUpdatedAt || new Date().toISOString()
            })
          },
          { retries: 0, timeoutMs: 8000 }
        ).catch(() => null);
        if (lsRes?.ok && lsRes.data?.success && lsRes.data?.profile) {
          const serverProf = lsRes.data.profile as UserProfile;
          const freshOv = readOverlayStore();
          const curOv = freshOv.users[activeUid];
          const localBase = state.profile && state.profile.uid === activeUid ? state.profile : p;
          const merged = {
            ...mergeProfilesEntitlementSafe(
              serverProf,
              localBase,
              Boolean(curOv?._adminEditedLocal),
              Boolean(curOv?._pendingGithubSync)
            ),
            ...mergeLearningStateFields(serverProf, state.profile)
          };
          if (curOv) {
            freshOv.users[activeUid].profile = merged;
            delete freshOv.users[activeUid]._pendingLearningStateSync;
            writeOverlayStore(freshOv);
          }
          if (state.profile && state.profile.uid === activeUid) {
            state.profile = merged;
          }
          syncBaseWorkbookFromServerPayload({ profile: merged });
          overlayChanged = true;
        }
      }

      // 2. Sync pending subscription requests
      const ovReqs = readOverlayStore().requests || {};
      for (const reqId of Object.keys(ovReqs)) {
        const reqItem = ovReqs[reqId];
        if (!reqItem || !reqItem._pendingServerSync) continue;
        const myEmail = String(state.user?.email || state.profile?.email || '').trim().toLowerCase();
        if (
          activeUid &&
          reqItem.userId !== activeUid &&
          (!myEmail || String(reqItem.userEmail || '').trim().toLowerCase() !== myEmail)
        ) {
          continue;
        }
        const reqPayload = JSON.stringify({
          requestId: reqItem.requestId,
          planType: reqItem.planType,
          lessonId: reqItem.lessonId || '',
          courseName: reqItem.courseName || 'HSK 2',
          lessonTitle: reqItem.lessonTitle || reqItem.planType,
          amountLabel: reqItem.amountLabel || '',
          contactChannel: reqItem.contactChannel === 'email' ? 'email' : reqItem.contactChannel === 'viber' ? 'viber' : 'telegram',
          contactHandle: reqItem.contactHandle || '',
          note: reqItem.note || ''
        });
        let postRes = await backendApiFetch(
          '/api/requests',
          { method: 'POST', body: reqPayload },
          { retries: 1, timeoutMs: 25000 }
        ).catch(() => null);

        if (postRes && postRes.status === 401 && postRes.data?.code !== 'session-superseded') {
          const recovered = await ensureServerToken({ forceRefresh: true }).catch(() => false);
          if (recovered) {
            postRes = await backendApiFetch(
              '/api/requests',
              { method: 'POST', body: reqPayload },
              { retries: 0, timeoutMs: 25000 }
            ).catch(() => null);
          }
        }

        if (postRes?.ok && postRes.data?.success) {
          const freshOv = readOverlayStore();
          delete freshOv.requests[reqId];
          writeOverlayStore(freshOv);
          applySessionPayload(postRes.data);
          if (state.profile && postRes.data.request) {
            void syncSubscriptionRequestToFirestore(
              postRes.data.request as SubscriptionRequest,
              state.profile,
              state.myRequests
            ).catch(() => false);
          }
          overlayChanged = true;
        }
      }

      // 3. Sync pending request cancellations
      const cancelledMap = readOverlayStore().cancelledRequestIds || {};
      for (const cancelId of Object.keys(cancelledMap)) {
        const delRes = await backendApiFetch(
          `/api/requests/${encodeURIComponent(cancelId)}`,
          { method: 'DELETE' },
          { retries: 0, timeoutMs: 12000 }
        ).catch(() => null);
        if (delRes && ((delRes.ok && delRes.data?.success) || delRes.status === 404)) {
          const freshOv = readOverlayStore();
          if (freshOv.cancelledRequestIds) {
            delete freshOv.cancelledRequestIds[cancelId];
            writeOverlayStore(freshOv);
          }
          if (delRes.ok && delRes.data) {
            applySessionPayload(delRes.data);
          }
          overlayChanged = true;
        }
      }

      // 4. Sync pending progress
      if (!explicitLoggedOutFlag && authSessionEpoch === startEpoch && state.user?.uid === startUid) {
        await pushPendingLocalProgressIfNeeded(state.userProgress);
      }

      if (overlayChanged && !explicitLoggedOutFlag && authSessionEpoch === startEpoch) {
        saveSessionCache();
        emitState();
      }
    } catch {
      // keep queued locally for next sync
    } finally {
      pendingSyncPromise = null;
    }
  })();

  return pendingSyncPromise;
}

async function retryPendingLocalSync(): Promise<{
  syncedCount: number;
  remainingLocalCount: number;
  cloudflareSynced: boolean;
  firestoreSynced: boolean;
  authRequired: boolean;
  errorDetail?: string;
}> {
  if (explicitLoggedOutFlag || !state.user || !state.profile) {
    return {
      syncedCount: 0,
      remainingLocalCount: 0,
      cloudflareSynced: false,
      firestoreSynced: false,
      authRequired: true,
      errorDetail: 'Please sign in first.'
    };
  }

  const { lb, hasBackend } = getBackendBridge();
  if (lb && typeof lb.ensureWorkerBaseResolved === 'function') {
    await lb.ensureWorkerBaseResolved(2500).catch(() => {});
  }

  const myUid = String(state.profile.uid || state.user.uid || '').trim();
  const myEmail = String(state.profile.email || state.user.email || '').trim().toLowerCase();
  const isMyPendingReq = (reqItem: SubscriptionRequest | undefined | null) =>
    Boolean(
      reqItem &&
        reqItem._pendingServerSync &&
        (reqItem.userId === myUid ||
          reqItem.studentUid === myUid ||
          (myEmail && String(reqItem.userEmail || '').trim().toLowerCase() === myEmail))
    );

  const initialPending = Object.values(readOverlayStore().requests || {}).filter(isMyPendingReq);
  let hasToken = Boolean(getApiToken());
  if (hasBackend && !hasToken) {
    hasToken = await ensureServerToken({ forceRefresh: false }).catch(() => false);
  }
  let lastErrorDetail = '';
  let authFailed = Boolean(hasBackend && !hasToken);

  if (hasBackend && hasToken) {
    await syncPendingLocalActionsToBackend().catch(() => {});
    // Verify any remaining unsent request directly so we can report the exact failure reason if it fails
    const stillQueued = Object.values(readOverlayStore().requests || {}).filter(isMyPendingReq);
    for (const reqItem of stillQueued) {
      const reqPayload = JSON.stringify({
        requestId: reqItem.requestId,
        planType: reqItem.planType,
        lessonId: reqItem.lessonId || '',
        courseName: reqItem.courseName || 'HSK 2',
        lessonTitle: reqItem.lessonTitle || reqItem.planType,
        amountLabel: reqItem.amountLabel || '',
        contactChannel: reqItem.contactChannel === 'email' ? 'email' : reqItem.contactChannel === 'viber' ? 'viber' : 'telegram',
        contactHandle: reqItem.contactHandle || '',
        note: reqItem.note || ''
      });
      try {
        let postRes = await backendApiFetch(
          '/api/requests',
          { method: 'POST', body: reqPayload },
          { retries: 0, timeoutMs: 20000 }
        );
        if (!postRes.isHtml && postRes.status === 401 && postRes.data?.code !== 'session-superseded') {
          const recovered = await ensureServerToken({ forceRefresh: true }).catch(() => false);
          if (recovered) {
            postRes = await backendApiFetch(
              '/api/requests',
              { method: 'POST', body: reqPayload },
              { retries: 0, timeoutMs: 20000 }
            );
          } else {
            authFailed = true;
            lastErrorDetail = 'Your sign-in session expired (HTTP 401). Please sign out and sign in again.';
            continue;
          }
        }
        if (postRes.ok && postRes.data?.success) {
          const freshOv = readOverlayStore();
          delete freshOv.requests[reqItem.requestId];
          writeOverlayStore(freshOv);
          applySessionPayload(postRes.data);
          saveSessionCache();
          emitState();
          authFailed = false;
          lastErrorDetail = '';
        } else if (postRes.status === 401) {
          authFailed = true;
          lastErrorDetail = String(postRes.data?.error || 'Your sign-in session expired (HTTP 401).');
        } else {
          lastErrorDetail = String(postRes.data?.error || `Server returned HTTP ${postRes.status || 'error'}.`);
        }
      } catch (err: any) {
        lastErrorDetail = String(err?.message || 'Unable to connect to api.jiede-edu.com.');
      }
    }
  } else if (hasBackend && !hasToken) {
    lastErrorDetail = 'Your sign-in session expired. Enter your password below to verify and submit.';
  }

  // If any request still hasn't reached Cloudflare and a Firebase session exists, mirror to Firebase Cloud Queue
  let firestoreSynced = false;
  let remaining = Object.values(readOverlayStore().requests || {}).filter(isMyPendingReq);
  if (remaining.length > 0 && state.profile && (firebaseAuth.currentUser || !firebasePasswordAuthDisabled)) {
    const freshOv = readOverlayStore();
    let ovMutated = false;
    for (const reqItem of remaining) {
      if (reqItem._firestoreSynced) {
        firestoreSynced = true;
        continue;
      }
      const fsOk = await syncSubscriptionRequestToFirestore(reqItem, state.profile, state.myRequests).catch(() => false);
      if (fsOk) {
        firestoreSynced = true;
        if (freshOv.requests[reqItem.requestId]) {
          freshOv.requests[reqItem.requestId] = {
            ...freshOv.requests[reqItem.requestId],
            deliveredVia: 'firestore',
            _firestoreSynced: true,
            firestoreUid: firebaseAuth.currentUser?.uid || freshOv.requests[reqItem.requestId].firestoreUid
          };
          ovMutated = true;
        }
      }
    }
    if (ovMutated) {
      writeOverlayStore(freshOv);
      const nextMerged = getMergedDataset();
      syncMemoryFromDataset(nextMerged);
      saveSessionCache();
      emitState();
    }
    remaining = Object.values(readOverlayStore().requests || {}).filter(isMyPendingReq);
  }

  const syncedCount = Math.max(0, initialPending.length - remaining.length);
  const stillLocalOnly = remaining.filter((r) => !r._firestoreSynced).length;
  return {
    syncedCount,
    remainingLocalCount: stillLocalOnly,
    cloudflareSynced: remaining.length === 0,
    firestoreSynced: firestoreSynced || remaining.every((r) => Boolean(r._firestoreSynced)),
    authRequired: Boolean((authFailed || (hasBackend && !getApiToken())) && stillLocalOnly > 0),
    ...(stillLocalOnly > 0 && lastErrorDetail ? { errorDetail: lastErrorDetail } : {})
  };
}

async function migrateOverlayAccountsToBackend(emailFilter?: string): Promise<boolean> {
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) return false;
  const overlay = readOverlayStore();
  const candidates: Array<Record<string, unknown>> = [];
  const targetEmail = String(emailFilter || '').trim().toLowerCase();
  const baseEmails = new Set(
    Object.values(baseWorkbookStore.users || {})
      .map((u) => String(u?.profile?.email || '').trim().toLowerCase())
      .filter(Boolean)
  );

  for (const [uid, entry] of Object.entries(overlay.users || {})) {
    if (!entry?.profile?.email) continue;
    const em = String(entry.profile.email).trim().toLowerCase();
    if (targetEmail && em !== targetEmail) continue;
    if (isDeletedUserInDataset(overlay, uid, em) || isDeletedUserInDataset(baseWorkbookStore, uid, em)) continue;
    if ((entry as any)._syncedToBackend) continue;
    if (baseWorkbookStore.users[uid] || baseEmails.has(em)) continue;
    const pwHash = String(entry.passwordHash || '').trim();
    if (!/^sha256\$[a-f0-9]+\$[a-f0-9]{64}$/i.test(pwHash)) continue;
    candidates.push({
      uid,
      username: entry.profile.username,
      email: em,
      phoneNumber: entry.profile.phoneNumber || '',
      dob: entry.profile.dob || '',
      passwordHash: pwHash,
      createdAt: pickEarliestRegistrationIso(entry.profile.registeredAt, entry.profile.createdAt) || entry.profile.createdAt || '',
      updatedAt: entry.profile.updatedAt || ''
    });
  }

  if (!candidates.length) return false;
  try {
    const res = await backendApiFetch('/api/auth/migrate-browser-users', {
      method: 'POST',
      body: JSON.stringify({ users: candidates })
    });
    if (res.ok && res.data?.success) {
      const freshOverlay = readOverlayStore();
      for (const c of candidates) {
        const cUid = String(c.uid || '');
        if (freshOverlay.users[cUid]) {
          (freshOverlay.users[cUid] as any)._syncedToBackend = true;
          if (!baseWorkbookStore.users[cUid]) {
            baseWorkbookStore.users[cUid] = {
              profile: { ...freshOverlay.users[cUid].profile },
              passwordHash: String(c.passwordHash || '')
            };
          }
        }
      }
      writeOverlayStore(freshOverlay);
      return true;
    }
  } catch {
    // non-fatal background migration retry on next open/login
  }
  return false;
}

async function pushPendingLocalProgressIfNeeded(serverProgress?: UserProgress | null): Promise<UserProgress | null> {
  const { hasBackend } = getBackendBridge();
  if (!hasBackend || !getApiToken() || !state.user?.uid) return serverProgress || null;
  const overlay = readOverlayStore();
  const localProg = overlay.progress?.[state.user.uid];
  if (!localProg) return serverProgress || null;

  const serverIds = new Set((serverProgress?.completedLessonIds || []).map((id) => normalizeLessonIdKey(id)));
  const localIds = dedupeCompletedLessonIds(localProg.completedLessonIds);
  const hasMoreLessons = localIds.some((id) => !serverIds.has(normalizeLessonIdKey(id)));
  const hasMoreSkillKeys =
    Object.keys(localProg.skillProgress || {}).length > Object.keys(serverProgress?.skillProgress || {}).length;
  const localTs = parseIsoTimestamp(localProg.updatedAt);
  const serverTs = parseIsoTimestamp(serverProgress?.updatedAt);
  if (!hasMoreLessons && !hasMoreSkillKeys && localTs <= serverTs) return serverProgress || null;

  // When local timestamp is strictly newer (e.g. an uncomplete toggle happened locally),
  // trust local completedLessonIds rather than re-unioning stale server IDs back in.
  const mergedCompleted =
    localTs > serverTs
      ? localIds
      : dedupeCompletedLessonIds([...(serverProgress?.completedLessonIds || []), ...localIds]);
  const mergedDates = Array.from(
    new Set([...(serverProgress?.streakDates || []), ...(localProg.streakDates || [])])
  ).slice(-366);
  const mergedPayload: UserProgress = {
    uid: state.user.uid,
    currentStreak:
      localTs > serverTs
        ? Math.max(0, Number(localProg.currentStreak) || 0)
        : Math.max(Number(serverProgress?.currentStreak) || 0, Number(localProg.currentStreak) || 0),
    bestStreak: Math.max(Number(serverProgress?.bestStreak) || 0, Number(localProg.bestStreak) || 0),
    lastCompletedDate:
      (localProg.lastCompletedDate || '') > (serverProgress?.lastCompletedDate || '')
        ? localProg.lastCompletedDate
        : serverProgress?.lastCompletedDate || '',
    streakDates: mergedDates,
    completedLessonIds: mergedCompleted,
    reminderEnabled: localTs >= serverTs ? Boolean(localProg.reminderEnabled) : Boolean(serverProgress?.reminderEnabled ?? true),
    reminderTime: localTs >= serverTs ? sanitizeTimeStr(localProg.reminderTime) : sanitizeTimeStr(serverProgress?.reminderTime),
    lastNotifiedDate:
      (localProg.lastNotifiedDate || '') > (serverProgress?.lastNotifiedDate || '')
        ? localProg.lastNotifiedDate
        : serverProgress?.lastNotifiedDate || '',
    skillProgress: sanitizeSkillProgressMap(
      localTs >= serverTs ? localProg.skillProgress : (serverProgress?.skillProgress || localProg.skillProgress)
    ),
    missedItems: sanitizeMissedItemsList(
      localTs >= serverTs ? localProg.missedItems : (serverProgress?.missedItems || localProg.missedItems)
    ),
    updatedAt: localProg.updatedAt || new Date().toISOString()
  };

  const startEpoch = authSessionEpoch;
  const targetUid = state.user.uid;
  try {
    const res = await backendApiFetch('/api/progress', {
      method: 'PUT',
      body: JSON.stringify(mergedPayload)
    });
    if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch || state.user?.uid !== targetUid) {
      return null;
    }
    if (res.ok && res.data?.userProgress) {
      state.userProgress = normalizeUserProgress(res.data.userProgress, targetUid);
      const freshOverlay = readOverlayStore();
      freshOverlay.progress[targetUid] = { ...state.userProgress };
      writeOverlayStore(freshOverlay);
      saveSessionCache();
      emitState();
      return state.userProgress;
    }
  } catch {
    // ignore non-fatal progress sync failure
  }
  return serverProgress || null;
}

async function refreshUsersFromBackend(): Promise<UserProfile[]> {
  const { hasBackend } = getBackendBridge();
  if (!hasBackend || !getComputedAdmin()) return [...state.allUsers];
  if (!getApiToken()) {
    const recovered = await ensureServerToken().catch(() => false);
    if (!recovered) return [...state.allUsers];
  }
  let res = await backendApiFetch('/api/admin/users', { method: 'GET' }, { retries: 0, timeoutMs: 12000 });
  if (res.status === 401) {
    const recovered = await ensureServerToken({ forceRefresh: true }).catch(() => false);
    if (recovered) {
      res = await backendApiFetch('/api/admin/users', { method: 'GET' }, { retries: 0, timeoutMs: 12000 });
    }
  }
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || `Failed to load users from database (HTTP ${res.status}).`);
  }
  applySessionPayload(res.data);
  syncBaseWorkbookFromServerPayload(res.data);
  emitState();
  if (isFirestoreAdminReady()) {
    void mirrorAdminRequestsToFirestore(state.allRequests).catch(() => 0);
  }
  return [...state.allUsers];
}

async function syncLocalDataToDatabase(options: { silent?: boolean } = {}): Promise<{
  migratedUsers: number;
  mergedCount: number;
  requestsCount: number;
  totalUsers: number;
  siteConfigSynced: boolean;
  firestorePulledCount?: number;
  firestoreAdminReady?: boolean;
  githubSync?: any;
}> {
  // Always pull any pending no-VPN Firestore Cloud Queue requests & students first when Admin is verified
  const fsPull = getComputedAdmin()
    ? await pullFirestoreRequestsAndUsersForAdmin({ force: !options.silent }).catch(() => ({
        requestsCount: 0,
        usersCount: 0,
        pendingPulledCount: 0,
        firestoreAdminReady: false
      }))
    : { requestsCount: 0, usersCount: 0, pendingPulledCount: 0, firestoreAdminReady: false };

  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    if (!options.silent && !fsPull.firestoreAdminReady) {
      throw new Error('Connect a Cloudflare Worker URL or start the Node server to sync local data.');
    }
    return {
      migratedUsers: 0,
      mergedCount: state.allUsers.length,
      requestsCount: state.allRequests.length,
      totalUsers: state.allUsers.length,
      siteConfigSynced: false,
      firestorePulledCount: fsPull.requestsCount,
      firestoreAdminReady: fsPull.firestoreAdminReady
    };
  }

  let migratedUsersCount = 0;
  const overlay = readOverlayStore();
  const baseEmailSet = new Set(
    Object.values(baseWorkbookStore.users || {})
      .map((u) => String(u?.profile?.email || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const migrateCandidates = Object.entries(overlay.users || {})
    .filter(([uid, entry]) => {
      const em = String(entry?.profile?.email || '').trim().toLowerCase();
      if (!em || (entry as any)._syncedToBackend) return false;
      if (isDeletedUserInDataset(overlay, uid, em)) return false;
      if (baseWorkbookStore.users[uid] || baseEmailSet.has(em)) return false;
      return /^sha256\$[a-f0-9]+\$[a-f0-9]{64}$/i.test(String(entry.passwordHash || ''));
    })
    .map(([uid, entry]) => ({
      uid,
      username: entry.profile.username,
      email: entry.profile.email.toLowerCase(),
      phoneNumber: entry.profile.phoneNumber || '',
      dob: entry.profile.dob || '',
      passwordHash: entry.passwordHash,
      createdAt: pickEarliestRegistrationIso(entry.profile.registeredAt, entry.profile.createdAt) || entry.profile.createdAt || '',
      updatedAt: entry.profile.updatedAt || ''
    }));

  if (migrateCandidates.length > 0) {
    const migRes = await backendApiFetch('/api/auth/migrate-browser-users', {
      method: 'POST',
      body: JSON.stringify({ users: migrateCandidates })
    }).catch(() => null);
    if (migRes?.ok && migRes.data?.success) {
      migratedUsersCount = Number(migRes.data.migratedCount) || 0;
    } else if (!options.silent && migRes && !migRes.ok && migRes.data?.error && !(getApiToken() && getComputedAdmin())) {
      throw new Error(String(migRes.data.error));
    }
  }

  let siteConfigSynced = false;
  let githubSync: any = null;
  if (getApiToken() && getComputedAdmin()) {
    const freshOv = readOverlayStore();
    const overlayUsersPayload = Object.values(freshOv.users || {})
      .filter((rec) => !isDeletedUserInDataset(freshOv, rec.profile?.uid, rec.profile?.email))
      .map((rec) => {
        const earliestReg = pickEarliestRegistrationIso(rec.profile?.registeredAt, rec.profile?.createdAt);
        return {
          ...rec.profile,
          createdAt: earliestReg || rec.profile?.createdAt || '',
          ...(earliestReg ? { registeredAt: earliestReg } : {}),
          passwordHash: rec.passwordHash || ''
        };
      });
    const overlayRequestsPayload = Object.values(freshOv.requests || {});
    const overlayProgressPayload = Object.values(freshOv.progress || {});
    const overlayCatalogPayload = Object.values(freshOv.lessonCatalog || {});
    const overlayDeletedUsersPayload = Object.values(freshOv.deletedUsers || {});

    const syncRes = await backendApiFetch('/api/admin/users/sync', {
      method: 'POST',
      body: JSON.stringify({
        users: overlayUsersPayload,
        requests: overlayRequestsPayload,
        progress: overlayProgressPayload,
        lessonCatalog: overlayCatalogPayload,
        deletedUsers: overlayDeletedUsersPayload
      })
    }).catch(() => null);
    if (!syncRes || !syncRes.ok || !syncRes.data?.success) {
      if (!options.silent && !fsPull.firestoreAdminReady) {
        throw new Error((syncRes?.data && syncRes.data.error) || 'Could not reach database & GitHub server. Verify Admin with Google or export users.xlsx.');
      }
    } else {
      githubSync = syncRes.data.githubSync || null;
      const ghSynced = Boolean(githubSync?.ok);
      const cleanOverlay = readOverlayStore();
      const serverUsersArr = Array.isArray(syncRes.data.allUsers) ? (syncRes.data.allUsers as UserProfile[]) : [];
      const nextOverlayUsers: Record<string, ExcelUserRecord> = {};
      for (const [uid, rec] of Object.entries(cleanOverlay.users || {})) {
        if (!rec?.profile) continue;
        const matchedServerProf = serverUsersArr.find(
          (u) =>
            u.uid === uid ||
            (rec.profile.email && String(u.email || '').trim().toLowerCase() === rec.profile.email.trim().toLowerCase())
        );
        const mergedProf = matchedServerProf
          ? mergeProfilesEntitlementSafe(
              matchedServerProf,
              rec.profile,
              Boolean(rec._adminEditedLocal),
              Boolean(rec._pendingGithubSync)
            )
          : rec.profile;
        if (!ghSynced && (rec._adminEditedLocal || rec._pendingGithubSync)) {
          nextOverlayUsers[uid] = {
            ...rec,
            profile: mergedProf,
            _adminEditedLocal: true,
            _pendingGithubSync: true
          };
        } else if (ghSynced && rec._adminEditedLocal) {
          nextOverlayUsers[uid] = {
            ...rec,
            profile: mergedProf,
            _adminEditedLocal: true,
            _pendingGithubSync: false,
            _githubSyncedAt: Date.now()
          };
        }
      }
      cleanOverlay.users = nextOverlayUsers;
      cleanOverlay.requests = {};
      cleanOverlay.progress = {};
      cleanOverlay.lessonCatalog = {};
      writeOverlayStore(cleanOverlay);
      applySessionPayload(syncRes.data);
      syncBaseWorkbookFromServerPayload(syncRes.data);
    }

    if ((freshOv.siteConfig as any)?._pendingServerSync && freshOv.siteConfig) {
      try {
        await saveSiteConfig(freshOv.siteConfig);
        siteConfigSynced = true;
      } catch {
        // ignore if offline
      }
    }

    await refreshUsersFromBackend().catch(() => {});
  } else if (!options.silent && !fsPull.firestoreAdminReady) {
    throw new Error('Sign in as Admin to sync all users and site settings to the database & Excel.');
  }

  emitState();
  return {
    migratedUsers: migratedUsersCount,
    mergedCount: state.allUsers.length,
    requestsCount: state.allRequests.length,
    totalUsers: state.allUsers.length,
    siteConfigSynced,
    firestorePulledCount: fsPull.requestsCount,
    firestoreAdminReady: fsPull.firestoreAdminReady,
    githubSync
  };
}

async function hydratePublicAndSession(forceExcelReload = false): Promise<void> {
  const startEpoch = authSessionEpoch;
  // 1. EXCEL/STATIC FIRST: Race data/site-config.json (same-origin, www.jiede-edu.com, Raw GitHub)
  //    in parallel with data/users.json/.xlsx and Firestore mirrors using strict newest updatedAt arbitration.
  let baseCfg: Partial<SiteConfig> = {};
  let firestoreCfg: Partial<SiteConfig> | null = null;
  let serverCfg: Partial<SiteConfig> | null = null;

  const lbEarly = typeof window !== 'undefined' ? (window as any).LinguaBackend : null;
  const ghPublicBase = (lbEarly && lbEarly.GITHUB_PUBLIC_BASE_URL) || 'https://www.jiede-edu.com';
  const ghRawBase = (lbEarly && lbEarly.GITHUB_RAW_BASE_URL) || 'https://raw.githubusercontent.com/suyi-kyaw/edu-learning-hub/main';

  const fetchStaticSiteCfg = async (): Promise<Partial<SiteConfig>> => {
    const ts = Date.now();
    const candidates = [
      { url: `data/site-config.json?t=${ts}`, prio: 1 },
      { url: `${ghRawBase}/data/site-config.json?t=${ts}`, prio: 2 },
      { url: `${ghPublicBase}/data/site-config.json?t=${ts}`, prio: 1 }
    ];
    let bestCfg: Partial<SiteConfig> | null = null;
    let bestMs = -1;
    let bestPrio = 0;
    await Promise.allSettled(
      candidates.map(async (entry) => {
        try {
          const r = await fetchWithBoundedTimeout(entry.url, 3400);
          if (!r || !r.ok) return;
          const parsed = (await r.json().catch(() => null)) as Partial<SiteConfig> | null;
          if (!parsed || typeof parsed !== 'object') return;
          const parsedMs = parseIsoTimestamp(parsed.updatedAt);
          if (!bestCfg || parsedMs > bestMs || (parsedMs > 0 && bestMs === 0) || (parsedMs === bestMs && entry.prio > bestPrio)) {
            bestCfg = parsed;
            bestMs = parsedMs;
            bestPrio = entry.prio;
          }
        } catch {}
      })
    );
    return bestCfg || {};
  };

  const [staticCfgLoaded, , fsCfgRes, fsCatalogRes] = await Promise.all([
    fetchStaticSiteCfg().catch(() => ({})),
    loadBaseWorkbookFromExcel(forceExcelReload, forceExcelReload),
    Promise.race([
      fetchSiteConfigFromFirestore().catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800))
    ]),
    Promise.race([
      fetchLessonCatalogFromFirestore().catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1800))
    ])
  ]);
  baseCfg = staticCfgLoaded || {};
  if (excelFallbackSiteConfig && Object.keys(excelFallbackSiteConfig).length > 0) {
    const exMs = parseIsoTimestamp(excelFallbackSiteConfig.updatedAt);
    const stMs = parseIsoTimestamp(baseCfg.updatedAt);
    if (exMs > stMs || Object.keys(baseCfg).length === 0) {
      baseCfg = { ...baseCfg, ...excelFallbackSiteConfig };
    }
  }
  if (fsCfgRes) {
    firestoreCfg = fsCfgRes;
  }
  if (fsCatalogRes && Object.keys(fsCatalogRes).length > 0) {
    for (const [catId, catItem] of Object.entries(fsCatalogRes)) {
      const existingCat = baseWorkbookStore.lessonCatalog[catId];
      if (!existingCat || parseIsoTimestamp(catItem.updatedAt) > parseIsoTimestamp(existingCat.updatedAt)) {
        baseWorkbookStore.lessonCatalog[catId] = catItem;
      }
    }
  }

  const initialOverlay = readOverlayStore();
  const cachedBrowserCfg = readBootCachedSiteConfigRaw();
  const { lb, isStaticHost } = getBackendBridge();
  const storedWorkerOverride = lb && typeof lb.getStoredOverride === 'function' ? String(lb.getStoredOverride() || '').trim() : '';
  const candidateWorkerBase = String(
    storedWorkerOverride ||
      (isStaticHost ? initialOverlay.siteConfig?.workerApiBaseUrl || cachedBrowserCfg?.workerApiBaseUrl || firestoreCfg?.workerApiBaseUrl || baseCfg?.workerApiBaseUrl : '') ||
      ''
  ).trim();
  if (isStaticHost && candidateWorkerBase && lb && typeof lb.setSiteWorkerBase === 'function') {
    lb.setSiteWorkerBase(candidateWorkerBase);
  }

  const canReachBackend = getBackendBridge().hasBackend;
  const hasStaticSiteCfg = Object.keys(baseCfg).length > 0;

  // 2. Resolve active lessons catalog and fetch Cloudflare /api/site-config + /api/catalog in parallel
  //    so we can compare updatedAt timestamps and always pick the newest site & lesson prices.
  const curriculumPromise = resolveActiveCurriculumForHydration().catch(() => {});
  const siteConfigPromise = canReachBackend
    ? backendApiFetch('/api/site-config?t=' + Date.now(), { method: 'GET' }, { retries: 0, timeoutMs: 6500 }).catch(() => null)
    : Promise.resolve(null);
  const catalogPromise = canReachBackend
    ? backendApiFetch('/api/catalog?t=' + Date.now(), { method: 'GET' }, { retries: 0, timeoutMs: 4500 }).catch(() => null)
    : Promise.resolve(null);

  const [, siteApiRes, catalogApiRes] = await Promise.all([curriculumPromise, siteConfigPromise, catalogPromise]);
  if (siteApiRes && siteApiRes.ok && siteApiRes.data?.success && siteApiRes.data?.config) {
    serverCfg = siteApiRes.data.config as Partial<SiteConfig>;
    if (!serverCfg.updatedAt && siteApiRes.data.updatedAt) {
      serverCfg.updatedAt = siteApiRes.data.updatedAt;
    }
  }
  if (catalogApiRes && catalogApiRes.ok && catalogApiRes.data?.success && catalogApiRes.data?.lessonCatalog) {
    const apiCat = catalogApiRes.data.lessonCatalog as Record<string, LessonCatalogItem>;
    for (const [cid, item] of Object.entries(apiCat)) {
      if (!item || typeof item !== 'object') continue;
      const cleanId = sanitizeDocId(String(item.lessonId || cid));
      const existingCat = baseWorkbookStore.lessonCatalog[cleanId];
      if (!existingCat || parseIsoTimestamp(item.updatedAt) >= parseIsoTimestamp(existingCat.updatedAt)) {
        baseWorkbookStore.lessonCatalog[cleanId] = { ...item, lessonId: cleanId };
      }
    }
  }

  const dataset = getMergedDataset();
  reconcileDatasetWithLessons(dataset);

  // Merge SiteConfig strictly by newest updatedAt across static JSON, Cloudflare D1, Firestore, and local save
  let bestRemoteCfg: Partial<SiteConfig> | null = serverCfg || firestoreCfg || null;
  if (serverCfg && firestoreCfg) {
    bestRemoteCfg =
      parseIsoTimestamp(firestoreCfg.updatedAt) > parseIsoTimestamp(serverCfg.updatedAt)
        ? { ...serverCfg, ...firestoreCfg }
        : { ...firestoreCfg, ...serverCfg };
  }

  const localPending = Boolean((initialOverlay.siteConfig as any)?._pendingServerSync);
  const localTime = parseIsoTimestamp(initialOverlay.siteConfig?.updatedAt);
  const baseTime = parseIsoTimestamp(baseCfg?.updatedAt);
  const remoteTime = parseIsoTimestamp(bestRemoteCfg?.updatedAt);
  const cachedTime = parseIsoTimestamp(cachedBrowserCfg?.updatedAt);
  const newestNetworkTime = Math.max(baseTime, remoteTime);

  let effectiveCfg: Partial<SiteConfig>;
  if (initialOverlay.siteConfig && (localPending ? localTime >= newestNetworkTime : localTime > newestNetworkTime)) {
    effectiveCfg = { ...baseCfg, ...(bestRemoteCfg || {}), ...initialOverlay.siteConfig };
  } else if (bestRemoteCfg && (remoteTime >= baseTime || !hasStaticSiteCfg)) {
    effectiveCfg = { ...baseCfg, ...bestRemoteCfg };
  } else if (hasStaticSiteCfg) {
    effectiveCfg = { ...(bestRemoteCfg || {}), ...baseCfg };
  } else if (cachedBrowserCfg && cachedTime >= Math.max(localTime, newestNetworkTime)) {
    effectiveCfg = cachedBrowserCfg;
  } else {
    effectiveCfg = initialOverlay.siteConfig ? { ...baseCfg, ...initialOverlay.siteConfig } : baseCfg;
  }

  state.siteConfig = normalizeSiteConfig(effectiveCfg);
  persistSiteConfigToCaches(state.siteConfig, !localPending || newestNetworkTime > localTime);
  if (state.siteConfig.workerApiBaseUrl && lb && typeof lb.setSiteWorkerBase === 'function') {
    lb.setSiteWorkerBase(state.siteConfig.workerApiBaseUrl);
  }
  emitSiteConfigChange(false);

  // 3. EXCEL-FIRST SESSION RESTORE: Restore active session from data/users.xlsx + local Excel overlay immediately,
  //    or recover automatically from IndexedDB mirror if iPad WebKit evicted localStorage while tab was suspended.
  //    Always recover missing session/token mirrors when not explicitly signed out (even if fast-auth.js hydrated state.user earlier).
  if (!explicitLoggedOutFlag && (!state.user || !state.profile || !getApiToken())) {
    await recoverAuthFromMirrorsIfNeeded().catch(() => false);
  }
  if (!explicitLoggedOutFlag) {
    syncMemoryFromDataset(dataset);
  } else {
    state.lessonCatalog = dataset.lessonCatalog || {};
    state.adminClaimed = isAdminClaimedInDataset(dataset);
  }
  // Prune stale local lesson pricing overrides if synced lessonCatalog holds an entry whose updatedAt is >= local entry (or local has no timestamp)
  if (typeof localStorage !== 'undefined' && Object.keys(state.lessonCatalog || {}).length > 0) {
    try {
      const lpRaw = localStorage.getItem('linguapath_local_lesson_pricing');
      if (lpRaw) {
        const lpMap = JSON.parse(lpRaw) as Record<string, { updatedAt?: string; _pendingServerSync?: boolean }>;
        if (lpMap && typeof lpMap === 'object') {
          let lpChanged = false;
          for (const [lid, lval] of Object.entries(lpMap)) {
            const catItem = state.lessonCatalog[sanitizeDocId(lid)] || state.lessonCatalog[lid];
            if (!catItem) continue;
            const localMs = parseIsoTimestamp(lval?.updatedAt);
            const catMs = parseIsoTimestamp(catItem.updatedAt);
            if (!lval?._pendingServerSync || catMs > localMs) {
              delete lpMap[lid];
              lpChanged = true;
            }
          }
          if (lpChanged) {
            if (Object.keys(lpMap).length === 0) {
              localStorage.removeItem('linguapath_local_lesson_pricing');
            } else {
              safeLocalStorageSetItem('linguapath_local_lesson_pricing', JSON.stringify(lpMap));
            }
          }
        }
      }
    } catch {}
  }
  if (Object.keys(state.lessonCatalog || {}).length > 0 && typeof CustomEvent === 'function' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('linguapath-catalog-synced', { detail: { lessonCatalog: state.lessonCatalog } }));
  }

  // 4. Verify & auto-renew active 30-day session token when online; never leave non-admin users in a half-signed-in tokenless state
  if (canReachBackend && !explicitLoggedOutFlag) {
    if (!getApiToken()) {
      const preIdbEpoch = authSessionEpoch;
      const preIdbUid = String(state.user?.uid || '').trim();
      const idbTok = await idbGetAuthValue('apiToken').catch(() => null);
      const sameSessionAfterIdb =
        !explicitLoggedOutFlag &&
        (authSessionEpoch === preIdbEpoch || (preIdbUid && String(state.user?.uid || '').trim() === preIdbUid));
      if (sameSessionAfterIdb && typeof idbTok === 'string' && idbTok.trim()) {
        setApiToken(idbTok.trim());
      }
    }
    const token = getApiToken();
    const tokenEpoch = authSessionEpoch;
    const serverConfirmedReachable = Boolean((siteApiRes && siteApiRes.ok) || (catalogApiRes && catalogApiRes.ok));
    if (token) {
      const meRes = await backendApiFetch('/api/auth/me?t=' + Date.now(), { method: 'GET' }, { retries: 1, timeoutMs: 10000 }).catch(() => null);
      if (explicitLoggedOutFlag || authSessionEpoch !== tokenEpoch) {
        state.ready = true;
        emitState();
        return;
      }
      if (meRes && meRes.ok && meRes.data?.success && meRes.data?.user) {
        if (typeof meRes.data.token === 'string' && meRes.data.token.trim()) {
          setApiToken(meRes.data.token.trim());
        }
        setSessionUid(String(meRes.data.user.uid));
        applySessionPayload(meRes.data);
        syncBaseWorkbookFromServerPayload(meRes.data);
        saveSessionCache();
        await syncPendingLocalActionsToBackend();
        if (explicitLoggedOutFlag || authSessionEpoch !== tokenEpoch) {
          state.ready = true;
          emitState();
          return;
        }
        if (state.isAdmin) {
          await syncLocalDataToDatabase({ silent: true }).catch(() => {});
          if (!explicitLoggedOutFlag && authSessionEpoch === tokenEpoch && !Array.isArray(meRes.data.allUsers)) {
            await refreshUsersFromBackend().catch(() => {});
          }
        }
      } else if (meRes && !meRes.isHtml && meRes.status === 403 && meRes.data?.code === 'account-inactive') {
        await forceSignOutDisabledAccount(String(meRes.data?.error || ACCOUNT_DISABLED_MESSAGE));
        return;
      } else if (meRes && !meRes.isHtml && (meRes.status === 401 || meRes.status === 403) && meRes.data && (meRes.data.error || meRes.data.code)) {
        if (!getComputedAdmin()) {
          // Cleanly sign out expired/invalid student sessions so they never hit a surprise error later
          await clearExpiredStudentSession(
            String(meRes.data?.error || 'Your sign-in session expired. Please sign in once to stay signed in for 30 days.')
          );
          return;
        }
        // Admin offline resilience: clear stale token while keeping Admin cached view active
        setApiToken(null);
      }
      // If Cloudflare is unreachable / HTML / 5xx, keep the restored Excel/IndexedDB session intact!
    } else if (state.user && !getComputedAdmin() && serverConfirmedReachable) {
      // Double-check IndexedDB once more before declaring a legacy pre-update tokenless session
      const finalIdbTok = await idbGetAuthValue('apiToken').catch(() => null);
      if (!explicitLoggedOutFlag && typeof finalIdbTok === 'string' && finalIdbTok.trim()) {
        setApiToken(finalIdbTok.trim());
      } else if (!explicitLoggedOutFlag && !getApiToken() && state.user && !getComputedAdmin()) {
        // Legacy pre-update tokenless student session detected while online -> clear cleanly so student signs in once for a 30-day sliding token
        await clearExpiredStudentSession('Please sign in once to refresh your session (stays signed in for 30 days on every visit).');
        return;
      }
    }
    // Quietly flush any offline-registered Excel overlay accounts to Cloudflare D1 if connected
    void migrateOverlayAccountsToBackend().catch(() => false);
  }

  // 5. Ensure non-VPN / tokenless Admin sessions also pull latest Firestore Cloud Queue users/requests on refresh
  if (!explicitLoggedOutFlag && getComputedAdmin() && Date.now() - lastAdminFirestorePullAt > 5000) {
    await Promise.race([
      pullFirestoreRequestsAndUsersForAdmin({ force: true }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500))
    ]).catch(() => null);
  }

  state.ready = true;
  emitState();
}

const initialHydrationPromise = hydratePublicAndSession();

function waitUntilReady(): Promise<void> {
  return state.ready ? Promise.resolve() : initialHydrationPromise;
}

async function reloadSiteConfig(): Promise<SiteConfig> {
  await hydratePublicAndSession(false);
  return getSiteConfig();
}

// --- Public Auth, Profile, Subscription & Admin Methods ---

type RegistrationProgressStep = 'validate' | 'saving' | 'verifying' | 'done';

async function registerWithEmail(
  params: {
    username: string;
    email: string;
    phoneNumber: string;
    dob: string;
    password: string;
  },
  options?: { onProgress?: (step: RegistrationProgressStep, detail?: string) => void }
): Promise<UserProfile> {
  const onProgress = options?.onProgress;
  onProgress?.('validate', 'Validating your profile details…');

  const cleanUsername = String(params.username || '').trim().slice(0, 60);
  const cleanEmail = String(params.email || '').trim().toLowerCase().slice(0, 160);
  const cleanPhone = String(params.phoneNumber || '').trim().slice(0, 32);
  const cleanDob = normalizeExcelDob(params.dob);
  const rawPassword = String(params.password || '');

  if (!cleanUsername || !cleanEmail) {
    throw new Error('User Name and Email Address are required.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  if (rawPassword.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }

  const nowIso = new Date().toISOString();
  const isAdminAccount = cleanEmail === ADMIN_EMAIL;
  const localUid = isAdminAccount ? 'admin-primary' : `user-${generateRandomHex(8)}`;
  const passwordHash = await createSaltedPasswordHash(rawPassword);

  const purgeStaleEmailRecordsLocally = (targetEmailLower: string, keepUid?: string): void => {
    const ovClean = readOverlayStore();
    let ovChanged = false;
    for (const [k, rec] of Object.entries(ovClean.users || {})) {
      if (keepUid && k === keepUid) continue;
      if (rec?.profile?.email && String(rec.profile.email).trim().toLowerCase() === targetEmailLower) {
        delete ovClean.users[k];
        delete ovClean.progress[k];
        ovChanged = true;
      }
    }
    if (ovClean.deletedUsers) {
      if (ovClean.deletedUsers[targetEmailLower]) {
        delete ovClean.deletedUsers[targetEmailLower];
        ovChanged = true;
      }
      if (keepUid && ovClean.deletedUsers[keepUid]) {
        delete ovClean.deletedUsers[keepUid];
        ovChanged = true;
      }
      for (const [k, d] of Object.entries(ovClean.deletedUsers)) {
        if ((keepUid && k === keepUid) || (d?.email && String(d.email).trim().toLowerCase() === targetEmailLower)) {
          delete ovClean.deletedUsers[k];
          ovChanged = true;
        }
      }
    }
    if (ovChanged) writeOverlayStore(ovClean);

    for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
      if (keepUid && k === keepUid) continue;
      if (rec?.profile?.email && String(rec.profile.email).trim().toLowerCase() === targetEmailLower) {
        delete baseWorkbookStore.users[k];
        delete baseWorkbookStore.progress[k];
      }
    }
    if (baseWorkbookStore.deletedUsers) {
      delete baseWorkbookStore.deletedUsers[targetEmailLower];
      if (keepUid) delete baseWorkbookStore.deletedUsers[keepUid];
      for (const [k, d] of Object.entries(baseWorkbookStore.deletedUsers)) {
        if ((keepUid && k === keepUid) || (d?.email && String(d.email).trim().toLowerCase() === targetEmailLower)) {
          delete baseWorkbookStore.deletedUsers[k];
        }
      }
    }

    void idbGetAuthValue<Record<string, ExcelUserRecord>>('overlayUsers').then((existing) => {
      if (!existing || typeof existing !== 'object') return;
      let idbChanged = false;
      for (const [k, rec] of Object.entries(existing)) {
        if (keepUid && k === keepUid) continue;
        if (rec?.profile?.email && String(rec.profile.email).trim().toLowerCase() === targetEmailLower) {
          delete existing[k];
          idbChanged = true;
        }
      }
      if (idbChanged) return idbPutAuthValue('overlayUsers', existing);
    });
  };

  const newProfile: UserProfile = {
    uid: localUid,
    username: cleanUsername,
    email: cleanEmail,
    phoneNumber: cleanPhone,
    dob: cleanDob,
    role: isAdminAccount ? 'admin' : 'student',
    accountStatus: 'active',
    membershipStatus: 'free',
    membershipPlan: 'none',
    membershipExpiresAt: '',
    subscribedLessonIds: [],
    subscribedCourses: [],
    practiceLessonIds: [],
    practiceCourses: [],
    coursePasses: [],
    linkedProviders: ['password'],
    mustChangePassword: false,
    isNewUser: !isAdminAccount,
    registeredAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
    membershipUpdatedAt: nowIso
  };

  const newProgress: UserProgress = {
    uid: localUid,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: '',
    streakDates: [],
    completedLessonIds: [],
    reminderEnabled: true,
    reminderTime: '19:00',
    lastNotifiedDate: '',
    updatedAt: nowIso
  };

  explicitLoggedOutFlag = false;
  const regEpoch = ++authSessionEpoch;
  let syncedToCloudflare = false;
  const { hasBackend } = getBackendBridge();

  // 1. AUTHORITATIVE BACKEND FIRST: Ask Cloudflare/Node backend BEFORE consulting potentially stale CDN/Excel caches
  // so a recently deleted user can re-register immediately without hitting a stale local/GitHub duplicate error.
  if (hasBackend) {
    onProgress?.('validate', 'Checking email availability…');
    try {
      const appOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
      const res = await backendApiFetch(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({
            username: cleanUsername,
            email: cleanEmail,
            phoneNumber: cleanPhone,
            dob: cleanDob,
            password: rawPassword,
            appOrigin
          })
        },
        { retries: 0, timeoutMs: 25000 }
      );
      if (explicitLoggedOutFlag || authSessionEpoch !== regEpoch) {
        return newProfile;
      }

      if (res.ok && res.data?.success && res.data?.requiresEmailVerification) {
        onProgress?.('saving', 'Account saved to Database & Excel…');
        const syncedUid = String(res.data.uid || res.data.profile?.uid || localUid);
        purgeStaleEmailRecordsLocally(cleanEmail, syncedUid);

        // Keep user signed OUT until email confirmation completes!
        setApiToken(null);
        clearAuthSession();

        const rawSyncedProfile = (res.data.profile as UserProfile | undefined) || {
          ...newProfile,
          uid: syncedUid,
          emailVerified: false
        };
        const pendingProfile: UserProfile = {
          ...rawSyncedProfile,
          uid: syncedUid,
          email: cleanEmail,
          emailVerified: false,
          createdAt: rawSyncedProfile.createdAt || nowIso,
          registeredAt: rawSyncedProfile.registeredAt || rawSyncedProfile.createdAt || nowIso
        };

        // Record unverified account in local store & baseWorkbookStore so offline/cache checks know emailVerified === false
        const cleanOv = readOverlayStore();
        cleanOv.users[syncedUid] = {
          profile: pendingProfile,
          passwordHash,
          _syncedToBackend: true
        };
        writeOverlayStore(cleanOv);
        baseWorkbookStore.users[syncedUid] = {
          profile: pendingProfile,
          passwordHash
        };

        // Keep password in transient memory only to assist Firebase mirror after verification
        setTransientSessionCredentials(cleanEmail, rawPassword);

        onProgress?.(
          'verifying',
          res.data.verificationEmailSent
            ? `Account saved to Database & Excel! A verification link has been sent to ${cleanEmail}.`
            : `Account saved to Database & Excel! Verification email queued for ${cleanEmail}.`
        );
        state.ready = true;
        emitState();
        return {
          ...pendingProfile,
          requiresEmailVerification: true,
          verificationEmailSent: Boolean(res.data.verificationEmailSent),
          verificationQueued: Boolean(res.data.verificationQueued)
        } as UserProfile & {
          requiresEmailVerification: boolean;
          verificationEmailSent: boolean;
          verificationQueued: boolean;
        };
      }

      if (
        res.ok &&
        res.data?.success &&
        res.data?.token &&
        res.data?.user?.uid &&
        (res.data?.emailVerified === true || res.data?.user?.role === 'admin')
      ) {
        onProgress?.('saving', 'Account saved to Database & Excel…');
        const syncedUid = String(res.data.user.uid);
        setTransientSessionCredentials(cleanEmail, rawPassword);
        purgeStaleEmailRecordsLocally(cleanEmail, syncedUid);

        setApiToken(String(res.data.token));
        setSessionUid(syncedUid);
        applySessionPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);

        const cleanOv = readOverlayStore();
        const rawSyncedProfile = (res.data.profile as UserProfile | undefined) || { ...newProfile, uid: syncedUid };
        const syncedProfile: UserProfile = {
          ...rawSyncedProfile,
          uid: syncedUid,
          email: cleanEmail,
          emailVerified: true,
          createdAt: rawSyncedProfile.createdAt || nowIso,
          registeredAt: rawSyncedProfile.registeredAt || rawSyncedProfile.createdAt || nowIso
        };
        cleanOv.users[syncedUid] = {
          profile: syncedProfile,
          passwordHash,
          _syncedToBackend: true
        };
        cleanOv.progress[syncedUid] = (res.data.progress as UserProgress | undefined) || { ...newProgress, uid: syncedUid };
        writeOverlayStore(cleanOv);
        syncedToCloudflare = true;
      } else if (
        !res.isHtml &&
        (res.data?.code === 'email-not-verified' || res.data?.requiresEmailVerification)
      ) {
        setApiToken(null);
        clearAuthSession();
        const unvErr: any = new Error(
          res.data?.error ||
            'This email is already registered but has not been verified yet. Please click the verification link in your email or click Resend Verification Email.'
        );
        unvErr.code = 'email-not-verified';
        unvErr.requiresEmailVerification = true;
        unvErr.uid = String(res.data?.uid || '');
        unvErr.email = String(res.data?.email || cleanEmail);
        unvErr.username = String(res.data?.username || cleanUsername);
        throw unvErr;
      } else if (
        !res.isHtml &&
        (res.status === 409 || res.data?.code === 'email-already-in-use')
      ) {
        setApiToken(null);
        clearAuthSession();
        const dupErr: any = new Error(
          res.data?.error || 'An account with this email already exists. Please sign in instead.'
        );
        dupErr.code = res.data?.code || 'email-already-in-use';
        throw dupErr;
      } else {
        // CRITICAL: Never fall back to an auto-verified local session when a backend is configured!
        setApiToken(null);
        clearAuthSession();
        const srvErr: any = new Error(
          (!res.isHtml && res.data?.error) ||
            'Could not complete registration on the server right now. Please try again.'
        );
        srvErr.code = (!res.isHtml && res.data?.code) || 'registration-server-error';
        throw srvErr;
      }
    } catch (syncErr: any) {
      setApiToken(null);
      clearAuthSession();
      throw syncErr;
    }
  }

  // 2. OFFLINE / STATIC FALLBACK: Only runs when NO backend server is configured at all
  if (!syncedToCloudflare) {
    // Bypass TTL so we read the freshest available data/users.json while deletedUsers tombstones are STILL intact!
    await loadBaseWorkbookFromExcel(true, true);
    const currentDataset = getMergedDataset();
    const duplicateEntry = Object.values(currentDataset.users).find(
      (u) => String(u?.profile?.email || '').trim().toLowerCase() === cleanEmail
    );
    if (duplicateEntry) {
      if (duplicateEntry.profile?.emailVerified === false && duplicateEntry.profile?.role !== 'admin') {
        const unvErr: any = new Error(
          'This email is already registered but has not been verified yet. Please click the verification link in your email or click Resend Verification Email.'
        );
        unvErr.code = 'email-not-verified';
        unvErr.requiresEmailVerification = true;
        unvErr.uid = String(duplicateEntry.profile.uid || '');
        unvErr.email = cleanEmail;
        unvErr.username = String(duplicateEntry.profile.username || cleanUsername);
        throw unvErr;
      }
      const dupErr: any = new Error('An account with this email already exists. Please sign in instead.');
      dupErr.code = 'email-already-in-use';
      throw dupErr;
    }

    onProgress?.('saving', 'Saving your account to Excel store…');
    setTransientSessionCredentials(cleanEmail, rawPassword);
    purgeStaleEmailRecordsLocally(cleanEmail, localUid);

    const overlay = readOverlayStore();
    overlay.users[localUid] = {
      profile: { ...newProfile, emailVerified: true },
      passwordHash,
      ...( { _syncedToBackend: false } as Record<string, unknown> )
    } as any;
    overlay.progress[localUid] = newProgress;
    writeOverlayStore(overlay);

    const updatedDataset = getMergedDataset();
    reconcileDatasetWithLessons(updatedDataset);
    setSessionUid(localUid);
    syncMemoryFromDataset(updatedDataset, localUid);
  }

  // Non-blocking Firebase mirror
  try {
    void ensureFirebaseAuthSession(cleanEmail, rawPassword, cleanUsername, 'register');
    if (state.profile) void syncUserProfileToFirestore(state.profile);
    if (state.userProgress) void syncUserProgressToFirestore(state.userProgress);
  } catch {
    // non-fatal mirror failure
  }

  onProgress?.(
    'done',
    syncedToCloudflare
      ? 'Saved to Excel & synced to Cloudflare Database.'
      : 'Saved to Excel store. Will sync to Cloudflare database when connected.'
  );
  state.ready = true;
  emitState();
  return state.profile as UserProfile;
}

async function verifyEmailRegistration(params: {
  uid?: string;
  email?: string;
  token?: string;
}): Promise<{
  success: boolean;
  emailVerified: boolean;
  alreadyVerified: boolean;
  requiresSignIn: boolean;
  uid: string;
  email: string;
  username: string;
  welcomeEmailSent: boolean;
  profile: UserProfile | null;
  user: AuthUserSummary | null;
}> {
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Server connection is required to verify your email address.');
  }
  const cleanUid = String(params?.uid || '').trim();
  const cleanEmail = String(params?.email || '').trim().toLowerCase();
  const cleanToken = String(params?.token || '')
    .trim()
    .replace(/[\s.,;>)]+$/g, '');
  if (!cleanToken) {
    throw new Error('Missing verification link token. Please click the verification link sent to your email.');
  }
  const res = await backendApiFetch(
    '/api/auth/verify-email',
    {
      method: 'POST',
      body: JSON.stringify({
        uid: cleanUid,
        email: cleanEmail,
        token: cleanToken
      })
    },
    { retries: 1, timeoutMs: 22000 }
  );

  if (!res.ok || !res.data?.success) {
    const isTransportFailure =
      Boolean(res.isHtml) || res.status === 0 || res.status === 405 || res.status >= 500;
    const err: any = new Error(
      String(
        isTransportFailure
          ? res.data?.error ||
              'Unable to reach the verification server right now. Please check your connection and try clicking your link again.'
          : res.data?.error ||
              'This verification link is invalid or has expired. Please click Resend Verification Email for a new link.'
      )
    );
    err.code = isTransportFailure ? 'network-error' : res.data?.code || 'verification-failed';
    err.isNetworkError = isTransportFailure;
    throw err;
  }

  const verifiedUid = String(res.data.uid || cleanUid || '').trim();
  const verifiedEmail = String(res.data.email || cleanEmail || '').trim().toLowerCase();
  const verifiedUsername = String(res.data.username || '').trim();

  // Keep user signed OUT so they explicitly sign in on the homepage after verifying their email
  setApiToken(null);
  clearAuthSession();

  // Update cached local user status to emailVerified: true so the upcoming Sign In succeeds immediately
  if (verifiedUid || verifiedEmail) {
    const ov = readOverlayStore();
    let changed = false;
    for (const [k, rec] of Object.entries(ov.users || {})) {
      if (
        rec?.profile &&
        ((verifiedUid && (k === verifiedUid || rec.profile.uid === verifiedUid)) ||
          (verifiedEmail && String(rec.profile.email || '').trim().toLowerCase() === verifiedEmail))
      ) {
        ov.users[k] = {
          ...rec,
          profile: { ...rec.profile, emailVerified: true },
          _syncedToBackend: true
        };
        changed = true;
      }
    }
    if (changed) writeOverlayStore(ov);

    for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
      if (
        rec?.profile &&
        ((verifiedUid && (k === verifiedUid || rec.profile.uid === verifiedUid)) ||
          (verifiedEmail && String(rec.profile.email || '').trim().toLowerCase() === verifiedEmail))
      ) {
        baseWorkbookStore.users[k] = {
          ...rec,
          profile: { ...rec.profile, emailVerified: true }
        };
      }
    }
  }

  state.ready = true;
  emitState();
  return {
    success: true,
    emailVerified: true,
    alreadyVerified: Boolean(res.data.alreadyVerified),
    requiresSignIn: true,
    uid: verifiedUid,
    email: verifiedEmail,
    username: verifiedUsername,
    welcomeEmailSent: Boolean(res.data.welcomeEmailSent),
    profile: null,
    user: null
  };
}

async function resendVerificationEmail(params: {
  uid?: string;
  email?: string;
}): Promise<{
  success: boolean;
  email: string;
  emailSent: boolean;
  queued: boolean;
}> {
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Server connection is required to send a verification email.');
  }
  const appOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
  const res = await backendApiFetch(
    '/api/auth/send-verification',
    {
      method: 'POST',
      body: JSON.stringify({
        uid: String(params?.uid || '').trim(),
        email: String(params?.email || '').trim().toLowerCase(),
        appOrigin
      })
    },
    { retries: 1, timeoutMs: 22000 }
  );

  if (!res.ok || !res.data?.success) {
    const isTransportFailure =
      Boolean(res.isHtml) || res.status === 0 || res.status === 405 || res.status >= 500;
    const err: any = new Error(
      String(
        isTransportFailure
          ? 'Unable to reach the server to resend the verification email. Please try again in a moment.'
          : res.data?.error || 'Unable to send verification email right now.'
      )
    );
    err.code = isTransportFailure ? 'network-error' : res.data?.code || 'resend-failed';
    err.retryAfterSec = Number(res.data?.retryAfterSec) || 0;
    throw err;
  }

  return {
    success: true,
    email: String(res.data.email || params?.email || ''),
    emailSent: Boolean(res.data.emailSent),
    queued: Boolean(res.data.queued)
  };
}

async function loginWithEmail(
  email: string,
  password: string,
  options: { forceTakeover?: boolean } = {}
): Promise<AuthUserSummary> {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const rawPassword = String(password || '');
  const forceTakeover = Boolean(options && options.forceTakeover);
  if (!cleanEmail || !rawPassword) {
    throw new Error('Please enter both your email and password.');
  }

  const deviceMeta = getClientDeviceMeta();
  const buildLoginPayload = () =>
    JSON.stringify({
      email: cleanEmail,
      password: rawPassword,
      deviceId: deviceMeta.deviceId,
      deviceName: deviceMeta.deviceName,
      browserName: deviceMeta.browserName,
      forceTakeover
    });

  const throwConflictIfNeeded = (res: { status: number; isHtml: boolean; data: any }) => {
    if (!res.isHtml && res.status === 409 && res.data?.code === 'active-session-exists') {
      const conflictErr: any = new Error(
        String(res.data?.error || 'This account is already signed in on another browser or device.')
      );
      conflictErr.code = 'active-session-exists';
      conflictErr.existingSession = res.data?.existingSession || {
        deviceName: 'Another device',
        browserName: 'Another browser',
        loggedInAt: ''
      };
      throw conflictErr;
    }
  };

  const applyServerLoginSuccess = (resData: any, fallbackUid?: string, fallbackEntry?: { profile: UserProfile; passwordHash?: string }) => {
    explicitLoggedOutFlag = false;
    authSessionEpoch += 1;
    setTransientSessionCredentials(cleanEmail, rawPassword);
    setApiToken(String(resData.token));
    setSessionUid(String(resData.user.uid));
    if (resData.activeSession?.sessionId) {
      setActiveSessionId(String(resData.activeSession.sessionId));
    }
    applySessionPayload(resData);
    syncBaseWorkbookFromServerPayload(resData);

    const ov = readOverlayStore();
    const syncedUid = String(resData.user.uid);
    if (resData.profile) {
      const prevRec = ov.users[syncedUid] || (fallbackUid ? ov.users[fallbackUid] : undefined);
      const serverProf = resData.profile as UserProfile;
      const mergedServerProf = mergeProfilesEntitlementSafe(
        serverProf,
        prevRec?.profile || fallbackEntry?.profile,
        Boolean(prevRec?._adminEditedLocal),
        Boolean(prevRec?._pendingGithubSync)
      );
      if (fallbackUid && syncedUid !== fallbackUid && ov.users[fallbackUid] && !ov.users[fallbackUid]._pendingProfileSync) {
        delete ov.users[fallbackUid];
      }
      ov.users[syncedUid] = {
        profile: mergedServerProf,
        passwordHash: prevRec?.passwordHash || fallbackEntry?.passwordHash || '',
        _syncedToBackend: true,
        _adminEditedLocal: Boolean(prevRec?._adminEditedLocal),
        _pendingGithubSync: Boolean(prevRec?._pendingGithubSync),
        _pendingProfileSync: Boolean(prevRec?._pendingProfileSync)
      };
      writeOverlayStore(ov);
    }
    try {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(SESSION_KICKED_NOTICE_KEY);
      }
    } catch {}
    state.ready = true;
    emitState();

    void syncPendingLocalActionsToBackend().catch(() => {});
    if (!validLessonIdsLoaded) {
      void resolveActiveCurriculumForHydration().catch(() => {});
    }
    void ensureFirebaseAuthSession(cleanEmail, rawPassword, state.profile?.username, 'login')
      .then(async () => {
        if (!getComputedAdmin()) {
          await syncActiveSessionToFirestore(resData.activeSession || null);
          startActiveSessionWatcher();
        }
        await refreshStudentAccessAndRequests({ force: false });
      })
      .catch(() => {});
    if (!getComputedAdmin()) {
      startActiveSessionWatcher();
    } else {
      stopActiveSessionWatcher();
      void syncLocalDataToDatabase({ silent: true }).catch(() => {});
    }
    return state.user as AuthUserSummary;
  };

  // 1. Load cached or lightweight data/users.json / data/users.xlsx FIRST
  await loadBaseWorkbookFromExcel(false);
  const dataset = getMergedDataset();
  reconcileDatasetWithLessons(dataset);

  const excelEntry = Object.values(dataset.users).find(
    (entry) => String(entry?.profile?.email || '').trim().toLowerCase() === cleanEmail
  );

  const { hasBackend } = getBackendBridge();

  if (excelEntry) {
    const validLocal = await verifyPasswordCredential(rawPassword, excelEntry.passwordHash);
    if (validLocal) {
      const localRole = normalizeUserRole(excelEntry.profile.role, cleanEmail);
      const localAccStatus = normalizeAccountStatus(excelEntry.profile.accountStatus, cleanEmail);
      const localUnverified = excelEntry.profile.emailVerified === false && localRole !== 'admin';

      // For Students & Teachers (Admin exempt), check backend synchronously BEFORE signing in locally
      // so we detect unverified accounts and active sessions on another browser/device before modifying any state!
      if (hasBackend && (isSingleDeviceEnforcedForRole(localRole, cleanEmail) || localAccStatus === 'inactive' || localUnverified)) {
        const serverCheck = await backendApiFetch(
          '/api/auth/login',
          {
            method: 'POST',
            body: buildLoginPayload()
          },
          { retries: 1, timeoutMs: 12000 }
        ).catch(() => null);

        if (serverCheck) {
          throwConflictIfNeeded(serverCheck);
          if (serverCheck.ok && serverCheck.data?.success && serverCheck.data?.token && serverCheck.data?.user?.uid) {
            return applyServerLoginSuccess(serverCheck.data, excelEntry.profile.uid, excelEntry);
          }
          if (!serverCheck.isHtml && (serverCheck.status === 401 || serverCheck.status === 403 || serverCheck.status === 404)) {
            const errObj: any = new Error(String(serverCheck.data?.error || 'Incorrect email or password.'));
            if (serverCheck.data?.code) errObj.code = String(serverCheck.data.code);
            if (serverCheck.data?.requiresEmailVerification || serverCheck.data?.code === 'email-not-verified') {
              errObj.code = 'email-not-verified';
              errObj.requiresEmailVerification = true;
              errObj.uid = String(serverCheck.data?.uid || excelEntry.profile.uid || '');
              errObj.email = String(serverCheck.data?.email || cleanEmail);
              errObj.username = String(serverCheck.data?.username || excelEntry.profile.username || '');
            }
            throw errObj;
          }
        }
        if (localAccStatus === 'inactive') {
          throw new Error(ACCOUNT_DISABLED_MESSAGE);
        }
        if (localUnverified) {
          const unvErr: any = new Error(
            'Please verify your email address by clicking the link we sent to your inbox before signing in.'
          );
          unvErr.code = 'email-not-verified';
          unvErr.requiresEmailVerification = true;
          unvErr.uid = excelEntry.profile.uid;
          unvErr.email = cleanEmail;
          unvErr.username = excelEntry.profile.username || '';
          throw unvErr;
        }
      } else if (localAccStatus === 'inactive') {
        throw new Error(ACCOUNT_DISABLED_MESSAGE);
      } else if (localUnverified) {
        const unvErr: any = new Error(
          'Please verify your email address by clicking the link we sent to your inbox before signing in.'
        );
        unvErr.code = 'email-not-verified';
        unvErr.requiresEmailVerification = true;
        unvErr.uid = excelEntry.profile.uid;
        unvErr.email = cleanEmail;
        unvErr.username = excelEntry.profile.username || '';
        throw unvErr;
      }

      // Admin instant login (exempt from single-device check) OR offline fallback when backend is unreachable
      const uid = excelEntry.profile.uid;
      explicitLoggedOutFlag = false;
      const loginEpoch = ++authSessionEpoch;
      setTransientSessionCredentials(cleanEmail, rawPassword);
      setSessionUid(uid);
      syncMemoryFromDataset(dataset, uid);
      state.ready = true;
      emitState();

      if (!validLessonIdsLoaded) {
        void resolveActiveCurriculumForHydration().catch(() => {});
      }
      if (hasBackend && !isSingleDeviceEnforcedForRole(localRole, cleanEmail)) {
        void (async () => {
          try {
            const res = await backendApiFetch(
              '/api/auth/login',
              {
                method: 'POST',
                body: buildLoginPayload()
              },
              { retries: 1, timeoutMs: 5000 }
            );
            if (explicitLoggedOutFlag || authSessionEpoch !== loginEpoch) return;
            if (!res.isHtml && (res.status === 401 || res.status === 404)) {
              await logout();
              return;
            }
            if (res.ok && res.data?.success && res.data?.token && res.data?.user?.uid) {
              setApiToken(String(res.data.token));
              setSessionUid(String(res.data.user.uid));
              applySessionPayload(res.data);
              syncBaseWorkbookFromServerPayload(res.data);
              const ov = readOverlayStore();
              const syncedUid = String(res.data.user.uid);
              if (res.data.profile) {
                const prevRec = ov.users[syncedUid] || ov.users[uid];
                const serverProf = res.data.profile as UserProfile;
                const mergedServerProf = mergeProfilesEntitlementSafe(
                  serverProf,
                  prevRec?.profile || excelEntry.profile,
                  Boolean(prevRec?._adminEditedLocal),
                  Boolean(prevRec?._pendingGithubSync)
                );
                if (syncedUid !== uid && ov.users[uid] && !ov.users[uid]._pendingProfileSync) {
                  delete ov.users[uid];
                }
                ov.users[syncedUid] = {
                  profile: mergedServerProf,
                  passwordHash: prevRec?.passwordHash || excelEntry.passwordHash || '',
                  _syncedToBackend: true,
                  _adminEditedLocal: Boolean(prevRec?._adminEditedLocal),
                  _pendingGithubSync: Boolean(prevRec?._pendingGithubSync),
                  _pendingProfileSync: Boolean(prevRec?._pendingProfileSync)
                };
                writeOverlayStore(ov);
              }
              await syncPendingLocalActionsToBackend();
              if (state.isAdmin) {
                await syncLocalDataToDatabase({ silent: true }).catch(() => {});
              }
              emitState();
            } else if (!res.isHtml && res.status === 403 && res.data?.code === 'account-inactive') {
              await forceSignOutDisabledAccount(String(res.data?.error || ACCOUNT_DISABLED_MESSAGE));
            }
          } catch {
            // Non-fatal: admin is already signed in instantaneously from static JSON/Excel
          }
        })();
      }

      void ensureFirebaseAuthSession(cleanEmail, rawPassword, state.profile?.username, 'login')
        .then(async () => {
          if (isSingleDeviceEnforcedForRole(localRole, cleanEmail)) {
            await syncActiveSessionToFirestore(null);
            startActiveSessionWatcher();
          }
          await refreshStudentAccessAndRequests({ force: false });
        })
        .catch(() => {});
      return state.user as AuthUserSummary;
    }
  }

  // 2. FAST FALLBACK (5s): Account not yet in static JSON/Excel or password updated in Backend DB
  let cloudflareTimeoutOrNetworkErr = false;
  if (hasBackend) {
    try {
      const res = await backendApiFetch(
        '/api/auth/login',
        {
          method: 'POST',
          body: buildLoginPayload()
        },
        { retries: 1, timeoutMs: 5500 }
      );

      throwConflictIfNeeded(res);

      if (res.ok && res.data?.success && res.data?.token && res.data?.user?.uid) {
        const fallbackHash = await createSaltedPasswordHash(rawPassword).catch(() => '');
        return applyServerLoginSuccess(res.data, undefined, {
          profile: res.data.profile as UserProfile,
          passwordHash: fallbackHash
        });
      }

      // Only trust explicit JSON 401/403 credential rejection (never surface raw HTML Worker errors)
      if (!res.isHtml && (res.status === 401 || res.status === 403) && res.data?.error) {
        throw new Error(String(res.data.error));
      }
      if (res.isHtml || res.status >= 500) {
        cloudflareTimeoutOrNetworkErr = true;
      }
    } catch (cfErr: any) {
      if (
        cfErr?.message &&
        !cfErr?.isTimeout &&
        !isAbortLikeError(cfErr) &&
        !/html|network|abort|timed out|timeout|fetch|cloudflare|database connection/i.test(String(cfErr.message))
      ) {
        throw cfErr;
      }
      cloudflareTimeoutOrNetworkErr = true;
      console.warn('[CLIENT_AUTH] Cloudflare login fallback unavailable:', cfErr?.message || cfErr);
    }
  }

  // 3. Final clear user-facing error (never exposing raw "Fetch is aborted" or HTML-instead-of-JSON Worker errors)
  if (excelEntry) {
    throw new Error('Incorrect email or password.');
  }
  if (!baseWorkbookStore.loaded) {
    throw new Error('Could not load data/users.xlsx or reach the Cloudflare backup server. Please check your internet connection and try again.');
  }
  if (cloudflareTimeoutOrNetworkErr) {
    throw new Error('Connection timed out while checking the Cloudflare backup server. Please check your internet connection and try again.');
  }
  throw new Error(`No account found for ${cleanEmail} in users.xlsx. Please register first or check your email address.`);
}

async function resetPasswordWithVerification(params: {
  email: string;
  dob: string;
  phoneNumber: string;
  newPassword: string;
}): Promise<string> {
  const cleanEmail = String(params.email || '').trim().toLowerCase();
  const cleanDob = normalizeExcelDob(params.dob);
  const cleanPhone = String(params.phoneNumber || '').trim();
  const newPassword = String(params.newPassword || '');

  if (!cleanEmail || !cleanDob || !cleanPhone) {
    throw new Error('Please enter your Email, Date of Birth, and Phone / Telegram Number to verify your identity.');
  }
  if (newPassword.length < 6) {
    throw new Error('New password must be at least 6 characters long.');
  }

  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Connect the Worker URL or server to reset your password in the database & Excel.');
  }

  const res = await backendApiFetch(
    '/api/auth/reset-password',
    {
      method: 'POST',
      body: JSON.stringify({
        email: cleanEmail,
        dob: cleanDob,
        phoneNumber: cleanPhone,
        newPassword
      })
    },
    { retries: 1, timeoutMs: 18000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || 'Could not reset password.');
  }
  try {
    const ov = readOverlayStore();
    let changed = false;
    for (const [k, rec] of Object.entries(ov.users || {})) {
      const em = String(rec?.profile?.email || '').trim().toLowerCase();
      if (em === cleanEmail && rec && rec.passwordHash) {
        ov.users[k] = { ...rec, passwordHash: '' };
        changed = true;
      }
    }
    if (changed) writeOverlayStore(ov);
    for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
      const em = String(rec?.profile?.email || '').trim().toLowerCase();
      if (em === cleanEmail && rec && rec.passwordHash) {
        baseWorkbookStore.users[k] = { ...rec, passwordHash: '' };
      }
    }
  } catch {
    // non-fatal local hash cleanup
  }
  emitState();
  return String(res.data.message || 'Password reset and verified! Sign in now with your new password.');
}

async function sendPasswordReset(email: string): Promise<string> {
  return resetPasswordWithVerification({
    email,
    dob: '',
    phoneNumber: '',
    newPassword: ''
  });
}

async function changePassword(currentPassword: string, newPassword: string): Promise<UserProfile> {
  if (!ensureActiveSessionFromBridge() || !state.user) throw new Error('Please sign in first.');
  if (!currentPassword || !newPassword || newPassword.length < 6) {
    throw new Error('Enter your current password and a new password (min. 6 characters).');
  }

  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken() : false);
  if (!hasBackend || !hasToken) {
    const dataset = getMergedDataset();
    const rec = dataset.users[state.user.uid] ||
      Object.values(dataset.users).find((u) => u.profile.email.toLowerCase() === String(state.user?.email || '').toLowerCase());
    if (rec?.passwordHash) {
      const validCurrent = await verifyPasswordCredential(currentPassword, rec.passwordHash).catch(() => false);
      if (!validCurrent) {
        throw new Error('Current password is incorrect.');
      }
    }
    throw new Error('Could not reach the cloud server to update your password right now. Please connect to the internet and try again.');
  }

  const res = await backendApiFetch(
    '/api/auth/change-password',
    {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword })
    },
    { retries: 1, timeoutMs: 18000 }
  );
  if (!res.ok || !res.data?.success || !res.data?.profile) {
    throw new Error((res.data && res.data.error) || 'Could not update password.');
  }

  const serverProf = res.data.profile as UserProfile;
  const earliestReg = pickEarliestRegistrationIso(
    state.profile?.registeredAt,
    state.profile?.createdAt,
    serverProf.registeredAt,
    serverProf.createdAt
  );
  state.profile = {
    ...serverProf,
    createdAt: earliestReg || serverProf.createdAt || state.profile?.createdAt || '',
    ...(earliestReg ? { registeredAt: earliestReg } : {})
  };
  if (state.user) state.user.mustChangePassword = false;
  setTransientSessionCredentials(state.profile.email, newPassword);
  try {
    const newHash = await createSaltedPasswordHash(newPassword);
    const ov = readOverlayStore();
    ov.users[state.profile.uid] = {
      profile: { ...state.profile },
      passwordHash: newHash
    };
    writeOverlayStore(ov);
    if (baseWorkbookStore.users[state.profile.uid]) {
      baseWorkbookStore.users[state.profile.uid] = {
        profile: { ...state.profile },
        passwordHash: newHash
      };
    }
  } catch {
    // non-fatal local hash mirror failure
  }
  syncBaseWorkbookFromServerPayload({ profile: state.profile });
  saveSessionCache();
  if (firebaseAuth.currentUser) {
    await fbUpdatePassword(firebaseAuth.currentUser, newPassword).catch(() => {});
    void syncUserProfileToFirestore(state.profile);
  }
  emitState();
  return state.profile as UserProfile;
}

async function reloadAuthSession(): Promise<AuthState> {
  await hydratePublicAndSession(true);
  return getState();
}

async function logout(): Promise<void> {
  const { hasBackend } = getBackendBridge();
  const prevToken = getApiToken();
  const deviceMeta = getClientDeviceMeta();
  const fbUid = firebaseAuth.currentUser?.uid || '';
  const wasNonAdmin = Boolean(state.user && !getComputedAdmin());

  stopActiveSessionWatcher();

  // Notify backend & Firestore to release this browser's active session slot cleanly
  if (hasBackend && prevToken) {
    await backendApiFetch(
      '/api/auth/logout',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${prevToken}` },
        body: JSON.stringify({ deviceId: deviceMeta.deviceId })
      },
      { retries: 0, timeoutMs: 3000 }
    ).catch(() => {});
  }
  if (wasNonAdmin && fbUid) {
    try {
      const ref = doc(firestoreDb, 'activeSessions', fbUid);
      const snap = await getDoc(ref).catch(() => null);
      if (snap && snap.exists() && String(snap.data()?.deviceId || '') === deviceMeta.deviceId) {
        await deleteDoc(ref).catch(() => {});
      }
    } catch {}
  }

  await disconnectGmailSender().catch(() => {});
  setApiToken(null);
  clearAuthSession();
  state.ready = true;
  emitState();
  await signOut(firebaseAuth).catch(() => {});
  if (explicitLoggedOutFlag) {
    clearAuthSession();
    state.ready = true;
    emitState();
  }
  try {
    if (typeof window !== 'undefined' && window.location) {
      const currentPath = window.location.pathname || '';
      if (!currentPath.endsWith('index.html') && currentPath !== '/' && currentPath !== '') {
        window.location.href = 'index.html';
      }
    }
  } catch (_) {}
}

async function adminCreateUserAccount(params: {
  username: string;
  email: string;
  phoneNumber?: string;
  dob?: string;
  password?: string;
  role?: UserRole;
  accountStatus?: AccountStatus;
  membershipStatus?: UserProfile['membershipStatus'];
  membershipPlan?: UserProfile['membershipPlan'];
  membershipExpiresAt?: string;
  subscribedLessonIds?: string[];
  subscribedCourses?: string[];
  practiceLessonIds?: string[];
  practiceCourses?: string[];
  queueWelcomeEmail?: boolean;
}): Promise<{ user: UserProfile; temporaryPassword: string; welcomeQueueItem?: any }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  if (!hasBackend || !getApiToken()) {
    throw new Error('Administrator server session required.');
  }
  const res = await backendApiFetch('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(params)
  });
  if (!res.ok || !res.data?.success || !res.data?.user) {
    throw new Error((res.data && res.data.error) || 'Failed to create user account in database & Excel.');
  }
  applyAdminMutationPayload(res.data);
  syncBaseWorkbookFromServerPayload(res.data);
  if (res.data.welcomeQueueItem) {
    void mirrorWelcomeQueueItemsToFirestore([res.data.welcomeQueueItem]).catch(() => {});
  }
  emitState();
  return {
    user: res.data.user as UserProfile,
    temporaryPassword: String(res.data.temporaryPassword || ''),
    welcomeQueueItem: res.data.welcomeQueueItem || null
  };
}

// =========================================================
// GMAIL OAUTH (jiedeedu@gmail.com) & WELCOME EMAIL WORKFLOW
// =========================================================

const GMAIL_SENDER_EMAIL = 'jiedeedu@gmail.com';
const GMAIL_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email'
];

let gmailOAuthAccessToken: string | null = null;
let gmailOAuthConnectedEmail = '';
let gmailOAuthConnectedAt = 0;

function getIsolatedGmailAuth() {
  const existing = getApps().find((a) => a.name === 'jiede-gmail-sender');
  const appInstance = existing || initializeApp(firebaseConfig, 'jiede-gmail-sender');
  return getAuth(appInstance);
}

function clearGmailOAuthMemoryState(): void {
  gmailOAuthAccessToken = null;
  gmailOAuthConnectedEmail = '';
  gmailOAuthConnectedAt = 0;
}

function getGmailSenderStatus(): {
  connected: boolean;
  email: string;
  expectedEmail: string;
  connectedAt: number;
} {
  return {
    connected: Boolean(gmailOAuthAccessToken && gmailOAuthConnectedEmail === GMAIL_SENDER_EMAIL),
    email: gmailOAuthConnectedEmail || '',
    expectedEmail: GMAIL_SENDER_EMAIL,
    connectedAt: gmailOAuthConnectedAt || 0
  };
}

async function disconnectGmailSender(): Promise<void> {
  clearGmailOAuthMemoryState();
  try {
    const gmailAuth = getIsolatedGmailAuth();
    await signOut(gmailAuth).catch(() => {});
  } catch {}
}

async function connectGmailSender(): Promise<{
  connected: boolean;
  email: string;
  expectedEmail: string;
  connectedAt: number;
}> {
  if (!state.user || !getComputedAdmin()) {
    throw new Error('Administrator sign-in is required to connect Gmail.');
  }
  const gmailAuth = getIsolatedGmailAuth();
  await setPersistence(gmailAuth, inMemoryPersistence).catch(() => {});

  const provider = new GoogleAuthProvider();
  for (const scope of GMAIL_OAUTH_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'select_account',
    login_hint: GMAIL_SENDER_EMAIL
  });

  try {
    const result = await signInWithPopup(gmailAuth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const accessToken = String(credential?.accessToken || '').trim();
    const signedEmail = String(result?.user?.email || '').trim().toLowerCase();

    if (!accessToken) {
      await signOut(gmailAuth).catch(() => {});
      throw new Error('Google Sign-In did not return a Gmail permission token. Please try again.');
    }

    let verifiedEmail = signedEmail;
    if (!verifiedEmail) {
      const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => ({}));
        verifiedEmail = String(info?.email || '').trim().toLowerCase();
      }
    }

    if (verifiedEmail !== GMAIL_SENDER_EMAIL) {
      clearGmailOAuthMemoryState();
      await signOut(gmailAuth).catch(() => {});
      throw new Error(
        `Signed in as ${verifiedEmail || 'a different account'}. Please choose ${GMAIL_SENDER_EMAIL} to send welcome emails.`
      );
    }

    // Hold token strictly in runtime JS memory (never in localStorage or sessionStorage)
    gmailOAuthAccessToken = accessToken;
    gmailOAuthConnectedEmail = GMAIL_SENDER_EMAIL;
    gmailOAuthConnectedAt = Date.now();
    return getGmailSenderStatus();
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    const host = typeof window !== 'undefined' && window.location ? window.location.hostname : 'jiede-edu.com';
    if (code === 'auth/unauthorized-domain' || /unauthorized-domain/i.test(msg)) {
      throw new Error(
        `Domain "${host}" is not authorized for Google Sign-In yet. Add "${host}" in Firebase Authentication → Authorized domains.`
      );
    }
    throw err;
  }
}

async function mirrorWelcomeConfigToFirestore(cfg: any): Promise<void> {
  if (!cfg || !isFirestoreAdminReady()) return;
  try {
    const uid = firebaseAuth.currentUser?.uid || state.user?.uid || '';
    if (!uid) return;
    await setDoc(doc(firestoreDb, 'welcomeEmailConfig', 'default'), {
      configId: 'default',
      enabled: cfg.enabled !== false,
      senderEmail: GMAIL_SENDER_EMAIL,
      senderName: String(cfg.senderName || 'JiedeEdu').slice(0, 80),
      subject: String(cfg.subject || 'Welcome to JiedeEdu!').slice(0, 180),
      bodyText: String(cfg.bodyText || '').slice(0, 4000),
      ctaLabel: String(cfg.ctaLabel || '').slice(0, 60),
      ctaUrl: String(cfg.ctaUrl || 'https://www.jiede-edu.com').slice(0, 300),
      updatedBy: uid,
      updatedAt: serverTimestamp()
    });
  } catch {}
}

async function mirrorWelcomeQueueItemsToFirestore(items: any[]): Promise<void> {
  if (!Array.isArray(items) || items.length === 0 || !isFirestoreAdminReady()) return;
  try {
    for (const item of items.slice(0, 20)) {
      const qid = String(item?.queueId || '').trim();
      const uid = String(item?.uid || '').trim();
      const email = String(item?.recipientEmail || '').trim().toLowerCase();
      if (!qid || !uid || !email) continue;
      await setDoc(doc(firestoreDb, 'welcomeEmailQueue', qid), {
        queueId: qid,
        uid,
        recipientEmail: email,
        recipientName: String(item.recipientName || 'Learner').slice(0, 80) || 'Learner',
        role: item.role === 'teacher' ? 'teacher' : item.role === 'admin' ? 'admin' : 'student',
        source: item.source === 'admin_create' ? 'admin_create' : 'self_register',
        status: item.status === 'sent' ? 'sent' : item.status === 'failed' ? 'failed' : 'pending',
        gmailMessageId: String(item.gmailMessageId || '').slice(0, 160),
        errorMessage: String(item.errorMessage || '').slice(0, 300),
        createdAt: String(item.createdAt || new Date().toISOString()).slice(0, 40),
        sentAt: String(item.sentAt || '').slice(0, 40),
        updatedAt: serverTimestamp()
      });
    }
  } catch {}
}

async function fetchWelcomeEmailState(): Promise<{
  config: any;
  queue: any[];
  pendingCount: number;
  gmailStatus: ReturnType<typeof getGmailSenderStatus>;
}> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const res = await backendApiFetch('/api/admin/welcome-email', { method: 'GET' });
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || 'Failed to load welcome email settings.');
  }
  return {
    config: res.data.config || {},
    queue: Array.isArray(res.data.queue) ? res.data.queue : [],
    pendingCount: Number(res.data.pendingCount || 0),
    gmailStatus: getGmailSenderStatus()
  };
}

async function saveWelcomeEmailConfig(config: {
  enabled: boolean;
  senderName: string;
  subject: string;
  bodyText: string;
  ctaLabel: string;
  ctaUrl: string;
}): Promise<any> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const res = await backendApiFetch('/api/admin/welcome-email/config', {
    method: 'PUT',
    body: JSON.stringify(config)
  });
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || 'Failed to save welcome email template.');
  }
  void mirrorWelcomeConfigToFirestore(res.data.config).catch(() => {});
  return res.data.config;
}

async function sendWelcomeEmailViaGmail(params: {
  mode: 'test' | 'single' | 'batch';
  queueIds?: string[];
  testEmail?: string;
  testName?: string;
  temporaryPassword?: string;
  configOverride?: any;
}): Promise<any> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  if (!gmailOAuthAccessToken || gmailOAuthConnectedEmail !== GMAIL_SENDER_EMAIL) {
    const err: any = new Error(`Please connect ${GMAIL_SENDER_EMAIL} using Sign in with Google first.`);
    err.code = 'gmail-not-connected';
    throw err;
  }

  const res = await backendApiFetch(
    '/api/admin/welcome-email/send',
    {
      method: 'POST',
      headers: {
        'X-Gmail-Authorization': `Bearer ${gmailOAuthAccessToken}`
      },
      body: JSON.stringify(params || {})
    },
    { retries: 0, timeoutMs: 30000 }
  );

  if (res.status === 401 || res.data?.code === 'gmail-token-expired' || res.data?.code === 'gmail-token-missing') {
    await disconnectGmailSender().catch(() => {});
  }

  if (!res.ok || (!res.data?.success && Number(res.data?.sentCount || 0) === 0)) {
    const err: any = new Error((res.data && res.data.error) || 'Failed to send welcome email via Gmail.');
    if (res.data?.code) err.code = res.data.code;
    throw err;
  }

  if (Array.isArray(res.data?.queue)) {
    const sentSet = new Set(
      (Array.isArray(res.data.results) ? res.data.results : []).map((r: any) => String(r?.queueId || ''))
    );
    const updatedItems = res.data.queue.filter((q: any) => sentSet.has(String(q?.queueId || '')));
    void mirrorWelcomeQueueItemsToFirestore(updatedItems).catch(() => {});
  }
  return res.data;
}

async function dismissWelcomeEmailQueueItems(queueIds: string[]): Promise<any> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const res = await backendApiFetch('/api/admin/welcome-email/dismiss', {
    method: 'POST',
    body: JSON.stringify({ queueIds })
  });
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || 'Failed to remove queue items.');
  }
  if (isFirestoreAdminReady()) {
    for (const qid of queueIds.slice(0, 20)) {
      if (qid) void deleteDoc(doc(firestoreDb, 'welcomeEmailQueue', qid)).catch(() => {});
    }
  }
  return res.data;
}

async function finalizeGoogleAdminUser(user: any): Promise<boolean> {
  if (user && String(user.email || '').trim().toLowerCase() === ADMIN_EMAIL) {
    await testFirestoreConnection(true).catch(() => false);
    const admRef = doc(firestoreDb, 'admins', user.uid);
    await setDoc(
      admRef,
      {
        uid: user.uid,
        email: ADMIN_EMAIL,
        grantedAt: serverTimestamp()
      },
      { merge: true }
    );
    await syncSiteConfigToFirestore(state.siteConfig).catch(() => false);
    await syncLocalDataToDatabase({ silent: true }).catch(() => {});
    emitState();
    return true;
  }
  throw new Error('Signed-in Google account is not the designated admin (syndkyaw@gmail.com).');
}

async function verifyAdminWithGoogle(options?: {
  allowRedirect?: boolean;
  resumeKey?: string;
}): Promise<boolean> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account', login_hint: ADMIN_EMAIL });
  try {
    const result = await signInWithPopup(firebaseAuth, provider);
    return await finalizeGoogleAdminUser(result.user);
  } catch (err: any) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    const host = typeof window !== 'undefined' && window.location ? window.location.hostname : 'jiede-edu.com';

    if (code === 'auth/unauthorized-domain' || /unauthorized-domain/i.test(msg)) {
      const domainErr: any = new Error(
        `Domain "${host}" is not yet authorized in Firebase Auth. Add "${host}" (and "www.jiede-edu.com") under Firebase Console → Authentication → Settings → Authorized domains, then retry.`
      );
      domainErr.code = 'auth/unauthorized-domain';
      domainErr.unauthorizedDomain = host;
      throw domainErr;
    }

    const isMobileOrPopupBlocked =
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment' ||
      code === 'auth/cancelled-popup-request' ||
      (code === 'auth/popup-closed-by-user' &&
        typeof navigator !== 'undefined' &&
        /iPad|iPhone|iPod|Macintosh.*Mobile|Safari/i.test(navigator.userAgent || '') &&
        !/Chrome|CriOS|Edg/i.test(navigator.userAgent || ''));

    if (isMobileOrPopupBlocked && options?.allowRedirect !== false) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem('jiede_admin_redirect_pending', String(options?.resumeKey || 'upload_drafts'));
        }
      } catch {}
      await signInWithRedirect(firebaseAuth, provider);
      return false;
    }

    console.error('Google Admin verification error:', err);
    throw err;
  }
}

async function handleAdminGoogleRedirectResult(): Promise<void> {
  try {
    const res = await getRedirectResult(firebaseAuth);
    if (!res || !res.user) return;
    const ok = await finalizeGoogleAdminUser(res.user);
    if (ok && typeof window !== 'undefined') {
      let resumeKey = '';
      try {
        resumeKey = sessionStorage.getItem('jiede_admin_redirect_pending') || '';
        sessionStorage.removeItem('jiede_admin_redirect_pending');
      } catch {}
      if (typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('linguapath-admin-verified', {
            detail: { fromRedirect: true, resumeKey }
          })
        );
      }
    }
  } catch (err) {
    console.warn('Google Admin redirect completion note:', err);
  }
}

async function adminUpdateUserDetails(
  userId: string,
  updates: {
    username?: string;
    email?: string;
    phoneNumber?: string;
    dob?: string;
    role?: UserRole;
    accountStatus?: AccountStatus;
    membershipStatus?: UserProfile['membershipStatus'];
    membershipPlan?: UserProfile['membershipPlan'];
    membershipExpiresAt?: string;
    subscribedLessonIds?: string[];
    subscribedCourses?: string[];
    practiceLessonIds?: string[];
    practiceCourses?: string[];
    isNewUser?: boolean;
  }
): Promise<{ _githubSynced?: boolean; githubSync?: any; _firestoreSynced?: boolean; _savedLocallyOnly?: boolean }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(userId)}`, {
        method: 'PUT',
        body: JSON.stringify(updates)
      });
      if (res.ok && res.data?.success) {
        const rawMatchedProf = (res.data.user ||
          (res.data.allUsers || []).find((u: UserProfile) => u.uid === userId)) as UserProfile | null;
        const ghSynced = Boolean(res.data.githubSync?.ok);
        const overlay = readOverlayStore();
        const existingRec = overlay.users[userId] || baseWorkbookStore.users[userId];
        const earliestReg = pickEarliestRegistrationIso(
          existingRec?.profile?.registeredAt,
          existingRec?.profile?.createdAt,
          rawMatchedProf?.registeredAt,
          rawMatchedProf?.createdAt
        );
        const matchedProf: UserProfile | null = rawMatchedProf
          ? {
              ...rawMatchedProf,
              createdAt: earliestReg || rawMatchedProf.createdAt || existingRec?.profile?.createdAt || '',
              ...(earliestReg ? { registeredAt: earliestReg } : {})
            }
          : null;
        if (matchedProf) {
          overlay.users[userId] = {
            profile: { ...matchedProf },
            passwordHash: existingRec?.passwordHash || '',
            _adminEditedLocal: true,
            _pendingGithubSync: !ghSynced,
            _githubSyncedAt: ghSynced ? Date.now() : 0
          };
          writeOverlayStore(overlay);
        }
        applyAdminMutationPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);
        const fsMirrored = matchedProf
          ? await mirrorAdminApprovalToFirestore(null, matchedProf, 'approved', '').catch(() => false)
          : false;
        emitState();
        return {
          _githubSynced: ghSynced,
          githubSync: res.data.githubSync || null,
          _firestoreSynced: fsMirrored,
          _savedLocallyOnly: false
        };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Failed to update user details in database & Excel.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  // Fallback without VPN / offline: update local store + mirror to Firestore so changes persist & export cleanly
  const dataset = getMergedDataset();
  const existingEntry = dataset.users[userId];
  if (!existingEntry?.profile) {
    throw new Error('Could not find target user account locally.');
  }
  const targetEmail = String(updates.email !== undefined ? updates.email : existingEntry.profile.email).trim().toLowerCase();
  const isPrimaryAdminTarget = targetEmail === ADMIN_EMAIL || existingEntry.profile.email.toLowerCase() === ADMIN_EMAIL;
  const isSelfTarget = state.user?.uid === userId || state.user?.email?.toLowerCase() === existingEntry.profile.email.toLowerCase();
  const nextRole = updates.role !== undefined ? normalizeUserRole(updates.role, targetEmail) : normalizeUserRole(existingEntry.profile.role, targetEmail);
  const nextAccStatus = updates.accountStatus !== undefined
    ? normalizeAccountStatus(updates.accountStatus, targetEmail)
    : normalizeAccountStatus(existingEntry.profile.accountStatus, targetEmail);
  if ((isPrimaryAdminTarget || isSelfTarget) && nextRole !== 'admin') {
    throw new Error('Primary admin or your own active admin account cannot be demoted.');
  }
  if ((isPrimaryAdminTarget || isSelfTarget) && nextAccStatus === 'inactive') {
    throw new Error('Primary admin or your own active account cannot be set to Inactive.');
  }

  let nextExpiry = updates.membershipExpiresAt !== undefined
    ? normalizeExcelDob(updates.membershipExpiresAt)
    : normalizeExcelDob(existingEntry.profile.membershipExpiresAt);
  let requestedMemStatus = updates.membershipStatus !== undefined
    ? normalizeMembershipStatus(updates.membershipStatus)
    : normalizeMembershipStatus(existingEntry.profile.membershipStatus);
  if (updates.membershipStatus !== undefined) {
    const expDays = getDaysUntilExpiry(nextExpiry);
    if (requestedMemStatus === 'active' && expDays !== null && expDays < 0) {
      nextExpiry = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    } else if (requestedMemStatus === 'grace_period' && (expDays === null || expDays < 0)) {
      nextExpiry = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    }
  }
  const life = evaluateMembershipLifecycle(requestedMemStatus, nextExpiry);

  const earliestRegLocal = pickEarliestRegistrationIso(
    existingEntry.profile.registeredAt,
    existingEntry.profile.createdAt
  );
  const nowFallbackIso = new Date().toISOString();
  const hasMembershipMutation =
    updates.membershipStatus !== undefined ||
    updates.membershipPlan !== undefined ||
    updates.membershipExpiresAt !== undefined ||
    updates.subscribedLessonIds !== undefined ||
    updates.subscribedCourses !== undefined ||
    updates.practiceLessonIds !== undefined ||
    updates.practiceCourses !== undefined;
  const resolvedMemUpdatedAt = hasMembershipMutation
    ? nowFallbackIso
    : String(existingEntry.profile.membershipUpdatedAt || '').trim();
  const updatedProf: UserProfile = {
    ...existingEntry.profile,
    ...(updates.username !== undefined ? { username: String(updates.username).trim().slice(0, 60) } : {}),
    email: targetEmail.slice(0, 160),
    ...(updates.phoneNumber !== undefined ? { phoneNumber: String(updates.phoneNumber).trim().slice(0, 32) } : {}),
    ...(updates.dob !== undefined ? { dob: normalizeExcelDob(updates.dob) } : {}),
    role: nextRole,
    accountStatus: nextAccStatus,
    membershipStatus: life.status,
    daysUntilExpiry: life.daysRemaining,
    ...(updates.membershipPlan !== undefined ? { membershipPlan: updates.membershipPlan } : {}),
    membershipExpiresAt: nextExpiry,
    ...(resolvedMemUpdatedAt ? { membershipUpdatedAt: resolvedMemUpdatedAt } : {}),
    ...(updates.subscribedLessonIds !== undefined ? { subscribedLessonIds: updates.subscribedLessonIds } : {}),
    ...(updates.subscribedCourses !== undefined ? { subscribedCourses: updates.subscribedCourses } : {}),
    ...(updates.practiceLessonIds !== undefined ? { practiceLessonIds: updates.practiceLessonIds } : {}),
    ...(updates.practiceCourses !== undefined ? { practiceCourses: updates.practiceCourses } : {}),
    ...(updates.isNewUser !== undefined ? { isNewUser: Boolean(updates.isNewUser) } : {}),
    createdAt: earliestRegLocal || existingEntry.profile.createdAt || '',
    ...(earliestRegLocal ? { registeredAt: earliestRegLocal } : {}),
    updatedAt: nowFallbackIso
  };
  const ov = readOverlayStore();
  ov.users[userId] = {
    profile: updatedProf,
    passwordHash: existingEntry.passwordHash || ov.users[userId]?.passwordHash || '',
    _adminEditedLocal: true,
    _pendingGithubSync: true,
    _githubSyncedAt: 0
  };
  writeOverlayStore(ov);
  if (baseWorkbookStore.users[userId]) {
    baseWorkbookStore.users[userId].profile = { ...updatedProf };
  }
  const fsMirrored = await mirrorAdminApprovalToFirestore(null, updatedProf, 'approved', '').catch(() => false);
  syncMemoryFromDataset(getMergedDataset());
  emitState();
  return { _githubSynced: false, _firestoreSynced: fsMirrored, _savedLocallyOnly: !fsMirrored };
}

async function markUserReviewedAdmin(userId: string): Promise<boolean> {
  if (!userId || !state.user || !getComputedAdmin()) return false;
  const cleanUid = String(userId).trim();
  if (!cleanUid) return false;

  const existingInState = state.allUsers.find((u) => u && u.uid === cleanUid) || null;
  const dataset = getMergedDataset();
  const existingEntry = dataset.users[cleanUid];
  const targetProf = existingInState || existingEntry?.profile || null;
  if (!targetProf || !targetProf.isNewUser) return false;

  // 1. Optimistically clear ONLY isNewUser in memory & local caches while preserving membership state & sync flags
  const nowIso = new Date().toISOString();
  const earliestRegReview = pickEarliestRegistrationIso(
    targetProf.registeredAt,
    targetProf.createdAt,
    existingEntry?.profile?.registeredAt,
    existingEntry?.profile?.createdAt
  );
  const clearedProf: UserProfile = {
    ...targetProf,
    isNewUser: false,
    createdAt: earliestRegReview || targetProf.createdAt || '',
    ...(earliestRegReview ? { registeredAt: earliestRegReview } : {}),
    updatedAt: nowIso
  };
  state.allUsers = state.allUsers.map((u) => (u && u.uid === cleanUid ? { ...u, isNewUser: false, createdAt: clearedProf.createdAt, ...(earliestRegReview ? { registeredAt: earliestRegReview } : {}), updatedAt: nowIso } : u));
  if (baseWorkbookStore.users[cleanUid]?.profile) {
    baseWorkbookStore.users[cleanUid].profile = { ...baseWorkbookStore.users[cleanUid].profile, isNewUser: false, createdAt: clearedProf.createdAt, ...(earliestRegReview ? { registeredAt: earliestRegReview } : {}), updatedAt: nowIso };
  }
  const ov = readOverlayStore();
  const prevOvRec = ov.users[cleanUid];
  ov.users[cleanUid] = {
    ...(prevOvRec || {}),
    profile: clearedProf,
    passwordHash: existingEntry?.passwordHash || prevOvRec?.passwordHash || '',
    _adminEditedLocal: true,
    _pendingGithubSync: prevOvRec?._pendingGithubSync ?? true,
    _githubSyncedAt: prevOvRec?._githubSyncedAt ?? 0
  };
  writeOverlayStore(ov);
  emitState();

  // 2. Persist isNewUser: false to backend API (Node/Worker + users.xlsx) WITHOUT wiping membership overlay shields
  let persistedRemote = false;
  let ghSynced = false;
  try {
    const { hasBackend } = getBackendBridge();
    const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
    if (hasBackend && hasToken) {
      const res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(cleanUid)}`, {
        method: 'PUT',
        body: JSON.stringify({ isNewUser: false })
      });
      if (res.ok && res.data?.success) {
        persistedRemote = true;
        ghSynced = Boolean(res.data.githubSync?.ok);
        const cleanOv = readOverlayStore();
        const curOvRec = cleanOv.users[cleanUid];
        const freshMergedProf =
          state.allUsers.find((u) => u && u.uid === cleanUid) ||
          (res.data.user as UserProfile | undefined) ||
          curOvRec?.profile ||
          clearedProf;
        const postReg = pickEarliestRegistrationIso(
          earliestRegReview,
          freshMergedProf.registeredAt,
          freshMergedProf.createdAt
        );
        if (curOvRec) {
          cleanOv.users[cleanUid] = {
            ...curOvRec,
            profile: {
              ...freshMergedProf,
              isNewUser: false,
              createdAt: postReg || freshMergedProf.createdAt || '',
              ...(postReg ? { registeredAt: postReg } : {})
            },
            _pendingGithubSync: curOvRec._pendingGithubSync ? !ghSynced : !ghSynced,
            _githubSyncedAt: ghSynced ? Date.now() : Number(curOvRec._githubSyncedAt) || 0
          };
          writeOverlayStore(cleanOv);
        }
        applyAdminMutationPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);
        emitState();
      }
    }
  } catch {
    // non-fatal, local overlay retains reviewed state
  }

  // 3. Mirror isNewUser: false to Firestore without overwriting newer membership edits
  try {
    const latestProf = state.allUsers.find((u) => u && u.uid === cleanUid) || clearedProf;
    const mirrorReg = pickEarliestRegistrationIso(
      earliestRegReview,
      latestProf.registeredAt,
      latestProf.createdAt
    );
    const mirrored = await mirrorAdminApprovalToFirestore(
      null,
      {
        ...latestProf,
        isNewUser: false,
        createdAt: mirrorReg || latestProf.createdAt || '',
        ...(mirrorReg ? { registeredAt: mirrorReg } : {})
      },
      'approved',
      ''
    ).catch(() => false);
    if (mirrored) persistedRemote = true;
  } catch {
    // non-fatal Firestore mirror
  }

  return persistedRemote;
}

async function updateProfileDetails(params: {
  username: string;
  phoneNumber: string;
  dob: string;
}): Promise<{ profile: UserProfile; _savedLocallyOnly?: boolean }> {
  if (!ensureActiveSessionFromBridge() || !state.user || !state.profile) {
    throw new Error('Please sign in first.');
  }
  const cleanUsername = String(params.username || '').trim().slice(0, 60);
  const cleanPhone = String(params.phoneNumber || '').trim().slice(0, 32);
  const cleanDob = normalizeExcelDob(params.dob);
  if (!cleanUsername) throw new Error('User Name cannot be empty.');

  const nowIso = new Date().toISOString();
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken() : false);

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(
        '/api/auth/profile',
        {
          method: 'PUT',
          body: JSON.stringify({
            username: cleanUsername,
            phoneNumber: cleanPhone,
            dob: cleanDob
          })
        },
        { retries: 1, timeoutMs: 10000 }
      );
      if (res.ok && res.data?.success && res.data?.profile) {
        const serverProf = res.data.profile as UserProfile;
        const ov = readOverlayStore();
        const curOv = ov.users[serverProf.uid];
        const nextProf = mergeProfilesEntitlementSafe(
          serverProf,
          state.profile,
          Boolean(curOv?._adminEditedLocal),
          Boolean(curOv?._pendingGithubSync)
        );
        state.profile = {
          ...nextProf,
          username: serverProf.username || cleanUsername,
          phoneNumber: serverProf.phoneNumber ?? cleanPhone,
          dob: serverProf.dob ?? cleanDob
        };
        if (state.user) state.user.displayName = state.profile.username;
        if (ov.users[state.profile.uid]) {
          delete ov.users[state.profile.uid]._pendingProfileSync;
          ov.users[state.profile.uid].profile = { ...state.profile };
          writeOverlayStore(ov);
        }
        syncBaseWorkbookFromServerPayload({ profile: state.profile });
        saveSessionCache();
        void syncUserProfileToFirestore(state.profile);
        emitState();
        return { profile: state.profile, _savedLocallyOnly: false };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Could not update profile.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  // Fallback: save locally in overlay and queue for automatic cloud sync when server is reachable
  const earliestLocalReg = pickEarliestRegistrationIso(state.profile.registeredAt, state.profile.createdAt);
  const updatedLocalProfile: UserProfile = {
    ...state.profile,
    username: cleanUsername,
    phoneNumber: cleanPhone,
    dob: cleanDob,
    createdAt: earliestLocalReg || state.profile.createdAt || '',
    ...(earliestLocalReg ? { registeredAt: earliestLocalReg } : {}),
    updatedAt: nowIso
  };
  const overlay = readOverlayStore();
  const existingEntry = overlay.users[updatedLocalProfile.uid];
  const baseEntry = baseWorkbookStore.users[updatedLocalProfile.uid];
  overlay.users[updatedLocalProfile.uid] = {
    profile: updatedLocalProfile,
    passwordHash: existingEntry?.passwordHash || baseEntry?.passwordHash || '',
    _pendingProfileSync: true
  };
  writeOverlayStore(overlay);

  state.profile = updatedLocalProfile;
  if (state.user) state.user.displayName = updatedLocalProfile.username;
  saveSessionCache();
  void syncUserProfileToFirestore(updatedLocalProfile);
  emitState();
  return { profile: updatedLocalProfile, _savedLocallyOnly: true };
}

let learningStateSyncTimer: ReturnType<typeof setTimeout> | null = null;
let learningStateInFlight = false;
let learningStateDirtyAfterFlight = false;

function getLearningState(): LearningStateSnapshot {
  const uid = String(state.profile?.uid || state.user?.uid || '').trim();
  if (uid && state.profile) {
    const cached = readLocalLearningStateCache(uid);
    const merged = mergeLearningStateFields(state.profile, cached);
    const videoProgress = parseVideoProgressMap(merged.videoProgressJson);
    const lessonProgress = parseLessonProgressMap(merged.lessonProgressJson);
    return {
      lastLessonId: merged.lastLessonId,
      lastLessonTab: merged.lastLessonTab,
      lastLessonVideoIndex: merged.lastLessonVideoIndex,
      videoProgress,
      videoProgressJson: merged.videoProgressJson,
      lessonProgress,
      lessonProgressJson: merged.lessonProgressJson,
      srsJson: merged.srsJson,
      lastLessonUpdatedAt: merged.lastLessonUpdatedAt
    };
  }
  const guestCached = readLocalLearningStateCache('guest');
  if (guestCached) return guestCached;
  return {
    lastLessonId: '',
    lastLessonTab: '',
    lastLessonVideoIndex: 0,
    videoProgress: {},
    videoProgressJson: '{}',
    lessonProgress: {},
    lessonProgressJson: '{}',
    srsJson: '{}',
    lastLessonUpdatedAt: ''
  };
}

function getLessonProgressMap(): LessonProgressMap {
  const ls = getLearningState();
  let map = parseLessonProgressMap(ls.lessonProgressJson);
  const uid = String(state.user?.uid || state.profile?.uid || '').trim();
  const ovProg = uid ? readOverlayStore().progress?.[uid] || null : null;
  const rawProg = uid ? pickBestUserProgress(uid, state.userProgress, ovProg) : null;
  if (rawProg?.skillProgress) {
    for (const [lid, entry] of Object.entries(rawProg.skillProgress)) {
      if (entry?.tabProgress) {
        const merged = mergeLessonProgressEntries(map[lid], entry.tabProgress);
        if (merged) map[lid] = merged;
      }
    }
  }
  if (Array.isArray(rawProg?.completedLessonIds)) {
    for (const lid of rawProg.completedLessonIds) {
      const cleanLid = String(lid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
      if (!cleanLid) continue;
      const existing = map[cleanLid];
      const totalTabs = Number(existing?.totalTabs) || 6;
      const allTabs = CLIENT_LESSON_TAB_ORDER.slice(0, totalTabs);
      const merged = mergeLessonProgressEntries(existing, {
        completedTabs: allTabs,
        totalTabs,
        highestUnlockedTab: allTabs[allTabs.length - 1] || 'speaking',
        lastCompletedTab: allTabs[allTabs.length - 1] || 'speaking',
        progressPct: 100,
        isCompleted: true,
        updatedAt: rawProg.updatedAt || ls.lastLessonUpdatedAt || ''
      });
      if (merged) map[cleanLid] = merged;
    }
  }
  return map;
}

async function flushLearningStateToCloud(): Promise<void> {
  if (!state.profile?.uid) return;
  if (learningStateInFlight) {
    learningStateDirtyAfterFlight = true;
    return;
  }
  learningStateInFlight = true;
  try {
    const targetUid = state.profile.uid;
    const snap = getLearningState();
    const profileSnapshot: UserProfile = {
      ...state.profile,
      lastLessonId: snap.lastLessonId,
      lastLessonTab: snap.lastLessonTab,
      lastLessonVideoIndex: snap.lastLessonVideoIndex,
      videoProgressJson: snap.videoProgressJson,
      lessonProgressJson: snap.lessonProgressJson,
      srsJson: snap.srsJson,
      lastLessonUpdatedAt: snap.lastLessonUpdatedAt || new Date().toISOString()
    };

    // 1. Primary cloud relay: Firebase Firestore users/{uid} (works with & without VPN)
    void syncLearningStateToFirestore(profileSnapshot);

    // 2. Backend user table sync: Cloudflare D1 / local Express server
    const { hasBackend } = getBackendBridge();
    const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
    if (hasBackend && hasToken) {
      const res = await backendApiFetch(
        '/api/auth/learning-state',
        {
          method: 'PUT',
          body: JSON.stringify({
            lastLessonId: snap.lastLessonId,
            lastLessonTab: snap.lastLessonTab,
            lastLessonVideoIndex: snap.lastLessonVideoIndex,
            videoProgressJson: snap.videoProgressJson,
            lessonProgressJson: snap.lessonProgressJson,
            srsJson: snap.srsJson,
            lastLessonUpdatedAt: snap.lastLessonUpdatedAt || new Date().toISOString()
          })
        },
        { retries: 0, timeoutMs: 8000 }
      ).catch(() => null);

      if (res?.ok && res.data?.success && res.data?.profile && state.profile?.uid === targetUid) {
        const serverProf = res.data.profile as UserProfile;
        const ov = readOverlayStore();
        const curOv = ov.users[targetUid];
        const merged = {
          ...mergeProfilesEntitlementSafe(
            serverProf,
            state.profile,
            Boolean(curOv?._adminEditedLocal),
            Boolean(curOv?._pendingGithubSync)
          ),
          ...mergeLearningStateFields(serverProf, state.profile)
        };
        state.profile = merged;
        if (ov.users[targetUid]) {
          ov.users[targetUid].profile = { ...merged };
          delete ov.users[targetUid]._pendingLearningStateSync;
          writeOverlayStore(ov);
        }
        syncBaseWorkbookFromServerPayload({ profile: merged });
        saveSessionCache();
      }
    }
  } finally {
    learningStateInFlight = false;
    if (learningStateDirtyAfterFlight) {
      learningStateDirtyAfterFlight = false;
      void flushLearningStateToCloud();
    }
  }
}

async function saveLearningState(
  patch: {
    lastLessonId?: string;
    lastLessonTab?: string;
    lastLessonVideoIndex?: number;
    videoProgress?: VideoProgressMap;
    videoProgressJson?: string;
    videoProgressPatch?: {
      lessonId: string;
      videoKey: string;
      status: 'in_progress' | 'complete' | 'new';
      maxPct?: number;
    };
    lessonProgress?: LessonProgressMap;
    lessonProgressJson?: string;
    srsJson?: string;
    lessonProgressPatch?: {
      lessonId: string;
      entry: LessonTabProgress;
    };
    clearVideoLessonId?: string;
    clearLastLesson?: boolean;
  },
  options: { immediate?: boolean; silent?: boolean } = {}
): Promise<LearningStateSnapshot> {
  const nowIso = new Date().toISOString();
  const current = getLearningState();
  let nextProgress = { ...current.videoProgress };
  let nextLessonProgress = { ...current.lessonProgress };
  let nextSrsJson = current.srsJson || '{}';

  if (patch.videoProgress || patch.videoProgressJson) {
    nextProgress = mergeVideoProgressMaps(
      nextProgress,
      patch.videoProgress !== undefined ? patch.videoProgress : patch.videoProgressJson
    );
  }
  if (patch.lessonProgress || patch.lessonProgressJson) {
    nextLessonProgress = mergeLessonProgressMaps(
      nextLessonProgress,
      patch.lessonProgress !== undefined ? patch.lessonProgress : patch.lessonProgressJson
    );
  }
  if (patch.srsJson !== undefined) {
    nextSrsJson = mergeSrsStateJson(nextSrsJson, patch.srsJson);
  }
  if (patch.lessonProgressPatch) {
    const cleanLid = String(patch.lessonProgressPatch.lessonId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .slice(0, 128);
    if (cleanLid && patch.lessonProgressPatch.entry) {
      const normalized = normalizeLessonProgressEntryClient({
        ...patch.lessonProgressPatch.entry,
        updatedAt: patch.lessonProgressPatch.entry.updatedAt || nowIso
      });
      if (normalized) {
        const merged = mergeLessonProgressEntries(nextLessonProgress[cleanLid], normalized);
        if (merged) nextLessonProgress[cleanLid] = merged;
      }
    }
  }
  if (patch.clearVideoLessonId) {
    const rawTarget = String(patch.clearVideoLessonId || '').trim();
    const targetNorm = normalizeLessonIdKey(rawTarget);
    const matchingKeys = Object.keys(nextProgress).filter(
      (k) => k === rawTarget || (targetNorm && normalizeLessonIdKey(k) === targetNorm)
    );
    const keysToReset = matchingKeys.length > 0 ? matchingKeys : (rawTarget ? [rawTarget] : []);
    for (const lk of keysToReset) {
      const existingVidMap = nextProgress[lk] || {};
      const vidKeys = Object.keys(existingVidMap);
      const resetVidMap: Record<string, VideoWatchEntry> = {};
      (vidKeys.length > 0 ? vidKeys : ['0']).forEach((vk) => {
        resetVidMap[vk] = { status: 'new', maxPct: 0, updatedAt: nowIso };
      });
      nextProgress[lk] = resetVidMap;
    }
  }
  if (patch.videoProgressPatch) {
    const vp = patch.videoProgressPatch;
    const cleanLessonId = String(vp.lessonId || '').trim().slice(0, 128);
    const cleanVideoKey = String(vp.videoKey ?? '').trim().slice(0, 80);
    if (cleanLessonId && cleanVideoKey) {
      const existingEntry = nextProgress[cleanLessonId]?.[cleanVideoKey];
      const existingMs = parseIsoTimestamp(existingEntry?.updatedAt);
      let nextStatus: 'complete' | 'in_progress' | 'new';
      let nextPct = 0;
      if (vp.status === 'new') {
        nextStatus = 'new';
        nextPct = 0;
      } else {
        const wasComplete = existingEntry?.status === 'complete' && existingMs >= 0;
        nextStatus = wasComplete || vp.status === 'complete' ? 'complete' : 'in_progress';
        const incomingPct = Number.isFinite(Number(vp.maxPct))
          ? Math.max(0, Math.min(100, Math.round(Number(vp.maxPct))))
          : (nextStatus === 'complete' ? 100 : 0);
        nextPct = Math.min(100, Math.max(existingEntry?.maxPct || 0, incomingPct, nextStatus === 'complete' ? 90 : 0));
      }
      nextProgress = {
        ...nextProgress,
        [cleanLessonId]: {
          ...(nextProgress[cleanLessonId] || {}),
          [cleanVideoKey]: {
            status: nextStatus,
            maxPct: nextPct,
            updatedAt: nowIso
          }
        }
      };
    }
  }

  const nextLastLessonId = patch.clearLastLesson
    ? ''
    : patch.lastLessonId !== undefined
      ? String(patch.lastLessonId || '').trim().slice(0, 128)
      : current.lastLessonId;
  const nextLastLessonTab = patch.clearLastLesson
    ? ''
    : patch.lastLessonTab !== undefined
      ? normalizeLearningTab(patch.lastLessonTab)
      : current.lastLessonTab;
  const nextLastLessonVideoIndex = patch.clearLastLesson
    ? 0
    : patch.lastLessonVideoIndex !== undefined
      ? normalizeLearningVideoIndex(patch.lastLessonVideoIndex)
      : current.lastLessonVideoIndex;

  const nextVideoProgressJson = serializeVideoProgressMap(nextProgress);
  const nextLessonProgressJson = serializeLessonProgressMap(nextLessonProgress);
  const nextSnap: LearningStateSnapshot = {
    lastLessonId: nextLastLessonId,
    lastLessonTab: nextLastLessonTab,
    lastLessonVideoIndex: nextLastLessonVideoIndex,
    videoProgress: nextProgress,
    videoProgressJson: nextVideoProgressJson,
    lessonProgress: nextLessonProgress,
    lessonProgressJson: nextLessonProgressJson,
    srsJson: nextSrsJson,
    lastLessonUpdatedAt: nowIso
  };

  const uid = String(state.profile?.uid || state.user?.uid || '').trim();
  writeLocalLearningStateCache(uid || 'guest', nextSnap);

  if (uid && state.profile) {
    const updatedProfile: UserProfile = {
      ...state.profile,
      lastLessonId: nextSnap.lastLessonId,
      lastLessonTab: nextSnap.lastLessonTab,
      lastLessonVideoIndex: nextSnap.lastLessonVideoIndex,
      videoProgressJson: nextSnap.videoProgressJson,
      lessonProgressJson: nextSnap.lessonProgressJson,
      srsJson: nextSnap.srsJson,
      lastLessonUpdatedAt: nextSnap.lastLessonUpdatedAt,
      updatedAt: nowIso
    };
    state.profile = updatedProfile;
    const ov = readOverlayStore();
    const prevOv = ov.users[uid];
    const baseRec = baseWorkbookStore.users[uid];
    ov.users[uid] = {
      profile: updatedProfile,
      passwordHash: prevOv?.passwordHash || baseRec?.passwordHash || '',
      _syncedToBackend: Boolean(prevOv?._syncedToBackend),
      _pendingProfileSync: Boolean(prevOv?._pendingProfileSync),
      _pendingLearningStateSync: true
    };
    writeOverlayStore(ov);
    saveSessionCache();
    if (!options.silent) {
      emitState();
    }

    if (options.immediate) {
      if (learningStateSyncTimer) {
        clearTimeout(learningStateSyncTimer);
        learningStateSyncTimer = null;
      }
      await flushLearningStateToCloud();
    } else {
      if (learningStateSyncTimer) clearTimeout(learningStateSyncTimer);
      learningStateSyncTimer = setTimeout(() => {
        learningStateSyncTimer = null;
        void flushLearningStateToCloud();
      }, 1200);
    }
  }

  return nextSnap;
}

async function submitSubscriptionRequest(params: {
  planType: 'monthly' | 'annual' | 'per_lesson' | 'course' | 'practice_lesson' | 'practice_course' | 'live_class';
  lessonId?: string;
  courseName?: string;
  lessonTitle?: string;
  amountLabel?: string;
  contactChannel: 'email' | 'viber' | 'telegram';
  contactHandle: string;
  note?: string;
  voucherCode?: string;
  includeLiveClass?: boolean;
  liveGroupTier?: 'A' | 'B' | 'C' | '';
}): Promise<SubscriptionRequest & { _savedLocallyOnly?: boolean; githubSynced?: boolean }> {
  if (!ensureActiveSessionFromBridge() || !state.user || !state.profile) {
    if (!explicitLoggedOutFlag) {
      await recoverAuthFromMirrorsIfNeeded().catch(() => false);
      ensureActiveSessionFromBridge();
    }
  }
  if (!state.user || !state.profile) {
    throw new Error('Please sign in first.');
  }
  const rawPlan = String(params.planType || 'course').trim().toLowerCase();
  const planType: SubscriptionRequest['planType'] =
    rawPlan === 'annual' ||
    rawPlan === 'monthly' ||
    rawPlan === 'per_lesson' ||
    rawPlan === 'practice_lesson' ||
    rawPlan === 'practice_course' ||
    rawPlan === 'live_class' ||
    rawPlan === 'course'
      ? rawPlan
      : 'course';
  const cleanCourse = params.courseName ? normalizeCourseName(params.courseName) : 'HSK 2';
  if (planType === 'practice_lesson' && params.lessonId && validExercisesLoaded && !lessonHasExercises(params.lessonId)) {
    throw new Error('Practice Only is unavailable because this lesson has no exercises.');
  }
  if (planType === 'practice_course' && validExercisesLoaded && !courseHasExercises(cleanCourse)) {
    throw new Error('Practice Only is unavailable because this course has no exercises yet.');
  }
  const resolvedLessonPricing = params.lessonId
    ? getLessonPricing({ id: params.lessonId, course: cleanCourse })
    : null;
  const resolvedPracticeAmt =
    planType === 'practice_lesson'
      ? resolvedLessonPricing
        ? resolvedLessonPricing.practicePrice
        : getDefaultPracticePrice()
      : getCoursePracticePrice(cleanCourse);
  const defaultTitle =
    planType === 'course'
      ? `${cleanCourse} Full Course`
      : planType === 'practice_course'
      ? `${cleanCourse} Course (Practice Only)`
      : planType === 'practice_lesson'
      ? 'Single Lesson (Practice Only)'
      : planType === 'per_lesson'
      ? 'Single Lesson Pass'
      : planType === 'annual'
      ? 'Annual All-Access'
      : 'Monthly All-Access';
  const defaultAmt =
    planType === 'course'
      ? `${Number(getCoursePrice(cleanCourse)).toLocaleString('en-US')} Kyat`
      : planType === 'practice_course' || planType === 'practice_lesson'
      ? `${Number(resolvedPracticeAmt).toLocaleString('en-US')} Kyat`
      : planType === 'per_lesson'
      ? `${Number(resolvedLessonPricing?.price || getDefaultLessonPrice()).toLocaleString('en-US')} Kyat`
      : planType === 'annual'
      ? '$149 / yr'
      : '$19 / mo';

  const cleanLessonId = params.lessonId ? sanitizeDocId(params.lessonId) : '';
  const cleanLessonTitle = String(params.lessonTitle || '').trim() || defaultTitle;
  const cleanAmountLabel = String(params.amountLabel || '').trim() || defaultAmt;
  const cleanChannel: 'email' | 'viber' | 'telegram' =
    params.contactChannel === 'email' ? 'email' : params.contactChannel === 'viber' ? 'viber' : 'telegram';
  const cleanHandle = String(params.contactHandle || '').trim();
  const cleanNote = String(params.note || '').trim().slice(0, 400);
  if (!cleanHandle) {
    throw new Error('Please provide your email or Telegram contact handle.');
  }

  const requestId = `req_${generateRandomHex(6)}`;
  const nowIso = new Date().toISOString();
  const studentUid = state.profile.uid || state.user.uid;
  const baseDraft: SubscriptionRequest = {
    requestId,
    userId: studentUid,
    studentUid,
    username: state.profile.username || state.user.displayName || 'Learner',
    userEmail: state.profile.email || state.user.email || '',
    userPhone: state.profile.phoneNumber || '',
    planType,
    lessonId: cleanLessonId,
    courseName: cleanCourse,
    lessonTitle: cleanLessonTitle,
    amountLabel: cleanAmountLabel,
    contactChannel: cleanChannel,
    contactHandle: cleanHandle,
    note: cleanNote,
    status: 'pending',
    adminNote: '',
    createdAt: nowIso,
    updatedAt: nowIso
  };
  const { hasBackend } = getBackendBridge();
  let hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  let backendAuthFailed = Boolean(hasBackend && !hasToken);
  let lastFailureDetail = backendAuthFailed
    ? 'Your sign-in session expired. Please sign in once to stay signed in for 30 days.'
    : '';

  const cleanVoucherCode = String(params.voucherCode || '').trim().toUpperCase().slice(0, 40);
  const cleanIncludeLive = Boolean(planType === 'live_class' || params.includeLiveClass);
  const cleanLiveTier = ['A', 'B', 'C'].includes(String(params.liveGroupTier || '').toUpperCase())
    ? String(params.liveGroupTier || '').toUpperCase()
    : '';
  if (hasBackend && hasToken) {
    const reqPayload = JSON.stringify({
      requestId,
      planType,
      lessonId: cleanLessonId,
      courseName: cleanCourse,
      lessonTitle: cleanLessonTitle,
      amountLabel: cleanAmountLabel,
      contactChannel: cleanChannel,
      contactHandle: cleanHandle,
      note: cleanNote,
      ...(cleanVoucherCode ? { voucherCode: cleanVoucherCode } : {}),
      ...(cleanIncludeLive ? { includeLiveClass: true, liveGroupTier: cleanLiveTier || 'A' } : {})
    });
    try {
      let res = await backendApiFetch(
        '/api/requests',
        { method: 'POST', body: reqPayload },
        { retries: 1, timeoutMs: 25000 }
      );
      if (!res.isHtml && res.status === 401 && res.data?.code !== 'session-superseded') {
        const recovered = await ensureServerToken({ forceRefresh: true }).catch(() => false);
        if (recovered) {
          hasToken = true;
          backendAuthFailed = false;
          lastFailureDetail = '';
          res = await backendApiFetch(
            '/api/requests',
            { method: 'POST', body: reqPayload },
            { retries: 0, timeoutMs: 25000 }
          );
        } else {
          backendAuthFailed = true;
          lastFailureDetail = String(res.data?.error || 'Your sign-in session expired (HTTP 401).');
        }
      }
      if (res.ok && res.data?.success && res.data?.request) {
        if (typeof res.data.token === 'string' && res.data.token.trim()) {
          setApiToken(res.data.token.trim());
        }
        applySessionPayload(res.data);
        const enrichedReq: SubscriptionRequest & {
          _savedLocallyOnly?: boolean;
          cloudflareSynced?: boolean;
          githubSynced?: boolean;
          firestoreSynced?: boolean;
        } = {
          ...(res.data.request as SubscriptionRequest),
          deliveredVia: 'api',
          cloudflareSynced: true,
          githubSynced: Boolean(res.data?.githubSync?.ok || res.data?.githubSync?.queued),
          _savedLocallyOnly: false
        };
        state.myRequests = state.myRequests.map((r) => (r.requestId === requestId ? enrichedReq : r));
        if (state.profile) {
          state.profile.pendingUnlockRequestsJson = buildPendingUnlockRequestsJsonForUser(state.myRequests);
        }
        // Mirror directly to Firebase only if an active Firebase session is available; otherwise Admin Write Ready mirrors D1 -> Firebase automatically
        if (state.profile && (firebaseAuth.currentUser || !firebasePasswordAuthDisabled)) {
          const fsMirrored = await syncSubscriptionRequestToFirestore(enrichedReq, state.profile, state.myRequests).catch(
            () => false
          );
          if (fsMirrored) {
            enrichedReq._firestoreSynced = true;
            enrichedReq.firestoreSynced = true;
            state.myRequests = state.myRequests.map((r) => (r.requestId === requestId ? enrichedReq : r));
          }
        }
        saveSessionCache();
        emitState();
        return enrichedReq;
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Could not submit subscription request.');
      }
      if (!res.isHtml && res.status === 401) {
        backendAuthFailed = true;
        lastFailureDetail = String(res.data?.error || 'Your sign-in session expired (HTTP 401).');
      } else {
        lastFailureDetail = String(res.data?.error || `Server error (HTTP ${res.status || 'unknown'}).`);
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
      lastFailureDetail = String(err?.message || 'Unable to connect to the server.');
    }
  }

  // Fallback when Cloudflare Worker fails: attempt Firebase Cloud Queue if supported, otherwise preserve locally for Retry with exact error detail
  const nextLocalRequests = [baseDraft, ...(state.myRequests || []).filter((r) => r.requestId !== requestId)];
  const nextPendingJson = buildPendingUnlockRequestsJsonForUser(nextLocalRequests);
  if (state.profile) {
    state.profile.pendingUnlockRequestsJson = nextPendingJson;
  }
  const fsSynced =
    firebaseAuth.currentUser || !firebasePasswordAuthDisabled
      ? await syncSubscriptionRequestToFirestore(baseDraft, state.profile, nextLocalRequests).catch(() => false)
      : false;
  const deliveredVia: 'firestore' | 'local' = fsSynced ? 'firestore' : 'local';
  const localReq: SubscriptionRequest & {
    _pendingServerSync?: boolean;
    _savedLocallyOnly?: boolean;
    cloudflareSynced?: boolean;
    firestoreSynced?: boolean;
    authRequired?: boolean;
    errorDetail?: string;
  } = {
    ...baseDraft,
    firestoreUid: fsSynced ? firebaseAuth.currentUser?.uid || '' : undefined,
    deliveredVia,
    _firestoreSynced: fsSynced,
    firestoreSynced: fsSynced,
    cloudflareSynced: false,
    _pendingServerSync: true,
    authRequired: Boolean(backendAuthFailed && !fsSynced),
    ...(!fsSynced && lastFailureDetail ? { errorDetail: lastFailureDetail } : {})
  };

  const overlay = readOverlayStore();
  overlay.requests[requestId] = { ...localReq };
  writeOverlayStore(overlay);

  state.myRequests = [localReq, ...(state.myRequests || []).filter((r) => r.requestId !== requestId)];
  if (state.profile) {
    state.profile.pendingUnlockRequestsJson = buildPendingUnlockRequestsJsonForUser(state.myRequests);
  }
  if (getComputedAdmin()) {
    state.allRequests = [localReq, ...(state.allRequests || []).filter((r) => r.requestId !== requestId)];
  }
  saveSessionCache();
  emitState();
  return { ...localReq, _savedLocallyOnly: !fsSynced };
}

async function cancelPendingRequest(requestId: string): Promise<{ _savedLocallyOnly?: boolean }> {
  if (!ensureActiveSessionFromBridge() || !state.user) {
    if (!explicitLoggedOutFlag) {
      await recoverAuthFromMirrorsIfNeeded().catch(() => false);
      ensureActiveSessionFromBridge();
    }
  }
  if (!state.user) throw new Error('Please sign in first.');
  const cleanId = String(requestId || '').trim();
  const overlayBefore = readOverlayStore();
  const localTarget = overlayBefore.requests[cleanId];
  const wasUnsyncedLocalOnly = Boolean(localTarget && localTarget._pendingServerSync);

  void cancelSubscriptionRequestInFirestore(cleanId).catch(() => {});
  const nextPendingAfterCancel = buildPendingUnlockRequestsJsonForUser(
    (state.myRequests || []).filter((r) => r.requestId !== cleanId),
    '',
    cleanId
  );
  if (state.profile) {
    state.profile.pendingUnlockRequestsJson = nextPendingAfterCancel;
    void syncUserPendingUnlocksToFirestore(state.profile, nextPendingAfterCancel).catch(() => {});
  }

  if (wasUnsyncedLocalOnly) {
    delete overlayBefore.requests[cleanId];
    writeOverlayStore(overlayBefore);
    state.myRequests = (state.myRequests || []).filter((r) => r.requestId !== cleanId);
    state.allRequests = (state.allRequests || []).filter((r) => r.requestId !== cleanId);
    saveSessionCache();
    emitState();
    return { _savedLocallyOnly: false };
  }

  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken() : false);

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/requests/${encodeURIComponent(cleanId)}`, {
        method: 'DELETE'
      });
      if (res.ok && res.data?.success) {
        const freshOv = readOverlayStore();
        delete freshOv.requests[cleanId];
        if (freshOv.cancelledRequestIds) delete freshOv.cancelledRequestIds[cleanId];
        writeOverlayStore(freshOv);
        applySessionPayload(res.data);
        if (state.profile) {
          state.profile.pendingUnlockRequestsJson = buildPendingUnlockRequestsJsonForUser(state.myRequests);
        }
        saveSessionCache();
        emitState();
        return { _savedLocallyOnly: false };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Could not cancel request.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  // Fallback without VPN / offline: cancel locally and queue deletion for server sync
  const overlay = readOverlayStore();
  delete overlay.requests[cleanId];
  if (!overlay.cancelledRequestIds) overlay.cancelledRequestIds = {};
  overlay.cancelledRequestIds[cleanId] = {
    requestId: cleanId,
    userId: state.user.uid,
    updatedAt: new Date().toISOString()
  };
  writeOverlayStore(overlay);
  if (baseWorkbookStore.requests[cleanId]) {
    delete baseWorkbookStore.requests[cleanId];
  }
  state.myRequests = (state.myRequests || []).filter((r) => r.requestId !== cleanId);
  state.allRequests = (state.allRequests || []).filter((r) => r.requestId !== cleanId);
  saveSessionCache();
  emitState();
  return { _savedLocallyOnly: true };
}

// --- Admin Management Methods ---

async function approveSubscriptionRequest(
  reqDoc: SubscriptionRequest,
  adminNote = 'Verified via QR payment'
): Promise<{ _githubSynced?: boolean; githubSync?: any; _firestoreSynced?: boolean; _savedLocallyOnly?: boolean }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  const dataset = getMergedDataset();
  const emailLower = String(reqDoc.userEmail || '').trim().toLowerCase();
  const matchedEntry =
    dataset.users[reqDoc.userId] ||
    (reqDoc.studentUid ? dataset.users[reqDoc.studentUid] : undefined) ||
    Object.values(dataset.users).find((u) => emailLower && u.profile.email.toLowerCase() === emailLower);

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/admin/requests/${encodeURIComponent(reqDoc.requestId)}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          adminNote,
          request: reqDoc,
          user: matchedEntry?.profile || null
        })
      });
      if (res.ok && res.data?.success) {
        const ghSynced = Boolean(res.data.githubSync?.ok);
        const cleanOv = readOverlayStore();
        delete cleanOv.requests[reqDoc.requestId];
        const rawApprovedUser =
          (res.data.allUsers || []).find(
            (u: UserProfile) =>
              u.uid === reqDoc.userId ||
              u.uid === reqDoc.studentUid ||
              (emailLower && String(u.email || '').toLowerCase() === emailLower)
          ) || matchedEntry?.profile || null;
        const earliestApproveReg = pickEarliestRegistrationIso(
          matchedEntry?.profile?.registeredAt,
          matchedEntry?.profile?.createdAt,
          rawApprovedUser?.registeredAt,
          rawApprovedUser?.createdAt
        );
        const approvedUser: UserProfile | null = rawApprovedUser
          ? {
              ...rawApprovedUser,
              createdAt: earliestApproveReg || rawApprovedUser.createdAt || matchedEntry?.profile?.createdAt || '',
              ...(earliestApproveReg ? { registeredAt: earliestApproveReg } : {})
            }
          : null;
        if (approvedUser?.uid) {
          cleanOv.users[approvedUser.uid] = {
            profile: { ...approvedUser },
            passwordHash: matchedEntry?.passwordHash || cleanOv.users[approvedUser.uid]?.passwordHash || '',
            _adminEditedLocal: true,
            _pendingGithubSync: !ghSynced,
            _githubSyncedAt: ghSynced ? Date.now() : 0
          };
        }
        writeOverlayStore(cleanOv);
        applyAdminMutationPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);
        const fsMirrored = await mirrorAdminApprovalToFirestore(
          reqDoc,
          approvedUser,
          'approved',
          adminNote
        ).catch(() => false);
        emitState();
        return {
          _githubSynced: ghSynced,
          githubSync: res.data.githubSync || null,
          _firestoreSynced: fsMirrored,
          _savedLocallyOnly: false
        };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Failed to approve request.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  // Fallback without VPN / offline: update local Excel dataset + mirror to Firestore so Admin can export users.xlsx or push when reachable
  const nowIso = new Date().toISOString();
  const targetUid = matchedEntry?.profile?.uid || reqDoc.studentUid || reqDoc.userId;
  const fallbackCreatedAt = pickEarliestRegistrationIso(reqDoc.createdAt);
  const baseProfile: UserProfile = matchedEntry?.profile || {
    uid: targetUid,
    studentUid: reqDoc.studentUid || targetUid,
    firestoreUid: reqDoc.firestoreUid || undefined,
    username: reqDoc.username || emailLower.split('@')[0] || 'Learner',
    email: emailLower,
    phoneNumber: reqDoc.userPhone || '',
    dob: '',
    role: 'student',
    membershipStatus: 'free',
    membershipPlan: 'none',
    membershipExpiresAt: '',
    subscribedLessonIds: [],
    subscribedCourses: [],
    practiceLessonIds: [],
    practiceCourses: [],
    coursePasses: [],
    linkedProviders: ['password'],
    ...(fallbackCreatedAt ? { registeredAt: fallbackCreatedAt } : {}),
    createdAt: fallbackCreatedAt,
    updatedAt: nowIso
  };
  const updatedProfile = applyRequestEntitlementToProfile(baseProfile, reqDoc);
  const updatedReq: SubscriptionRequest = {
    ...reqDoc,
    userId: targetUid,
    studentUid: reqDoc.studentUid || targetUid,
    status: 'approved',
    adminNote,
    _pendingServerSync: true,
    updatedAt: nowIso
  };
  const overlay = readOverlayStore();
  overlay.users[targetUid] = {
    profile: updatedProfile,
    passwordHash: matchedEntry?.passwordHash || overlay.users[targetUid]?.passwordHash || '',
    _adminEditedLocal: true
  };
  overlay.requests[reqDoc.requestId] = updatedReq;
  writeOverlayStore(overlay);
  if (baseWorkbookStore.users[targetUid]) {
    baseWorkbookStore.users[targetUid].profile = { ...updatedProfile };
  }
  if (baseWorkbookStore.requests[reqDoc.requestId]) {
    baseWorkbookStore.requests[reqDoc.requestId] = { ...updatedReq };
  }
  const fsMirrored = await mirrorAdminApprovalToFirestore(
    reqDoc,
    updatedProfile,
    'approved',
    adminNote
  ).catch(() => false);
  syncMemoryFromDataset(getMergedDataset());
  emitState();
  return {
    _githubSynced: false,
    _firestoreSynced: fsMirrored,
    _savedLocallyOnly: !fsMirrored
  };
}

async function rejectSubscriptionRequest(
  requestId: string,
  adminNote = 'Payment could not be verified'
): Promise<{ _githubSynced?: boolean; githubSync?: any; _firestoreSynced?: boolean; _savedLocallyOnly?: boolean }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  const dataset = getMergedDataset();
  const existingReq = dataset.requests[requestId] || (state.allRequests || []).find((r) => r.requestId === requestId) || null;
  const reqEmailLower = String(existingReq?.userEmail || '').trim().toLowerCase();
  const matchedRejectUserEntry = existingReq
    ? dataset.users[existingReq.userId] ||
      (existingReq.studentUid ? dataset.users[existingReq.studentUid] : undefined) ||
      Object.values(dataset.users).find((u) => reqEmailLower && String(u?.profile?.email || '').trim().toLowerCase() === reqEmailLower)
    : undefined;

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/admin/requests/${encodeURIComponent(requestId)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ adminNote, request: existingReq })
      });
      if (res.ok && res.data?.success) {
        const cleanOv = readOverlayStore();
        delete cleanOv.requests[requestId];
        writeOverlayStore(cleanOv);
        applyAdminMutationPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);
        const rejectedProfile = (res.data.user as UserProfile | null) || matchedRejectUserEntry?.profile || null;
        const profileForFs = rejectedProfile
          ? {
              ...rejectedProfile,
              pendingUnlockRequestsJson: buildPendingUnlockRequestsJsonForUser(
                Array.isArray(res.data.allRequests) ? (res.data.allRequests as SubscriptionRequest[]) : (state.allRequests || []),
                rejectedProfile.uid,
                requestId
              )
            }
          : null;
        const fsMirrored = existingReq || profileForFs
          ? await mirrorAdminApprovalToFirestore(existingReq, profileForFs, 'rejected', adminNote).catch(() => false)
          : false;
        emitState();
        return {
          _githubSynced: Boolean(res.data.githubSync?.ok),
          githubSync: res.data.githubSync || null,
          _firestoreSynced: fsMirrored,
          _savedLocallyOnly: false
        };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Failed to reject request.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  if (!existingReq) {
    throw new Error('Could not find request to reject locally.');
  }
  const updatedReq: SubscriptionRequest = {
    ...existingReq,
    status: 'rejected',
    adminNote,
    _pendingServerSync: true,
    updatedAt: new Date().toISOString()
  };
  const overlay = readOverlayStore();
  overlay.requests[requestId] = updatedReq;
  const offlineTargetProfile = matchedRejectUserEntry?.profile
    ? {
        ...matchedRejectUserEntry.profile,
        pendingUnlockRequestsJson: buildPendingUnlockRequestsJsonForUser(
          Object.values({ ...dataset.requests, [requestId]: updatedReq }),
          matchedRejectUserEntry.profile.uid,
          requestId
        ),
        updatedAt: updatedReq.updatedAt
      }
    : null;
  if (offlineTargetProfile) {
    overlay.users[offlineTargetProfile.uid] = {
      profile: offlineTargetProfile,
      passwordHash: matchedRejectUserEntry?.passwordHash || overlay.users[offlineTargetProfile.uid]?.passwordHash || '',
      _adminEditedLocal: true
    };
    if (baseWorkbookStore.users[offlineTargetProfile.uid]) {
      baseWorkbookStore.users[offlineTargetProfile.uid].profile = { ...offlineTargetProfile };
    }
  }
  writeOverlayStore(overlay);
  if (baseWorkbookStore.requests[requestId]) {
    baseWorkbookStore.requests[requestId] = { ...updatedReq };
  }
  const fsMirrored = await mirrorAdminApprovalToFirestore(
    existingReq,
    offlineTargetProfile,
    'rejected',
    adminNote
  ).catch(() => false);
  syncMemoryFromDataset(getMergedDataset());
  emitState();
  return {
    _githubSynced: false,
    _firestoreSynced: fsMirrored,
    _savedLocallyOnly: !fsMirrored
  };
}

async function updateUserMembershipAdmin(
  userId: string,
  updates: {
    role?: UserRole;
    accountStatus?: AccountStatus;
    membershipStatus: UserProfile['membershipStatus'];
    membershipPlan: UserProfile['membershipPlan'];
    membershipExpiresAt?: string;
    subscribedLessonIds?: string[];
    subscribedCourses?: string[];
    practiceLessonIds?: string[];
    practiceCourses?: string[];
  }
): Promise<{ _githubSynced?: boolean; githubSync?: any; _firestoreSynced?: boolean; _savedLocallyOnly?: boolean }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);

  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(userId)}/membership`, {
        method: 'PUT',
        body: JSON.stringify(updates)
      });
      if (res.ok && res.data?.success) {
        const rawMatchedProf = (res.data.user ||
          (res.data.allUsers || []).find((u: UserProfile) => u.uid === userId)) as UserProfile | null;
        const ghSynced = Boolean(res.data.githubSync?.ok);
        const overlay = readOverlayStore();
        const existingRec = overlay.users[userId] || baseWorkbookStore.users[userId];
        const earliestMemReg = pickEarliestRegistrationIso(
          existingRec?.profile?.registeredAt,
          existingRec?.profile?.createdAt,
          rawMatchedProf?.registeredAt,
          rawMatchedProf?.createdAt
        );
        const matchedProf: UserProfile | null = rawMatchedProf
          ? {
              ...rawMatchedProf,
              createdAt: earliestMemReg || rawMatchedProf.createdAt || existingRec?.profile?.createdAt || '',
              ...(earliestMemReg ? { registeredAt: earliestMemReg } : {})
            }
          : null;
        if (matchedProf) {
          overlay.users[userId] = {
            profile: { ...matchedProf },
            passwordHash: existingRec?.passwordHash || '',
            _adminEditedLocal: true,
            _pendingGithubSync: !ghSynced,
            _githubSyncedAt: ghSynced ? Date.now() : 0
          };
          writeOverlayStore(overlay);
        }
        applyAdminMutationPayload(res.data);
        syncBaseWorkbookFromServerPayload(res.data);
        const fsMirrored = matchedProf
          ? await mirrorAdminApprovalToFirestore(null, matchedProf, 'approved', '').catch(() => false)
          : false;
        emitState();
        return {
          _githubSynced: ghSynced,
          githubSync: res.data.githubSync || null,
          _firestoreSynced: fsMirrored,
          _savedLocallyOnly: false
        };
      }
      if (!res.isHtml && res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 408 && res.status !== 429) {
        throw new Error((res.data && res.data.error) || 'Failed to update user membership in database & Excel.');
      }
    } catch (err: any) {
      if (err?.message && !err?.isTimeout && !isAbortLikeError(err) && !/fetch|network|timeout|timed out|abort|html|unavailable/i.test(String(err.message))) {
        throw err;
      }
    }
  }

  // Fallback without VPN / offline
  const dataset = getMergedDataset();
  const existingEntry = dataset.users[userId];
  if (!existingEntry?.profile) {
    throw new Error('Could not find user account locally.');
  }
  const targetEmail = String(existingEntry.profile.email || '').trim().toLowerCase();
  const isPrimaryAdminTarget = targetEmail === ADMIN_EMAIL;
  const isSelfTarget = state.user?.uid === userId || state.user?.email?.toLowerCase() === targetEmail;
  const nextRole = updates.role !== undefined ? normalizeUserRole(updates.role, targetEmail) : normalizeUserRole(existingEntry.profile.role, targetEmail);
  const nextAccStatus = updates.accountStatus !== undefined
    ? normalizeAccountStatus(updates.accountStatus, targetEmail)
    : normalizeAccountStatus(existingEntry.profile.accountStatus, targetEmail);
  if ((isPrimaryAdminTarget || isSelfTarget) && nextRole !== 'admin') {
    throw new Error('Primary admin or your own active admin account cannot be demoted.');
  }
  if ((isPrimaryAdminTarget || isSelfTarget) && nextAccStatus === 'inactive') {
    throw new Error('Primary admin or your own active account cannot be set to Inactive.');
  }
  let nextExpiry = normalizeExcelDob(updates.membershipExpiresAt);
  const reqStatus = normalizeMembershipStatus(updates.membershipStatus);
  const expDays = getDaysUntilExpiry(nextExpiry);
  if (reqStatus === 'active' && expDays !== null && expDays < 0) {
    nextExpiry = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  } else if (reqStatus === 'grace_period' && (expDays === null || expDays < 0)) {
    nextExpiry = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  }
  const life = evaluateMembershipLifecycle(reqStatus, nextExpiry);

  const earliestMemLocalReg = pickEarliestRegistrationIso(
    existingEntry.profile.registeredAt,
    existingEntry.profile.createdAt
  );
  const nowMemIso = new Date().toISOString();
  const updatedProf: UserProfile = {
    ...existingEntry.profile,
    role: nextRole,
    accountStatus: nextAccStatus,
    membershipStatus: life.status,
    daysUntilExpiry: life.daysRemaining,
    membershipPlan: updates.membershipPlan,
    membershipExpiresAt: nextExpiry,
    membershipUpdatedAt: nowMemIso,
    ...(updates.subscribedLessonIds !== undefined ? { subscribedLessonIds: updates.subscribedLessonIds } : {}),
    ...(updates.subscribedCourses !== undefined ? { subscribedCourses: updates.subscribedCourses } : {}),
    ...(updates.practiceLessonIds !== undefined ? { practiceLessonIds: updates.practiceLessonIds } : {}),
    ...(updates.practiceCourses !== undefined ? { practiceCourses: updates.practiceCourses } : {}),
    createdAt: earliestMemLocalReg || existingEntry.profile.createdAt || '',
    ...(earliestMemLocalReg ? { registeredAt: earliestMemLocalReg } : {}),
    updatedAt: nowMemIso
  };
  const overlay = readOverlayStore();
  overlay.users[userId] = {
    profile: updatedProf,
    passwordHash: existingEntry.passwordHash || overlay.users[userId]?.passwordHash || '',
    _adminEditedLocal: true,
    _pendingGithubSync: true,
    _githubSyncedAt: 0
  };
  writeOverlayStore(overlay);
  if (baseWorkbookStore.users[userId]) {
    baseWorkbookStore.users[userId].profile = { ...updatedProf };
  }
  const fsMirrored = await mirrorAdminApprovalToFirestore(null, updatedProf, 'approved', '').catch(() => false);
  syncMemoryFromDataset(getMergedDataset());
  emitState();
  return {
    _githubSynced: false,
    _firestoreSynced: fsMirrored,
    _savedLocallyOnly: !fsMirrored
  };
}

async function adminResetUserPassword(
  userId: string,
  options: { newPassword?: string } = {}
): Promise<{ temporaryPassword: string; user?: UserProfile; passwordVerified?: boolean; githubSync?: any }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Administrator server connection required.');
  }
  if (!getApiToken()) {
    await ensureServerToken().catch(() => false);
  }
  if (!getApiToken()) {
    throw new Error('Administrator server session required. Please sign out and sign in again.');
  }

  const res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ newPassword: options.newPassword?.trim() || '' })
  });
  if (!res.ok || !res.data?.success) {
    throw new Error((res.data && res.data.error) || 'Failed to reset user password.');
  }
  try {
    const targetEmail = String(res.data.user?.email || '').trim().toLowerCase();
    const ov = readOverlayStore();
    let changed = false;
    for (const [k, rec] of Object.entries(ov.users || {})) {
      const em = String(rec?.profile?.email || '').trim().toLowerCase();
      if ((k === userId || (targetEmail && em === targetEmail)) && rec && rec.passwordHash) {
        ov.users[k] = { ...rec, passwordHash: '' };
        changed = true;
      }
    }
    if (changed) writeOverlayStore(ov);
    for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
      const em = String(rec?.profile?.email || '').trim().toLowerCase();
      if ((k === userId || (targetEmail && em === targetEmail)) && rec && rec.passwordHash) {
        baseWorkbookStore.users[k] = { ...rec, passwordHash: '' };
      }
    }
  } catch {
    // non-fatal local hash cleanup
  }
  applyAdminMutationPayload(res.data);
  syncBaseWorkbookFromServerPayload(res.data);
  emitState();
  return {
    temporaryPassword: String(res.data.temporaryPassword || ''),
    user: res.data.user as UserProfile | undefined,
    passwordVerified: Boolean(res.data.passwordVerified),
    githubSync: res.data.githubSync
  };
}

async function buildAdminAuthHeadersForMutation(): Promise<Record<string, string>> {
  let token = getApiToken();
  if (!token) {
    await ensureServerToken().catch(() => false);
    token = getApiToken();
  }
  if (!token && typeof window !== 'undefined' && (window as any).LinguaAuth?.getIdToken) {
    token = await (window as any).LinguaAuth.getIdToken().catch(() => '');
    if (token) setApiToken(token);
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let adminHash = '';
  try {
    const rawSess = safeSessionStorageGet('linguapath_session_creds_v1');
    if (rawSess) {
      const creds = JSON.parse(rawSess);
      if (creds?.passwordHash) adminHash = creds.passwordHash;
    }
  } catch {}
  if (adminHash) {
    headers['x-admin-password-hash'] = adminHash;
    headers['x-admin-uid'] = state.user?.uid || 'usr_admin_01';
  }
  return headers;
}

async function purgeUserDocsFromFirestore(matchedUids: Set<string>, targetEmail: string): Promise<void> {
  try {
    const fsOps: Array<Promise<unknown>> = [];
    for (const mUid of matchedUids) {
      if (!mUid) continue;
      fsOps.push(deleteDoc(doc(firestoreDb, 'users', mUid)).catch(() => {}));
      fsOps.push(deleteDoc(doc(firestoreDb, 'userProgress', mUid)).catch(() => {}));
      fsOps.push(deleteDoc(doc(firestoreDb, 'activeSessions', mUid)).catch(() => {}));
      fsOps.push(deleteDoc(doc(firestoreDb, 'studentSnapshots', mUid)).catch(() => {}));
    }
    if (targetEmail) {
      fsOps.push(
        getDocs(query(collection(firestoreDb, 'users'), where('email', '==', targetEmail)))
          .then((snap) => {
            const subDeletes: Array<Promise<unknown>> = [];
            snap.forEach((docSnap) => {
              subDeletes.push(deleteDoc(docSnap.ref).catch(() => {}));
              subDeletes.push(deleteDoc(doc(firestoreDb, 'userProgress', docSnap.id)).catch(() => {}));
              subDeletes.push(deleteDoc(doc(firestoreDb, 'activeSessions', docSnap.id)).catch(() => {}));
              subDeletes.push(deleteDoc(doc(firestoreDb, 'studentSnapshots', docSnap.id)).catch(() => {}));
            });
            return Promise.allSettled(subDeletes);
          })
          .catch(() => {})
      );
      fsOps.push(
        getDocs(query(collection(firestoreDb, 'subscriptionRequests'), where('userEmail', '==', targetEmail)))
          .then((snap) => Promise.allSettled(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {}))))
          .catch(() => {})
      );
    }
    await Promise.race([
      Promise.allSettled(fsOps),
      new Promise((resolve) => setTimeout(resolve, 5000))
    ]);
  } catch (_) {}
}

async function adminDeleteUser(
  userId: string,
  options: { email?: string } = {}
): Promise<{ success: boolean; deletedUid: string; deletedEmail: string; allUsers?: UserProfile[]; serverData?: any }> {
  if (!getComputedAdmin()) throw new Error('Administrator access required.');
  const cleanUid = String(userId || '').trim();
  if (!cleanUid) throw new Error('User ID is required.');
  if (state.user && state.user.uid === cleanUid) {
    throw new Error('You cannot delete your own active administrator account.');
  }

  const ov = readOverlayStore();
  const targetRec = ov.users[cleanUid] || baseWorkbookStore.users[cleanUid];
  let targetEmail = String(options?.email || targetRec?.profile?.email || '').trim().toLowerCase();
  if (!targetEmail) {
    const foundInAll = state.allUsers.find((u) => u.uid === cleanUid);
    if (foundInAll && foundInAll.email) {
      targetEmail = String(foundInAll.email).trim().toLowerCase();
    }
  }
  if (!targetEmail && cleanUid.includes('@')) {
    targetEmail = cleanUid.toLowerCase();
  }
  if (targetEmail === ADMIN_EMAIL.toLowerCase() || targetEmail === 'syndkyaw@gmail.com') {
    throw new Error('Primary administrator account cannot be deleted.');
  }

  // 1. SERVER-FIRST: Confirm backend deletion BEFORE removing locally or writing any browser tombstone!
  const { hasBackend } = getBackendBridge();
  let serverData: any = null;
  if (hasBackend) {
    const executeServerDelete = async () => {
      const headers = await buildAdminAuthHeadersForMutation();
      const emailQuery = targetEmail ? `?email=${encodeURIComponent(targetEmail)}` : '';
      let res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(cleanUid)}${emailQuery}`, {
        method: 'DELETE',
        headers
      });
      if (!res.isHtml && (res.status === 404 || res.status === 405)) {
        res = await backendApiFetch(`/api/admin/users/${encodeURIComponent(cleanUid)}/delete`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ uid: cleanUid, email: targetEmail })
        });
      }
      return res;
    };

    let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
    try {
      res = await executeServerDelete();
      if (res && res.status === 401) {
        // Session token may have expired — refresh once and retry before failing
        setApiToken(null);
        await ensureServerToken().catch(() => false);
        if (typeof window !== 'undefined' && typeof (window as any).LinguaAuth?.ensureWorkerAuthToken === 'function') {
          const freshTok = await (window as any).LinguaAuth.ensureWorkerAuthToken({ forceRefresh: true }).catch(() => '');
          if (freshTok) setApiToken(freshTok);
        }
        res = await executeServerDelete();
      }
    } catch (netErr: any) {
      throw new Error(
        netErr instanceof Error && netErr.message
          ? `Server could not be reached to delete this user (${netErr.message}). Account was NOT deleted.`
          : 'Server could not be reached to delete this user. Please check your connection and retry.'
      );
    }

    if (!res || res.isHtml || !res.ok || !res.data?.success) {
      const statusHint = res?.status ? ` (HTTP ${res.status})` : '';
      const serverMsg =
        (res?.data && typeof res.data.error === 'string' && res.data.error) ||
        `Server did not confirm deletion of this account${statusHint}. Please refresh or sign in again and retry.`;
      throw new Error(serverMsg);
    }
    serverData = res.data;
    if (!targetEmail && serverData.deletedEmail) {
      targetEmail = String(serverData.deletedEmail).trim().toLowerCase();
    }
  }

  // 2. Collect ALL UIDs matching cleanUid, targetEmail, and server-confirmed purgedUids
  const matchedUids = new Set<string>([cleanUid]);
  if (Array.isArray(serverData?.purgedUids)) {
    for (const pUid of serverData.purgedUids) {
      if (pUid) matchedUids.add(String(pUid).trim());
    }
  }
  if (targetRec?.profile?.firestoreUid) matchedUids.add(String(targetRec.profile.firestoreUid).trim());
  for (const [k, rec] of Object.entries(ov.users || {})) {
    if (k === cleanUid || (targetEmail && rec?.profile?.email && rec.profile.email.trim().toLowerCase() === targetEmail)) {
      matchedUids.add(k);
      if (rec?.profile?.firestoreUid) matchedUids.add(String(rec.profile.firestoreUid).trim());
    }
  }
  for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
    if (k === cleanUid || (targetEmail && rec?.profile?.email && rec.profile.email.trim().toLowerCase() === targetEmail)) {
      matchedUids.add(k);
      if (rec?.profile?.firestoreUid) matchedUids.add(String(rec.profile.firestoreUid).trim());
    }
  }
  for (const u of state.allUsers) {
    if (u.uid === cleanUid || (targetEmail && u.email && u.email.trim().toLowerCase() === targetEmail)) {
      matchedUids.add(u.uid);
      if (u.firestoreUid) matchedUids.add(String(u.firestoreUid).trim());
    }
  }

  // 3. ONLY AFTER SERVER CONFIRMED: purge local overlay, baseWorkbookStore, IDB, and Firestore
  const nowDelIso = new Date().toISOString();
  const freshOv = readOverlayStore();
  freshOv.deletedUsers = freshOv.deletedUsers || {};
  baseWorkbookStore.deletedUsers = baseWorkbookStore.deletedUsers || {};
  const delEntry: DeletedUserEntry = {
    uid: cleanUid,
    email: targetEmail,
    deletedAt: nowDelIso
  };
  for (const mUid of matchedUids) {
    if (!mUid) continue;
    const perUidEntry: DeletedUserEntry = { uid: mUid, email: targetEmail, deletedAt: nowDelIso };
    freshOv.deletedUsers[mUid] = perUidEntry;
    baseWorkbookStore.deletedUsers[mUid] = perUidEntry;
    if (freshOv.users[mUid]) delete freshOv.users[mUid];
    if (freshOv.progress[mUid]) delete freshOv.progress[mUid];
    if (baseWorkbookStore.users[mUid]) delete baseWorkbookStore.users[mUid];
    if (baseWorkbookStore.progress[mUid]) delete baseWorkbookStore.progress[mUid];
  }
  if (targetEmail) {
    freshOv.deletedUsers[targetEmail] = delEntry;
    baseWorkbookStore.deletedUsers[targetEmail] = delEntry;
  }
  writeOverlayStore(freshOv);

  await idbGetAuthValue<Record<string, ExcelUserRecord>>('overlayUsers')
    .then((existing) => {
      if (!existing || typeof existing !== 'object') return;
      let changed = false;
      for (const [k, rec] of Object.entries(existing)) {
        if (
          matchedUids.has(k) ||
          (targetEmail && rec?.profile?.email && String(rec.profile.email).trim().toLowerCase() === targetEmail)
        ) {
          delete existing[k];
          changed = true;
        }
      }
      if (changed) return idbPutAuthValue('overlayUsers', existing);
    })
    .catch(() => {});

  await purgeUserDocsFromFirestore(matchedUids, targetEmail);

  // 4. Sync authoritative user list from server response
  if (serverData) {
    syncBaseWorkbookFromServerPayload(serverData);
    if (Array.isArray(serverData.allUsers)) {
      state.allUsers = serverData.allUsers;
    } else {
      state.allUsers = state.allUsers.filter(
        (u) => !matchedUids.has(u.uid) && (targetEmail ? String(u.email || '').trim().toLowerCase() !== targetEmail : true)
      );
    }
  } else {
    state.allUsers = state.allUsers.filter(
      (u) => !matchedUids.has(u.uid) && (targetEmail ? String(u.email || '').trim().toLowerCase() !== targetEmail : true)
    );
  }

  emitState();
  return {
    success: true,
    deletedUid: cleanUid,
    deletedEmail: targetEmail,
    allUsers: [...state.allUsers],
    serverData
  };
}

async function adminPurgeEmail(email: string): Promise<{
  success: boolean;
  purgedEmail: string;
  purgedUids: string[];
  removedUserRows: number;
  removedVerifications: number;
  removedWelcomeQueue: number;
  removedTombstones: number;
  githubSync?: any;
  allUsers?: UserProfile[];
}> {
  if (!getComputedAdmin()) throw new Error('Administrator access required.');
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address to purge.');
  }
  if (cleanEmail === ADMIN_EMAIL.toLowerCase() || cleanEmail === 'syndkyaw@gmail.com') {
    throw new Error('Primary administrator account cannot be purged.');
  }
  if (state.user && String(state.user.email || '').trim().toLowerCase() === cleanEmail) {
    throw new Error('You cannot purge your own active administrator account.');
  }

  const { hasBackend } = getBackendBridge();
  let serverData: any = null;
  if (hasBackend) {
    const executeServerPurge = async () => {
      const headers = await buildAdminAuthHeadersForMutation();
      return backendApiFetch('/api/admin/users/purge-by-email', {
        method: 'POST',
        headers,
        body: JSON.stringify({ email: cleanEmail })
      });
    };

    let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
    try {
      res = await executeServerPurge();
      if (res && res.status === 401) {
        setApiToken(null);
        await ensureServerToken().catch(() => false);
        if (typeof window !== 'undefined' && typeof (window as any).LinguaAuth?.ensureWorkerAuthToken === 'function') {
          const freshTok = await (window as any).LinguaAuth.ensureWorkerAuthToken({ forceRefresh: true }).catch(() => '');
          if (freshTok) setApiToken(freshTok);
        }
        res = await executeServerPurge();
      }
    } catch (netErr: any) {
      throw new Error(
        netErr instanceof Error && netErr.message
          ? `Server could not be reached to purge ${cleanEmail} (${netErr.message}).`
          : `Server could not be reached to purge ${cleanEmail}. Please check your connection and retry.`
      );
    }

    if (!res || res.isHtml || !res.ok || !res.data?.success) {
      const statusHint = res?.status ? ` (HTTP ${res.status})` : '';
      const serverMsg =
        (res?.data && typeof res.data.error === 'string' && res.data.error) ||
        `Server could not confirm purge for ${cleanEmail}${statusHint}.`;
      throw new Error(serverMsg);
    }
    serverData = res.data;
  }

  // Collect all matching UIDs across server response, overlay, baseWorkbookStore, and state
  const matchedUids = new Set<string>();
  if (Array.isArray(serverData?.purgedUids)) {
    for (const pUid of serverData.purgedUids) {
      if (pUid) matchedUids.add(String(pUid).trim());
    }
  }
  const freshOv = readOverlayStore();
  for (const [k, rec] of Object.entries(freshOv.users || {})) {
    if (rec?.profile?.email && rec.profile.email.trim().toLowerCase() === cleanEmail) {
      matchedUids.add(k);
      if (rec.profile.firestoreUid) matchedUids.add(String(rec.profile.firestoreUid).trim());
    }
  }
  for (const [k, rec] of Object.entries(baseWorkbookStore.users || {})) {
    if (rec?.profile?.email && rec.profile.email.trim().toLowerCase() === cleanEmail) {
      matchedUids.add(k);
      if (rec.profile.firestoreUid) matchedUids.add(String(rec.profile.firestoreUid).trim());
    }
  }
  for (const u of state.allUsers) {
    if (u.email && u.email.trim().toLowerCase() === cleanEmail) {
      matchedUids.add(u.uid);
      if (u.firestoreUid) matchedUids.add(String(u.firestoreUid).trim());
    }
  }

  // Remove ALL traces AND stale tombstones locally so the email is completely fresh for re-registration
  for (const mUid of matchedUids) {
    if (freshOv.users[mUid]) delete freshOv.users[mUid];
    if (freshOv.progress[mUid]) delete freshOv.progress[mUid];
    if (baseWorkbookStore.users[mUid]) delete baseWorkbookStore.users[mUid];
    if (baseWorkbookStore.progress[mUid]) delete baseWorkbookStore.progress[mUid];
  }
  if (freshOv.deletedUsers) {
    for (const dk of Object.keys(freshOv.deletedUsers)) {
      const dv = freshOv.deletedUsers[dk];
      if (
        dk.trim().toLowerCase() === cleanEmail ||
        matchedUids.has(dk) ||
        (dv && (matchedUids.has(String(dv.uid || '')) || String(dv.email || '').trim().toLowerCase() === cleanEmail))
      ) {
        delete freshOv.deletedUsers[dk];
      }
    }
  }
  if (baseWorkbookStore.deletedUsers) {
    for (const dk of Object.keys(baseWorkbookStore.deletedUsers)) {
      const dv = baseWorkbookStore.deletedUsers[dk];
      if (
        dk.trim().toLowerCase() === cleanEmail ||
        matchedUids.has(dk) ||
        (dv && (matchedUids.has(String(dv.uid || '')) || String(dv.email || '').trim().toLowerCase() === cleanEmail))
      ) {
        delete baseWorkbookStore.deletedUsers[dk];
      }
    }
  }
  writeOverlayStore(freshOv);

  await idbGetAuthValue<Record<string, ExcelUserRecord>>('overlayUsers')
    .then((existing) => {
      if (!existing || typeof existing !== 'object') return;
      let changed = false;
      for (const [k, rec] of Object.entries(existing)) {
        if (matchedUids.has(k) || (rec?.profile?.email && String(rec.profile.email).trim().toLowerCase() === cleanEmail)) {
          delete existing[k];
          changed = true;
        }
      }
      if (changed) return idbPutAuthValue('overlayUsers', existing);
    })
    .catch(() => {});

  await purgeUserDocsFromFirestore(matchedUids, cleanEmail);

  if (serverData) {
    syncBaseWorkbookFromServerPayload(serverData);
    if (Array.isArray(serverData.allUsers)) {
      state.allUsers = serverData.allUsers;
    } else {
      state.allUsers = state.allUsers.filter(
        (u) => !matchedUids.has(u.uid) && String(u.email || '').trim().toLowerCase() !== cleanEmail
      );
    }
  } else {
    state.allUsers = state.allUsers.filter(
      (u) => !matchedUids.has(u.uid) && String(u.email || '').trim().toLowerCase() !== cleanEmail
    );
  }

  emitState();
  return {
    success: true,
    purgedEmail: cleanEmail,
    purgedUids: Array.from(matchedUids),
    removedUserRows: Number(serverData?.removedUserRows || 0),
    removedVerifications: Number(serverData?.removedVerifications || 0),
    removedWelcomeQueue: Number(serverData?.removedWelcomeQueue || 0),
    removedTombstones: Number(serverData?.removedTombstones || 0),
    githubSync: serverData?.githubSync,
    allUsers: [...state.allUsers]
  };
}

async function syncCatalogToBackend(
  payload: { items?: LessonCatalogItem[]; removeIds?: string[] },
  options: { softFailOnBackendError?: boolean } = {}
): Promise<{ backendSynced: boolean; firestoreSynced: boolean; warning?: string }> {
  let firestoreSynced = false;
  if (Array.isArray(payload.items) && payload.items.length > 0) {
    const ov = readOverlayStore();
    for (const it of payload.items) {
      if (it?.lessonId) {
        baseWorkbookStore.lessonCatalog[it.lessonId] = { ...it };
        ov.lessonCatalog[it.lessonId] = { ...it };
        state.lessonCatalog[it.lessonId] = { ...it };
      }
    }
    writeOverlayStore(ov);
    try {
      await syncCatalogToFirestore(payload.items);
      firestoreSynced = true;
    } catch {
      firestoreSynced = false;
    }
  }
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) return { backendSynced: false, firestoreSynced };
  if (!getApiToken()) {
    await ensureServerToken().catch(() => false);
  }
  if (!getApiToken()) return { backendSynced: false, firestoreSynced };
  try {
    const res = await backendApiFetch(
      '/api/admin/catalog',
      {
        method: 'PUT',
        body: JSON.stringify(payload)
      },
      { timeoutMs: 35000, retries: 1 }
    );
    if (!res.ok || !res.data?.success) {
      const errMsg = (res.data && res.data.error) || 'Failed to sync lesson catalog to database & Excel.';
      if (options.softFailOnBackendError || firestoreSynced) {
        console.warn('Catalog backend mirror deferred:', errMsg);
        return { backendSynced: false, firestoreSynced, warning: errMsg };
      }
      throw new Error(errMsg);
    }
    if (res.data.lessonCatalog) {
      state.lessonCatalog = res.data.lessonCatalog as Record<string, LessonCatalogItem>;
      syncBaseWorkbookFromServerPayload({ lessonCatalog: res.data.lessonCatalog });
    }
    return { backendSynced: true, firestoreSynced };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || 'Catalog server sync timed out.');
    if (options.softFailOnBackendError || firestoreSynced) {
      console.warn('Catalog backend mirror timed out/failed (Firebase Cloud save preserved):', errMsg);
      return { backendSynced: false, firestoreSynced, warning: errMsg };
    }
    throw err;
  }
}

async function saveLessonCatalogItems(
  items: Array<{
    lessonId: string;
    title: string;
    course?: string;
    audience?: 'Adult' | 'Kids' | string;
    accessType: 'free' | 'paid' | string;
    price: number;
    practicePrice?: number;
    hasExercises?: boolean;
    showInLessonPage?: boolean;
  }>
): Promise<void> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const nowIso = new Date().toISOString();
  const cleanItems: LessonCatalogItem[] = [];
  for (const item of items || []) {
    const id = sanitizeDocId(item.lessonId);
    const rawPrac = Number(item.practicePrice);
    const prevEntry = state.lessonCatalog[id];
    const resolvedShow =
      typeof item.showInLessonPage === 'boolean'
        ? item.showInLessonPage
        : typeof prevEntry?.showInLessonPage === 'boolean'
        ? prevEntry.showInLessonPage
        : true;
    const entry: LessonCatalogItem = {
      lessonId: id,
      title: String(item.title || id).trim(),
      course: item.course ? normalizeCourseName(item.course) : undefined,
      audience: item.audience === 'Kids' ? 'Kids' : 'Adult',
      accessType: item.accessType === 'paid' ? 'paid' : 'free',
      price: Math.max(0, Number(item.price) || 0),
      practicePrice: Number.isFinite(rawPrac) && rawPrac >= 0 ? Math.round(rawPrac) : 0,
      ...(typeof item.hasExercises === 'boolean' ? { hasExercises: item.hasExercises } : {}),
      showInLessonPage: resolvedShow,
      updatedBy: state.user.email,
      updatedAt: nowIso
    };
    state.lessonCatalog[id] = entry;
    if (validLessonIdsLoaded) {
      const key = normalizeLessonIdKey(id);
      if (key) {
        validLessonIdMap.set(key, id);
        if (entry.title) validLessonTitleMap.set(key, entry.title);
      }
    }
    cleanItems.push(entry);
  }
  await syncCatalogToBackend({ items: cleanItems }, { softFailOnBackendError: true });
  emitState();
}

async function removeLessonCatalogItems(lessonIds: string[]): Promise<void> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const cleanIds = Array.from(
    new Set((lessonIds || []).map((id) => sanitizeDocId(String(id || ''))).filter(Boolean))
  );
  if (!cleanIds.length) return;

  for (const id of cleanIds) {
    const key = normalizeLessonIdKey(id);
    if (key) {
      validLessonIdMap.delete(key);
      validLessonTitleMap.delete(key);
    }
  }

  const merged = getMergedDataset();
  reconcileDatasetWithLessons(merged, cleanIds);
  syncMemoryFromDataset(merged, state.user.uid);
  await syncCatalogToBackend({ removeIds: cleanIds });
  emitState();
}

async function getIdToken(): Promise<string | null> {
  let token = getApiToken();
  if (!token) {
    await ensureServerToken().catch(() => false);
    token = getApiToken();
  }
  return token || null;
}

function getSiteConfig(): SiteConfig {
  return normalizeSiteConfig(state.siteConfig);
}

async function saveSiteConfig(
  partial: Partial<SiteConfig>
): Promise<SiteConfig & { _savedLocallyOnly?: boolean; _githubSync?: any }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  await waitUntilReady().catch(() => {});

  const nowIso = new Date().toISOString();
  const latestCached = readBootCachedSiteConfigRaw();
  const baseForSave =
    latestCached && parseIsoTimestamp(latestCached.updatedAt) > parseIsoTimestamp(state.siteConfig.updatedAt)
      ? { ...state.siteConfig, ...latestCached }
      : state.siteConfig;
  const merged = normalizeSiteConfig({
    ...baseForSave,
    ...partial,
    updatedBy: state.user.email,
    updatedAt: nowIso
  });

  // Immediately persist locally with _pendingServerSync until backend confirms
  const overlay = readOverlayStore();
  overlay.siteConfig = { ...merged, _pendingServerSync: true } as SiteConfig;
  writeOverlayStore(overlay);
  state.siteConfig = merged;
  persistSiteConfigToCaches(state.siteConfig, false);
  const { lb, hasBackend: hasRemoteBackend, isStaticHost } = getBackendBridge();
  emitSiteConfigChange(true);
  emitState();

  if (partial.workerApiBaseUrl !== undefined && lb && typeof lb.setSiteWorkerBase === 'function') {
    lb.setSiteWorkerBase(merged.workerApiBaseUrl || '');
  }
  const bearerToken = getApiToken();

  // 1. FIREBASE CLOUD FIRST (bounded 12s timeout; works with or without VPN)
  const fbRes = await syncSiteConfigToFirestoreDetailed(merged).catch((err) => ({
    ok: false,
    error: err instanceof Error ? err.message : 'Firebase Cloud write failed.'
  }));
  const primaryFirestoreSynced = Boolean(fbRes && fbRes.ok);
  if (primaryFirestoreSynced) {
    const cloudOverlay = readOverlayStore();
    cloudOverlay.siteConfig = {
      ...merged,
      _pendingServerSync: true,
      _firebaseSynced: true,
      _cloudflareSynced: false,
      _githubSynced: false
    } as SiteConfig;
    writeOverlayStore(cloudOverlay);
    persistSiteConfigToCaches(state.siteConfig, false);
  }

  let remoteSavedConfig: SiteConfig | null = null;
  let remoteGithubSync: any = null;
  let remoteHealedMediaCount = 0;
  let remoteUnsyncedMedia: any[] = [];
  let cloudflareOk = false;
  let cloudflareError = '';

  // 2. Push to primary backend (Cloudflare Worker on jiede-edu.com, or local Express server on AI Studio)
  if (hasRemoteBackend && bearerToken) {
    const apiPath = '/api/admin/site-config';
    const apiUrl = lb?.apiUrl ? lb.apiUrl(apiPath) : apiPath;

    try {
      const apiRes = await backendApiFetch(
        apiPath,
        {
          method: 'PUT',
          body: JSON.stringify(merged)
        },
        { retries: 0, timeoutMs: 20000 }
      );
      if (apiRes.ok && apiRes.data && apiRes.data.success !== false) {
        remoteSavedConfig = normalizeSiteConfig(apiRes.data.config || merged);
        remoteGithubSync = apiRes.data.githubSync || null;
        remoteHealedMediaCount = Number(apiRes.data.healedMediaCount || 0);
        remoteUnsyncedMedia = Array.isArray(apiRes.data.unsyncedMedia) ? apiRes.data.unsyncedMedia : [];
        if (isStaticHost || apiRes.data.storage === 'github+cloudflare' || apiRes.data.storage === 'cloudflare-d1') {
          cloudflareOk = true;
        }
      } else {
        cloudflareError =
          (apiRes.data && (apiRes.data.error || apiRes.data.message)) ||
          `Server rejected site configuration save (HTTP ${apiRes.status}).`;
        console.warn('Remote site-config save error, cloud/local changes retained:', cloudflareError);
      }
    } catch (err) {
      cloudflareError = err instanceof Error ? err.message : 'Network error saving site-config.';
      console.warn('Network error saving site-config to backend, cloud/local changes retained:', err);
    }

    // 3. When editing on AI Studio (.run.app / self-hosted Node), also mirror to live Cloudflare Worker so all platforms stay consistent
    if (!isStaticHost && lb && typeof lb.fetchRemoteWorkerApi === 'function') {
      try {
        const cfAttempt = await lb.fetchRemoteWorkerApi(
          apiPath,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${bearerToken}`
            },
            body: JSON.stringify(remoteSavedConfig || merged)
          },
          { timeoutMs: 20000, retries: 0 }
        );
        const cfData = cfAttempt && cfAttempt.parsed ? cfAttempt.parsed.data : null;
        if (cfAttempt && cfAttempt.ok && cfData && cfData.success !== false) {
          cloudflareOk = true;
          cloudflareError = '';
          if (cfData.config) remoteSavedConfig = normalizeSiteConfig(cfData.config);
          if (cfData.githubSync) remoteGithubSync = cfData.githubSync;
          if (cfData.healedMediaCount) remoteHealedMediaCount = Math.max(remoteHealedMediaCount, Number(cfData.healedMediaCount || 0));
          if (Array.isArray(cfData.unsyncedMedia) && cfData.unsyncedMedia.length) remoteUnsyncedMedia = cfData.unsyncedMedia;
        } else {
          const cfStatus = cfAttempt && cfAttempt.res ? cfAttempt.res.status : 0;
          cloudflareError =
            (cfData && (cfData.error || cfData.message)) ||
            (cfAttempt && cfAttempt.parsed && cfAttempt.parsed.error) ||
            (cfStatus === 401 || cfStatus === 403
              ? 'Cloudflare admin session expired — sign in on live site or refresh session.'
              : `Live Cloudflare Worker unreachable${cfStatus ? ` (HTTP ${cfStatus})` : ''}.`);
        }
      } catch (err) {
        cloudflareError = err instanceof Error ? err.message : 'Live Cloudflare Worker mirror timed out.';
      }
    }

    const storedOverride = lb?.getStoredOverride ? lb.getStoredOverride() : '';
    if (!isStaticHost && storedOverride && apiUrl !== apiPath) {
      try {
        const localRes = await performFetchWithRetry(
          apiPath,
          {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${bearerToken}`
            },
            body: JSON.stringify(remoteSavedConfig || merged)
          },
          0,
          10000
        );
        const localData = (await localRes.json().catch(() => null)) as any;
        if (!remoteSavedConfig && localRes.ok && localData && localData.success !== false) {
          remoteSavedConfig = normalizeSiteConfig(localData.config || merged);
          if (!remoteGithubSync && localData.githubSync) remoteGithubSync = localData.githubSync;
        }
      } catch (_) {}
    }
  } else if (!bearerToken) {
    cloudflareError = 'Admin sign-in token missing — sign in again to sync Cloudflare & GitHub.';
  }

  const githubOk = Boolean(remoteGithubSync && remoteGithubSync.ok === true);
  const githubError = githubOk
    ? ''
    : String((remoteGithubSync && remoteGithubSync.error) || cloudflareError || 'GitHub site-config.json not yet synced.');

  const finalCfg = remoteSavedConfig || merged;
  const finalFirestoreSynced = remoteSavedConfig && !primaryFirestoreSynced
    ? await syncSiteConfigToFirestore(remoteSavedConfig).catch(() => false)
    : primaryFirestoreSynced;

  const allRemoteSynced = cloudflareOk && githubOk;
  const freshOverlay = readOverlayStore();
  freshOverlay.siteConfig = {
    ...finalCfg,
    ...(allRemoteSynced && finalFirestoreSynced
      ? {}
      : {
          _pendingServerSync: !allRemoteSynced,
          _firebaseSynced: finalFirestoreSynced,
          _cloudflareSynced: cloudflareOk,
          _githubSynced: githubOk
        })
  } as SiteConfig;
  writeOverlayStore(freshOverlay);
  state.siteConfig = finalCfg;
  persistSiteConfigToCaches(state.siteConfig, false);
  emitSiteConfigChange(true);
  emitState();

  const platforms = {
    firebase: {
      ok: finalFirestoreSynced,
      needsGoogleAuth: Boolean((fbRes as any)?.needsGoogleAuth),
      error: finalFirestoreSynced ? '' : String((fbRes as any)?.error || 'Firebase Cloud sync failed.')
    },
    cloudflare: {
      ok: cloudflareOk,
      error: cloudflareOk ? '' : cloudflareError || 'Cloudflare Worker sync failed.'
    },
    github: {
      ok: githubOk,
      error: githubOk ? '' : githubError
    }
  };

  return Object.assign({}, state.siteConfig, {
    _firebaseSynced: finalFirestoreSynced,
    _cloudflareSynced: cloudflareOk,
    _githubSync: remoteGithubSync || { ok: githubOk, error: githubError },
    _savedLocallyOnly: !finalFirestoreSynced && !cloudflareOk && !remoteSavedConfig,
    _pendingServerSync: !allRemoteSynced,
    _platforms: platforms,
    _healedMediaCount: remoteHealedMediaCount,
    _unsyncedMedia: remoteUnsyncedMedia
  });
}

function getPendingSiteConfigDraft(): {
  pending: boolean;
  updatedAt: string;
  firebaseSynced: boolean;
  cloudflareSynced: boolean;
  githubSynced: boolean;
  config: SiteConfig | null;
} {
  try {
    const ov = readOverlayStore();
    const raw = ov && ov.siteConfig ? (ov.siteConfig as any) : null;
    if (!raw || typeof raw !== 'object') {
      return { pending: false, updatedAt: '', firebaseSynced: true, cloudflareSynced: true, githubSynced: true, config: null };
    }
    const pendingServer = Boolean(raw._pendingServerSync || raw._savedLocallyOnly);
    const fbOk = raw._firebaseSynced !== false;
    const cfOk = raw._cloudflareSynced !== false;
    const ghOk = raw._githubSynced !== false;
    const isPending = pendingServer || !fbOk || !cfOk || !ghOk;
    if (!isPending) {
      return { pending: false, updatedAt: String(raw.updatedAt || ''), firebaseSynced: true, cloudflareSynced: true, githubSynced: true, config: null };
    }
    return {
      pending: true,
      updatedAt: String(raw.updatedAt || ''),
      firebaseSynced: fbOk,
      cloudflareSynced: cfOk,
      githubSynced: ghOk,
      config: normalizeSiteConfig(raw)
    };
  } catch {
    return { pending: false, updatedAt: '', firebaseSynced: true, cloudflareSynced: true, githubSynced: true, config: null };
  }
}

async function syncSiteConfigAllPlatforms(): Promise<{
  ok: boolean;
  config: SiteConfig;
  platforms: {
    firebase: { ok: boolean; error?: string; needsGoogleAuth?: boolean };
    cloudflare: { ok: boolean; error?: string };
    github: { ok: boolean; error?: string };
  };
}> {
  const pending = getPendingSiteConfigDraft();
  const baseCfg = pending.config || getSiteConfig();
  const res = (await saveSiteConfig(baseCfg)) as any;
  const platforms = res?._platforms || {
    firebase: { ok: Boolean(res?._firebaseSynced), error: res?._firebaseSynced ? '' : 'Firebase sync failed.' },
    cloudflare: { ok: Boolean(res?._cloudflareSynced), error: res?._cloudflareSynced ? '' : 'Cloudflare sync failed.' },
    github: { ok: Boolean(res?._githubSync?.ok), error: res?._githubSync?.ok ? '' : String(res?._githubSync?.error || 'GitHub sync failed.') }
  };
  return {
    ok: Boolean(platforms.firebase.ok && platforms.cloudflare.ok && platforms.github.ok),
    config: normalizeSiteConfig(res),
    platforms
  };
}

function exportSiteConfigJson(): void {
  const cfg = getSiteConfig();
  const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'site-config.json';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 150);
}

function resolveLatestConfigForPricingRead(): SiteConfig {
  if (state.ready) return getSiteConfig();
  const cachedNewest = readBootCachedSiteConfigRaw();
  if (cachedNewest && parseIsoTimestamp(cachedNewest.updatedAt) >= parseIsoTimestamp(state.siteConfig.updatedAt)) {
    return normalizeSiteConfig({ ...state.siteConfig, ...cachedNewest });
  }
  return getSiteConfig();
}

function getCoursePrice(courseName: string): number {
  const cfg = resolveLatestConfigForPricingRead();
  const target = String(courseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const readNumFromMap = (map: unknown): number | null => {
    if (!map || typeof map !== 'object') return null;
    for (const [c, p] of Object.entries(map as Record<string, unknown>)) {
      const cSlug = String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (cSlug === target) {
        const cleaned = typeof p === 'string' ? Number(String(p).replace(/,/g, '').trim()) : Number(p);
        if (p !== undefined && p !== null && Number.isFinite(cleaned) && cleaned >= 0) {
          return Math.round(cleaned);
        }
      }
    }
    return null;
  };
  const fromEffective = readNumFromMap(cfg.coursePrices);
  if (fromEffective !== null) return fromEffective;
  for (const cand of readAllCachedSiteConfigs()) {
    const found = readNumFromMap(cand?.coursePrices);
    if (found !== null) return found;
  }
  return target.includes('hsk2') ? 280000 : 100;
}

function getDefaultLessonPrice(): number {
  const cfg = resolveLatestConfigForPricingRead();
  if (typeof cfg.lessonPrice === 'number' && Number.isFinite(cfg.lessonPrice) && cfg.lessonPrice >= 0) {
    return Math.round(cfg.lessonPrice);
  }
  for (const cand of readAllCachedSiteConfigs()) {
    const n = Number(cand?.lessonPrice);
    if (cand?.lessonPrice !== undefined && Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return 75000;
}

function getDefaultPracticePrice(): number {
  const cfg = resolveLatestConfigForPricingRead();
  if (typeof cfg.practicePrice === 'number' && Number.isFinite(cfg.practicePrice) && cfg.practicePrice >= 0) {
    return Math.round(cfg.practicePrice);
  }
  for (const cand of readAllCachedSiteConfigs()) {
    const n = Number(cand?.practicePrice);
    if (cand?.practicePrice !== undefined && Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  return 55000;
}

function getCoursePracticePrice(courseName: string): number {
  const cfg = resolveLatestConfigForPricingRead();
  const target = String(courseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const readNumFromMap = (map: unknown): number | null => {
    if (!map || typeof map !== 'object') return null;
    for (const [c, p] of Object.entries(map as Record<string, unknown>)) {
      const cSlug = String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (cSlug === target) {
        const n = typeof p === 'string' ? Number(String(p).replace(/,/g, '').trim()) : Number(p);
        if (p !== undefined && p !== null && Number.isFinite(n) && n >= 0) return Math.round(n);
      }
    }
    return null;
  };
  const fromEffective = readNumFromMap(cfg.coursePracticePrices);
  if (fromEffective !== null) return fromEffective;
  for (const cand of readAllCachedSiteConfigs()) {
    const found = readNumFromMap(cand?.coursePracticePrices);
    if (found !== null) return found;
  }
  return target.includes('hsk2') ? 200000 : getDefaultPracticePrice();
}

function getCourseIntroVideo(courseName: string): string {
  const cfg = resolveLatestConfigForPricingRead();
  const target = String(courseName || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  if (!target) return '';
  const readUrlFromMap = (map: unknown): string | null => {
    if (!map || typeof map !== 'object') return null;
    for (const [c, u] of Object.entries(map as Record<string, unknown>)) {
      const cSlug = String(c || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (cSlug === target && typeof u === 'string') {
        const clean = u.trim();
        if (clean) return clean;
      }
    }
    return null;
  };
  const fromEffective = readUrlFromMap(cfg.courseIntroVideos);
  if (fromEffective !== null) return fromEffective;
  if (cfg.courseIntroVideos && typeof cfg.courseIntroVideos === 'object') {
    return '';
  }
  for (const cand of readAllCachedSiteConfigs()) {
    const found = readUrlFromMap(cand?.courseIntroVideos);
    if (found !== null) return found;
  }
  return '';
}

function getPracticePrice(lessonOrCourse?: string | { id?: string; lessonId?: string; course?: string; category?: string; practicePrice?: unknown }): number {
  if (!lessonOrCourse) return getDefaultPracticePrice();
  if (typeof lessonOrCourse === 'string') return getCoursePracticePrice(lessonOrCourse);
  return getLessonPricing(lessonOrCourse).practicePrice;
}

async function createCourseAdmin(
  courseName: string,
  price?: number,
  _lessons?: any[],
  practicePrice?: number,
  introVideoUrl?: string,
  showInLessonPage = false
): Promise<{ config: SiteConfig }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const trimmed = String(courseName || '').trim();
  if (!trimmed) throw new Error('Course name cannot be empty.');
  const newSlug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const cfg = getSiteConfig();
  const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
  const exists = currentCourses.some((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, '') === newSlug);
  const nextCourses = exists ? currentCourses : [...currentCourses, trimmed];
  const nextPrices: Record<string, number> = {};
  let existingPrice: number | undefined;
  Object.entries(cfg.coursePrices || {}).forEach(([k, v]) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') !== newSlug) {
      nextPrices[k] = Number(v) || 0;
    } else if (existingPrice === undefined && Number.isFinite(Number(v))) {
      existingPrice = Math.max(0, Number(v) || 0);
    }
  });
  if (typeof price === 'number' && Number.isFinite(price)) {
    nextPrices[trimmed] = Math.max(0, price);
  } else if (existingPrice !== undefined) {
    nextPrices[trimmed] = existingPrice;
  }

  const nextPracticePrices: Record<string, number> = {};
  let existingPracPrice: number | undefined;
  Object.entries(cfg.coursePracticePrices || {}).forEach(([k, v]) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') !== newSlug) {
      nextPracticePrices[k] = Number(v) || 0;
    } else if (existingPracPrice === undefined && Number.isFinite(Number(v))) {
      existingPracPrice = Math.max(0, Number(v) || 0);
    }
  });
  if (typeof practicePrice === 'number' && Number.isFinite(practicePrice) && practicePrice > 0) {
    nextPracticePrices[trimmed] = Math.round(practicePrice);
  } else if (existingPracPrice !== undefined) {
    nextPracticePrices[trimmed] = existingPracPrice;
  }

  const nextIntroVideos: Record<string, string> = {};
  Object.entries(cfg.courseIntroVideos || {}).forEach(([k, v]) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') !== newSlug && typeof v === 'string' && v.trim()) {
      nextIntroVideos[k] = v.trim().slice(0, 1000);
    }
  });
  const cleanIntro = typeof introVideoUrl === 'string' ? introVideoUrl.trim().slice(0, 1000) : '';
  if (cleanIntro) {
    nextIntroVideos[trimmed] = cleanIntro;
  }

  const nextHiddenCourses = (Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : []).filter(
    (c) => courseSlug(c) !== newSlug
  );
  if (showInLessonPage !== true) {
    nextHiddenCourses.push(trimmed);
  }

  const updatedConfig = await saveSiteConfig({
    courses: nextCourses,
    coursePrices: nextPrices,
    coursePracticePrices: nextPracticePrices,
    courseIntroVideos: nextIntroVideos,
    hiddenCourses: nextHiddenCourses
  });
  return { config: updatedConfig };
}

async function renameCourseAdmin(
  oldCourseName: string,
  newCourseName: string,
  price?: number,
  lessons?: any[],
  practicePrice?: number,
  introVideoUrl?: string,
  showInLessonPage?: boolean
): Promise<{ config: SiteConfig; lessonsSheets?: { Lessons: any[] } }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const oldTrimmed = String(oldCourseName || '').trim();
  const newTrimmed = String(newCourseName || '').trim();
  if (!newTrimmed) throw new Error('Course name cannot be empty.');

  const oldSlug = oldTrimmed.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const newSlug = newTrimmed.toLowerCase().replace(/[^a-z0-9]+/g, '');

  const cfg = getSiteConfig();
  const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
  const nextCourses = currentCourses.map((c) => (c.toLowerCase().replace(/[^a-z0-9]+/g, '') === oldSlug ? newTrimmed : c));
  if (!nextCourses.some((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, '') === newSlug)) {
    nextCourses.push(newTrimmed);
  }
  const nextPrices: Record<string, number> = { ...(cfg.coursePrices || {}) };
  let existingCoursePrice: number | undefined;
  Object.keys(nextPrices).forEach((k) => {
    const kSlug = k.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (kSlug === oldSlug || kSlug === newSlug) {
      if (existingCoursePrice === undefined && Number.isFinite(Number(nextPrices[k]))) {
        existingCoursePrice = Math.max(0, Number(nextPrices[k]) || 0);
      }
      delete nextPrices[k];
    }
  });
  if (typeof price === 'number' && Number.isFinite(price)) {
    nextPrices[newTrimmed] = Math.max(0, price);
  } else if (existingCoursePrice !== undefined) {
    nextPrices[newTrimmed] = existingCoursePrice;
  }

  const existingCoursePrac = getCoursePracticePrice(oldTrimmed);
  const nextPracticePrices: Record<string, number> = { ...(cfg.coursePracticePrices || {}) };
  Object.keys(nextPracticePrices).forEach((k) => {
    const kSlug = k.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (kSlug === oldSlug || kSlug === newSlug) {
      delete nextPracticePrices[k];
    }
  });
  if (typeof practicePrice === 'number' && Number.isFinite(practicePrice) && practicePrice > 0) {
    nextPracticePrices[newTrimmed] = Math.round(practicePrice);
  } else if (existingCoursePrac > 0) {
    nextPracticePrices[newTrimmed] = existingCoursePrac;
  }

  let existingIntro = '';
  const nextIntroVideos: Record<string, string> = {};
  Object.entries(cfg.courseIntroVideos || {}).forEach(([k, v]) => {
    const kSlug = k.toLowerCase().replace(/[^a-z0-9]+/g, '');
    const cleanVal = typeof v === 'string' ? v.trim().slice(0, 1000) : '';
    if (kSlug === oldSlug) {
      if (cleanVal) existingIntro = cleanVal;
      return;
    }
    if (kSlug === newSlug) return;
    if (cleanVal) {
      nextIntroVideos[k] = cleanVal;
    }
  });
  const resolvedIntro =
    introVideoUrl !== undefined
      ? String(introVideoUrl || '').trim().slice(0, 1000)
      : existingIntro;
  if (resolvedIntro) {
    nextIntroVideos[newTrimmed] = resolvedIntro;
  }

  const prevHiddenList = Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : [];
  const wasHidden = prevHiddenList.some((c) => courseSlug(c) === oldSlug);
  const resolvedShowInLessonPage = typeof showInLessonPage === 'boolean' ? showInLessonPage : !wasHidden;
  const nextHiddenCourses = prevHiddenList.filter((c) => {
    const cSlug = courseSlug(c);
    return cSlug !== oldSlug && cSlug !== newSlug;
  });
  if (!resolvedShowInLessonPage) {
    nextHiddenCourses.push(newTrimmed);
  }

  // If overlay user subscriptions or course passes have oldCourseName, rename them as well
  const overlay = readOverlayStore();
  let overlayChanged = false;
  if (oldSlug !== newSlug) {
    Object.keys(overlay.users || {}).forEach((uid) => {
      const u = overlay.users[uid];
      if (!u?.profile) return;
      const mapCourseArr = (arr?: string[]) =>
        Array.isArray(arr)
          ? arr.map((cp: string) => {
              const cpSlug = courseSlug(cp);
              if (cpSlug === oldSlug) {
                overlayChanged = true;
                return newTrimmed;
              }
              return cp;
            })
          : arr;
      u.profile.coursePasses = mapCourseArr(u.profile.coursePasses);
      u.profile.subscribedCourses = mapCourseArr(u.profile.subscribedCourses);
      u.profile.practiceCourses = mapCourseArr(u.profile.practiceCourses);
    });
  }
  if (overlayChanged) {
    writeOverlayStore(overlay);
  }

  // Handle lesson updates if lessons list is provided
  let updatedLessons: any[] | undefined = undefined;
  if (Array.isArray(lessons) && oldSlug !== newSlug) {
    updatedLessons = lessons.map((l: any) => {
      const lCourse = String(l?.course || l?.category || '').trim();
      const lSlug = lCourse.toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (lSlug !== oldSlug) return l;
      return {
        ...l,
        course: newTrimmed,
        category: newTrimmed,
        categoryKey: newSlug || 'course',
        categoryNum: newTrimmed,
        level: (!l.level || l.level.toLowerCase().replace(/[^a-z0-9]+/g, '') === oldSlug) ? newTrimmed : l.level
      };
    });
  }

  const updatedConfig = await saveSiteConfig({
    courses: nextCourses,
    coursePrices: nextPrices,
    coursePracticePrices: nextPracticePrices,
    courseIntroVideos: nextIntroVideos,
    hiddenCourses: nextHiddenCourses
  });

  return {
    config: updatedConfig,
    ...(updatedLessons ? { lessonsSheets: { Lessons: updatedLessons } } : {})
  };
}

async function deleteCourseAdmin(
  courseName: string,
  _lessons?: any[]
): Promise<{ config: SiteConfig }> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const trimmed = String(courseName || '').trim();
  const delSlug = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const cfg = getSiteConfig();
  const currentCourses = Array.isArray(cfg.courses) ? [...cfg.courses] : ['HSK 2'];
  const nextCourses = currentCourses.filter((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, '') !== delSlug);
  const nextPrices: Record<string, number> = { ...(cfg.coursePrices || {}) };
  Object.keys(nextPrices).forEach((k) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') === delSlug) {
      delete nextPrices[k];
    }
  });
  const nextPracticePrices: Record<string, number> = { ...(cfg.coursePracticePrices || {}) };
  Object.keys(nextPracticePrices).forEach((k) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') === delSlug) {
      delete nextPracticePrices[k];
    }
  });
  const nextIntroVideos: Record<string, string> = {};
  Object.entries(cfg.courseIntroVideos || {}).forEach(([k, v]) => {
    if (k.toLowerCase().replace(/[^a-z0-9]+/g, '') !== delSlug && typeof v === 'string' && v.trim()) {
      nextIntroVideos[k] = v.trim().slice(0, 1000);
    }
  });
  const nextHiddenCourses = (Array.isArray(cfg.hiddenCourses) ? cfg.hiddenCourses : []).filter(
    (c) => courseSlug(c) !== delSlug
  );

  const updatedConfig = await saveSiteConfig({
    courses: nextCourses,
    coursePrices: nextPrices,
    coursePracticePrices: nextPracticePrices,
    courseIntroVideos: nextIntroVideos,
    hiddenCourses: nextHiddenCourses
  });
  return { config: updatedConfig };
}

async function exportUsersWorkbook(): Promise<{
  fileName: string;
  userCount: number;
  requestCount: number;
  progressCount: number;
  catalogCount: number;
}> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');

  const { lb, hasBackend } = getBackendBridge();
  const token = getApiToken();
  if (hasBackend && token) {
    const endpoint = '/api/admin/users/export.xlsx?t=' + Date.now();
    const url = lb && typeof lb.apiUrl === 'function' ? lb.apiUrl(endpoint) : endpoint;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let errMsg = `Could not export users.xlsx from server (HTTP ${res.status}).`;
      try {
        const parsedErr = JSON.parse(errText);
        if (parsedErr?.error) errMsg = String(parsedErr.error);
      } catch {
        if (errText.trim()) errMsg = errText.trim().slice(0, 240);
      }
      throw new Error(errMsg);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = 'users.xlsx';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } finally {
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    }
    const userCount = Number(res.headers.get('x-user-count')) || state.allUsers.length;
    const requestCount = Number(res.headers.get('x-request-count')) || state.allRequests.length;
    const progressCount = Number(res.headers.get('x-progress-count')) || Object.keys(baseWorkbookStore.progress || {}).length;
    const catalogCount = Number(res.headers.get('x-catalog-count')) || Object.keys(state.lessonCatalog || {}).length;
    return {
      fileName: 'users.xlsx',
      userCount,
      requestCount,
      progressCount,
      catalogCount
    };
  }

  const xlsx = await ensureXlsxLoaded();
  if (!xlsx) throw new Error('SheetJS library is not loaded.');

  const dataset = getMergedDataset();
  reconcileDatasetWithLessons(dataset);
  const userRows = Object.values(dataset.users).map(({ profile, passwordHash }) => ({
    uid: profile.uid,
    username: profile.username || '',
    email: profile.email || '',
    phoneNumber: profile.phoneNumber || '',
    dob: profile.dob || '',
    passwordHash: passwordHash || '',
    role: profile.role || 'student',
    accountStatus: normalizeAccountStatus(profile.accountStatus, profile.email),
    membershipStatus: profile.membershipStatus || 'free',
    membershipPlan: profile.membershipPlan || 'none',
    membershipExpiresAt: profile.membershipExpiresAt || '',
    membershipUpdatedAt: String(profile.membershipUpdatedAt || ''),
    subscribedLessonIds: (profile.subscribedLessonIds || []).join(','),
    subscribedCourses: (profile.subscribedCourses || []).join(','),
    practiceLessonIds: (profile.practiceLessonIds || []).join(','),
    practiceCourses: (profile.practiceCourses || []).join(','),
    mustChangePassword: profile.mustChangePassword ? 'true' : 'false',
    isNewUser: profile.isNewUser ? 'true' : 'false',
    createdAt: pickEarliestRegistrationIso(profile.registeredAt, profile.createdAt) || String(profile.createdAt || ''),
    updatedAt: String(profile.updatedAt || '')
  }));

  const reqRows = sortedRequestsList(dataset).map((r) => ({
    requestId: r.requestId,
    userId: r.userId,
    username: r.username,
    userEmail: r.userEmail,
    userPhone: r.userPhone,
    planType: r.planType,
    lessonId: r.lessonId,
    courseName: r.courseName || '',
    lessonTitle: r.lessonTitle,
    amountLabel: r.amountLabel,
    contactChannel: r.contactChannel,
    contactHandle: r.contactHandle,
    note: r.note,
    status: r.status,
    adminNote: r.adminNote,
    createdAt: String(r.createdAt || ''),
    updatedAt: String(r.updatedAt || '')
  }));

  const progRows = Object.values(dataset.progress).map((p) => ({
    uid: p.uid,
    currentStreak: p.currentStreak || 0,
    bestStreak: p.bestStreak || 0,
    lastCompletedDate: p.lastCompletedDate || '',
    streakDates: (p.streakDates || []).join(','),
    completedLessonIds: (p.completedLessonIds || []).join(','),
    reminderEnabled: p.reminderEnabled !== false ? 'true' : 'false',
    reminderTime: p.reminderTime || '18:00',
    lastNotifiedDate: p.lastNotifiedDate || '',
    updatedAt: String(p.updatedAt || '')
  }));

  const catRows = Object.values(dataset.lessonCatalog).map((c) => ({
    lessonId: c.lessonId,
    title: c.title,
    course: c.course || '',
    audience: c.audience,
    accessType: c.accessType,
    price: Number(c.price) || 0,
    practicePrice: Number(c.practicePrice) || 0,
    hasExercises: typeof c.hasExercises === 'boolean' ? (c.hasExercises ? 'true' : 'false') : 'true',
    showInLessonPage: typeof c.showInLessonPage === 'boolean' ? (c.showInLessonPage ? 'true' : 'false') : 'true',
    updatedBy: c.updatedBy || '',
    updatedAt: String(c.updatedAt || '')
  }));

  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(
    wb,
    userRows.length
      ? xlsx.utils.json_to_sheet(userRows)
      : xlsx.utils.aoa_to_sheet([
          ['uid', 'username', 'email', 'phoneNumber', 'dob', 'passwordHash', 'role', 'accountStatus', 'membershipStatus', 'membershipPlan', 'membershipExpiresAt', 'membershipUpdatedAt', 'subscribedLessonIds', 'subscribedCourses', 'practiceLessonIds', 'practiceCourses', 'mustChangePassword', 'isNewUser', 'createdAt', 'updatedAt']
        ]),
    'Users'
  );
  xlsx.utils.book_append_sheet(
    wb,
    reqRows.length
      ? xlsx.utils.json_to_sheet(reqRows)
      : xlsx.utils.aoa_to_sheet([
          ['requestId', 'userId', 'username', 'userEmail', 'userPhone', 'planType', 'lessonId', 'courseName', 'lessonTitle', 'amountLabel', 'contactChannel', 'contactHandle', 'note', 'status', 'adminNote', 'createdAt', 'updatedAt']
        ]),
    'Requests'
  );
  xlsx.utils.book_append_sheet(
    wb,
    progRows.length
      ? xlsx.utils.json_to_sheet(progRows)
      : xlsx.utils.aoa_to_sheet([
          ['uid', 'currentStreak', 'bestStreak', 'lastCompletedDate', 'streakDates', 'completedLessonIds', 'reminderEnabled', 'reminderTime', 'lastNotifiedDate', 'updatedAt']
        ]),
    'Progress'
  );
  xlsx.utils.book_append_sheet(
    wb,
    catRows.length
      ? xlsx.utils.json_to_sheet(catRows)
      : xlsx.utils.aoa_to_sheet([
          ['lessonId', 'title', 'course', 'audience', 'accessType', 'price', 'practicePrice', 'hasExercises', 'showInLessonPage', 'updatedBy', 'updatedAt']
        ]),
    'Catalog'
  );

  xlsx.writeFile(wb, 'users.xlsx');
  return {
    fileName: 'users.xlsx',
    userCount: userRows.length,
    requestCount: reqRows.length,
    progressCount: progRows.length,
    catalogCount: catRows.length
  };
}

async function importUsersWorkbook(arrayBuffer: ArrayBuffer): Promise<{
  userCount: number;
  requestCount: number;
  progressCount: number;
  catalogCount: number;
}> {
  if (!state.user || !getComputedAdmin()) throw new Error('Administrator access required.');
  const xlsx = await ensureXlsxLoaded();
  if (!xlsx) throw new Error('SheetJS library is not loaded.');

  const wb = xlsx.read(arrayBuffer, { type: 'array' });
  const parsed = parseWorkbookToDataset(wb, xlsx);
  const userCount = Object.keys(parsed.users).length;
  if (userCount === 0) {
    throw new Error('No valid user rows with email column found in the uploaded Excel file.');
  }

  // Stamp imported entries cleanly so they apply immediately in the active browser
  const stamp = new Date().toISOString();
  const overlay = readOverlayStore();
  overlay.users = {};
  overlay.requests = {};
  overlay.progress = {};
  overlay.lessonCatalog = {};

  for (const [uid, rec] of Object.entries(parsed.users)) {
    const baseRec = baseWorkbookStore.users[uid];
    const baseMs = baseRec ? parseIsoTimestamp(baseRec.profile.updatedAt) : 0;
    const recMs = parseIsoTimestamp(rec.profile.updatedAt);
    overlay.users[uid] = {
      profile: {
        ...rec.profile,
        updatedAt: recMs >= baseMs && rec.profile.updatedAt ? rec.profile.updatedAt : stamp
      },
      passwordHash: rec.passwordHash
    };
  }
  for (const [id, r] of Object.entries(parsed.requests)) {
    overlay.requests[id] = { ...r, updatedAt: r.updatedAt || stamp };
  }
  for (const [uid, p] of Object.entries(parsed.progress)) {
    overlay.progress[uid] = { ...p, updatedAt: p.updatedAt || stamp };
  }
  for (const [id, c] of Object.entries(parsed.lessonCatalog)) {
    overlay.lessonCatalog[id] = { ...c, updatedAt: c.updatedAt || stamp };
  }
  writeOverlayStore(overlay);

  const merged = getMergedDataset();
  reconcileDatasetWithLessons(merged);
  syncMemoryFromDataset(merged, state.user.uid);
  emitState();

  const { hasBackend } = getBackendBridge();
  if (hasBackend && getApiToken()) {
    await syncLocalDataToDatabase({ silent: false });
  }

  return {
    userCount,
    requestCount: Object.keys(parsed.requests).length,
    progressCount: Object.keys(parsed.progress).length,
    catalogCount: Object.keys(parsed.lessonCatalog).length
  };
}

async function reloadUsersWorkbookFromRepo(): Promise<ExcelSyncSummary> {
  await loadBaseWorkbookFromExcel(true, true);
  const merged = getMergedDataset();
  reconcileDatasetWithLessons(merged);
  syncMemoryFromDataset(merged);
  emitState();
  return getExcelSyncSummary();
}

// --- Access Evaluation Helpers ---

function getLessonPricing(lesson: {
  id?: string;
  lessonId?: string;
  course?: string;
  category?: string;
  categoryKey?: string;
  accessType?: string;
  access?: string;
  isFree?: unknown;
  price?: unknown;
  practicePrice?: unknown;
  hasExercises?: unknown;
  exerciseCount?: unknown;
  updatedAt?: string;
  updated_at?: string;
}): { accessType: 'free' | 'paid'; price: number; practicePrice: number; hasExercises: boolean } {
  const id = sanitizeDocId(lesson?.id || lesson?.lessonId || '');
  const catalogEntry = state.lessonCatalog[id] || baseWorkbookStore.lessonCatalog[id];
  const defaultLessonFull = getDefaultLessonPrice();
  const defaultLessonPrac = getDefaultPracticePrice();
  const LEGACY_ZERO_CUTOFF_MS = Date.parse('2026-11-30T00:00:00.000Z');

  const parseNonNegativeOrNull = (val: unknown): number | null => {
    if (val === undefined || val === null) return null;
    if (typeof val === 'string' && val.trim() === '') return 0;
    const cleaned = typeof val === 'string' ? Number(val.replace(/,/g, '').trim()) : Number(val);
    return Number.isFinite(cleaned) && cleaned >= 0 ? Math.round(cleaned) : null;
  };

  const hasEx = lessonHasExercises({
    id,
    lessonId: id,
    hasExercises: typeof lesson?.hasExercises === 'boolean' ? lesson.hasExercises : catalogEntry?.hasExercises,
    exerciseCount: typeof lesson?.exerciseCount === 'number' ? lesson.exerciseCount : undefined
  });

  const lessonPracVal = parseNonNegativeOrNull(lesson?.practicePrice);
  const catPracVal = parseNonNegativeOrNull(catalogEntry?.practicePrice);

  let resolvedPracticePrice = 0;
  if (catPracVal !== null) {
    const catMs = parseIsoTimestamp(catalogEntry?.updatedAt);
    if (catPracVal === 0 && catMs > 0 && catMs < LEGACY_ZERO_CUTOFF_MS) {
      resolvedPracticePrice = lessonPracVal !== null && lessonPracVal > 0 ? lessonPracVal : defaultLessonPrac;
    } else {
      resolvedPracticePrice = catPracVal;
    }
  } else if (lessonPracVal !== null) {
    const lesMs = parseIsoTimestamp(lesson?.updatedAt || lesson?.updated_at);
    if (lessonPracVal === 0 && lesMs > 0 && lesMs < LEGACY_ZERO_CUTOFF_MS) {
      resolvedPracticePrice = defaultLessonPrac;
    } else {
      resolvedPracticePrice = lessonPracVal;
    }
  } else {
    resolvedPracticePrice = 0;
  }

  if (catalogEntry) {
    const isPaid = catalogEntry.accessType === 'paid';
    const catPriceNum = parseNonNegativeOrNull(catalogEntry.price);
    return {
      accessType: isPaid ? 'paid' : 'free',
      price: isPaid ? (catPriceNum !== null && catPriceNum > 0 ? catPriceNum : defaultLessonFull) : 0,
      practicePrice: isPaid ? resolvedPracticePrice : 0,
      hasExercises: hasEx
    };
  }

  const rawAccess = String(lesson?.accessType || lesson?.access || '').trim().toLowerCase();
  if (rawAccess === 'free' || lesson?.isFree === true || String(lesson?.isFree).toLowerCase() === 'true') {
    return { accessType: 'free', price: 0, practicePrice: 0, hasExercises: hasEx };
  }
  if (rawAccess === 'paid' || rawAccess === 'premium' || lesson?.isFree === false || String(lesson?.isFree).toLowerCase() === 'false') {
    const p = parseNonNegativeOrNull(lesson?.price);
    return {
      accessType: 'paid',
      price: p !== null && p > 0 ? p : defaultLessonFull,
      practicePrice: resolvedPracticePrice,
      hasExercises: hasEx
    };
  }

  const cat = String(lesson?.categoryKey || '').toLowerCase();
  if (cat === 'basics' || cat === 'pinyin' || id.includes('basics') || id.includes('pinyin')) {
    return { accessType: 'free', price: 0, practicePrice: 0, hasExercises: hasEx };
  }
  const parsedPrice = parseNonNegativeOrNull(lesson?.price);
  return {
    accessType: 'paid',
    price: parsedPrice !== null && parsedPrice > 0 ? parsedPrice : defaultLessonFull,
    practicePrice: resolvedPracticePrice,
    hasExercises: hasEx
  };
}

function hasActiveMembership(): boolean {
  const profile = state.profile;
  if (!profile) return false;
  if (normalizeAccountStatus(profile.accountStatus, profile.email) === 'inactive') return false;
  if (getComputedAdmin()) return true;
  const life = evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt);
  if (life.status !== 'active' && life.status !== 'grace_period') return false;

  if (profile.membershipPlan === 'monthly' || profile.membershipPlan === 'annual') {
    return isTimePassActive(profile);
  }
  return false;
}

function getCourseAccessMode(courseName: string): 'full' | 'practice' | 'none' {
  const profile = state.profile;
  if (!profile) return 'none';
  if (normalizeAccountStatus(profile.accountStatus, profile.email) === 'inactive') return 'none';
  if (getComputedAdmin()) return 'full';
  const life = evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt);
  if (life.status === 'inactive') return 'none';
  if (hasActiveMembership()) return 'full';

  const targetSlug = courseSlug(normalizeCourseName(courseName));
  if (!targetSlug) return 'none';

  const fullCourses = [...(profile.subscribedCourses || []), ...(profile.coursePasses || [])];
  if (fullCourses.some((c) => courseSlug(normalizeCourseName(c)) === targetSlug)) {
    return 'full';
  }
  if ((profile.practiceCourses || []).some((c) => courseSlug(normalizeCourseName(c)) === targetSlug)) {
    return 'practice';
  }
  return 'none';
}

function hasCourseAccess(courseName: string): boolean {
  return getCourseAccessMode(courseName) === 'full';
}

function hasPendingRequest(): boolean {
  return state.myRequests.some((r) => r.status === 'pending');
}

function getLessonAccessMode(lesson: {
  id?: string;
  lessonId?: string;
  course?: string;
  category?: string;
  categoryKey?: string;
  accessType?: string;
  access?: string;
  isFree?: unknown;
  price?: unknown;
}): 'full' | 'practice' | 'none' {
  const pricing = getLessonPricing(lesson);
  if (pricing.accessType === 'free') return 'full';

  const profile = state.profile;
  if (!profile) return 'none';
  if (normalizeAccountStatus(profile.accountStatus, profile.email) === 'inactive') return 'none';
  if (getComputedAdmin()) return 'full';
  const life = evaluateMembershipLifecycle(profile.membershipStatus, profile.membershipExpiresAt);
  if (life.status === 'inactive') return 'none';
  if (hasActiveMembership()) return 'full';

  const cMode = getCourseAccessMode(getLessonCourseName(lesson));
  if (cMode === 'full') return 'full';

  const idKey = normalizeLessonIdKey(lesson?.id || lesson?.lessonId || '');
  if (idKey && !isLessonIdActive(idKey)) return 'none';

  if (idKey && (profile.subscribedLessonIds || []).some((x) => normalizeLessonIdKey(x) === idKey)) {
    return 'full';
  }
  if (cMode === 'practice') return 'practice';
  if (idKey && (profile.practiceLessonIds || []).some((x) => normalizeLessonIdKey(x) === idKey)) {
    return 'practice';
  }
  return 'none';
}

function canAccessLesson(lesson: {
  id?: string;
  lessonId?: string;
  course?: string;
  category?: string;
  categoryKey?: string;
  accessType?: string;
  access?: string;
  isFree?: unknown;
  price?: unknown;
}): boolean {
  return getLessonAccessMode(lesson) !== 'none';
}

// --- Authenticated User Progress, Streak, Rank & Reminder Persistence ---

function getLocalDateStr(date = new Date()): string {
  const d = new Date(date);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getDateDiffDays(dateStr1: string, dateStr2: string): number {
  if (!dateStr1 || !dateStr2) return Infinity;
  const d1 = new Date(`${dateStr1}T00:00:00`);
  const d2 = new Date(`${dateStr2}T00:00:00`);
  return Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
}

function sanitizeDateStr(raw?: string | null): string {
  const val = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : '';
}

function sanitizeTimeStr(raw?: string | null): string {
  const val = String(raw || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(val) ? val : '18:00';
}

export interface RankDefinition {
  level: number;
  rank: string;
  chineseRank: string;
  minCompleted: number;
  icon: string;
  cls: string;
  nextRequired: number | null;
}

export interface RankInfo extends RankDefinition {
  class: string;
  count: number;
  progressPercent: number;
  progressText: string;
  nextRankName: string;
  nextRankLabel: string;
  neededForNext: number;
}

export interface ProgressSummary {
  isSignedIn: boolean;
  uid: string;
  totalCompleted: number;
  completedLessonIds: string[];
  currentStreak: number;
  bestStreak: number;
  lastCompletedDate: string;
  streakDates: string[];
  completedToday: boolean;
  reminderEnabled: boolean;
  reminderTime: string;
  lastNotifiedDate: string;
  rank: RankInfo;
}

const RANK_DEFINITIONS: RankDefinition[] = [
  { level: 1, rank: 'Novice', chineseRank: '初学者', minCompleted: 0, icon: '🌱', cls: 'rank-novice', nextRequired: 1 },
  { level: 2, rank: 'Scholar', chineseRank: '学者', minCompleted: 1, icon: '📚', cls: 'rank-scholar', nextRequired: 2 },
  { level: 3, rank: 'Master', chineseRank: '大师', minCompleted: 2, icon: '👑', cls: 'rank-master', nextRequired: null }
];

let progressMutationSeq = 0;

function dedupeCompletedLessonIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const byKey = new Map<string, string>();
  for (const raw of ids) {
    const clean = String(raw || '').trim().slice(0, 128);
    if (!clean) continue;
    const key = normalizeLessonIdKey(clean);
    if (!key) continue;
    if (!byKey.has(key)) {
      byKey.set(key, clean);
    }
  }
  return Array.from(byKey.values()).slice(-200);
}

function getRankInfo(completedCount?: number): RankInfo {
  const count =
    typeof completedCount === 'number' && Number.isFinite(completedCount)
      ? Math.max(0, Math.floor(completedCount))
      : state.user
        ? (getUserProgress()?.completedLessonIds?.length || 0)
        : 0;

  let current = RANK_DEFINITIONS[0];
  for (let i = RANK_DEFINITIONS.length - 1; i >= 0; i--) {
    if (count >= RANK_DEFINITIONS[i].minCompleted) {
      current = RANK_DEFINITIONS[i];
      break;
    }
  }

  let progressPercent = 100;
  let progressText = 'Maximum Rank Achieved!';
  let nextRankName = 'Max Rank';
  let nextRankLabel = 'Max Rank';
  let neededForNext = 0;

  if (current.nextRequired !== null) {
    const prevMin = current.minCompleted;
    const nextReq = current.nextRequired;
    const numerator = Math.max(0, count - prevMin);
    const denominator = Math.max(1, nextReq - prevMin);
    progressPercent = Math.min(100, Math.round((numerator / denominator) * 100));
    progressText = `${count} / ${nextReq} completed`;
    const nextDef = RANK_DEFINITIONS.find((d) => d.minCompleted === current.nextRequired);
    nextRankLabel = nextDef ? nextDef.rank : 'Next Rank';
    nextRankName = `Next: ${nextRankLabel}`;
    neededForNext = Math.max(1, nextReq - count);
  }

  return {
    ...current,
    class: current.cls,
    count,
    progressPercent,
    progressText,
    nextRankName,
    nextRankLabel,
    neededForNext
  };
}

const VALID_LESSON_TABS: LessonTabKey[] = ['video', 'listening', 'reading', 'writing', 'speaking', 'bonus'];

function sanitizeLessonTabProgress(rawTp: unknown): LessonTabProgress | undefined {
  return normalizeLessonProgressEntryClient(rawTp) || undefined;
}

function sanitizeSkillProgressMap(raw: unknown): Record<string, LessonSkillMap> {
  const out: Record<string, LessonSkillMap> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const skillKeys: SkillCategory[] = ['listening', 'reading', 'writing', 'speaking'];
  for (const [rawLessonId, rawEntry] of Object.entries(raw as Record<string, unknown>).slice(0, 100)) {
    const cleanLessonId = String(rawLessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    if (!cleanLessonId || !rawEntry || typeof rawEntry !== 'object') continue;
    const lessonObj: LessonSkillMap = {};
    for (const sk of skillKeys) {
      const src = (rawEntry as Record<string, unknown>)[sk];
      if (!src || typeof src !== 'object') continue;
      const obj = src as Record<string, unknown>;
      const attempted = Math.max(0, Math.min(10000, Math.round(Number(obj.attempted ?? obj.attempts) || 0)));
      const correct = Math.max(0, Math.min(attempted || 10000, Math.round(Number(obj.correct) || 0)));
      const bestScore = Math.max(0, Math.min(100, Math.round(Number(obj.bestScore ?? obj.scorePct) || 0)));
      lessonObj[sk] = {
        attempted,
        correct,
        bestScore,
        completed: Boolean(obj.completed || bestScore >= 60 || correct > 0),
        updatedAt: String(obj.updatedAt || '').trim().slice(0, 40)
      };
    }
    const tabProg = sanitizeLessonTabProgress((rawEntry as Record<string, unknown>).tabProgress);
    if (tabProg) {
      lessonObj.tabProgress = tabProg;
    }
    if (Object.keys(lessonObj).length > 0) {
      out[cleanLessonId] = lessonObj;
    }
  }
  return out;
}

function sanitizeMissedItemsList(raw: unknown): MissedItemEntry[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, MissedItemEntry>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const text = String(obj.text || '').trim().slice(0, 120);
    if (!text) continue;
    const rawSkill = String(obj.skill || '').toLowerCase();
    const skill: SkillCategory =
      rawSkill === 'listening' || rawSkill === 'reading' || rawSkill === 'writing' || rawSkill === 'speaking'
        ? rawSkill
        : 'reading';
    const lessonId = String(obj.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
    const key = String(obj.key || `${lessonId}:${skill}:${text}`).trim().slice(0, 160);
    const prev = byKey.get(key);
    const count = Math.max(1, Math.min(5000, Math.round(Number(obj.count) || 1)));
    byKey.set(key, {
      key,
      text,
      pinyin: String(obj.pinyin || '').trim().slice(0, 140),
      meaning: String(obj.meaning || '').trim().slice(0, 180),
      skill,
      lessonId,
      count: prev ? Math.max(prev.count, count) : count,
      lastMissedAt: String(obj.lastMissedAt || '').trim().slice(0, 40)
    });
  }
  return Array.from(byKey.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 80);
}

function createDefaultUserProgress(uid: string): UserProgress {
  return {
    uid,
    currentStreak: 0,
    bestStreak: 0,
    lastCompletedDate: '',
    streakDates: [],
    completedLessonIds: [],
    reminderEnabled: true,
    reminderTime: '18:00',
    lastNotifiedDate: '',
    skillProgress: {},
    missedItems: []
  };
}

function normalizeUserProgress(raw: Partial<UserProgress> | null | undefined, uid: string): UserProgress {
  const base = createDefaultUserProgress(uid);
  if (!raw) return base;
  const completedLessonIds = dedupeCompletedLessonIds(raw.completedLessonIds);
  let lastCompletedDate = sanitizeDateStr(raw.lastCompletedDate);
  const storedStreak = Math.min(10000, Math.max(0, Math.round(Number(raw.currentStreak) || 0)));
  const today = getLocalDateStr();
  let effectiveStreak = storedStreak;
  if (completedLessonIds.length === 0 || !lastCompletedDate) {
    effectiveStreak = 0;
    if (completedLessonIds.length === 0) {
      lastCompletedDate = '';
    }
  } else {
    const diff = getDateDiffDays(lastCompletedDate, today);
    if (diff > 1) {
      effectiveStreak = 0;
    } else if (diff === 0 || diff === 1) {
      effectiveStreak = Math.max(1, storedStreak);
    }
  }
  const bestStreak = Math.min(10000, Math.max(effectiveStreak, Math.round(Number(raw.bestStreak) || 0)));
  const streakDates = Array.isArray(raw.streakDates)
    ? Array.from(new Set(raw.streakDates.map((d) => sanitizeDateStr(d)).filter(Boolean))).slice(-366)
    : [];
  return {
    uid,
    currentStreak: effectiveStreak,
    bestStreak,
    lastCompletedDate,
    streakDates,
    completedLessonIds,
    reminderEnabled: raw.reminderEnabled !== false,
    reminderTime: sanitizeTimeStr(raw.reminderTime),
    lastNotifiedDate: sanitizeDateStr(raw.lastNotifiedDate),
    skillProgress: sanitizeSkillProgressMap(raw.skillProgress),
    missedItems: sanitizeMissedItemsList(raw.missedItems),
    updatedAt: raw.updatedAt
  };
}

function pickBestUserProgress(
  uid: string,
  ...candidates: Array<Partial<UserProgress> | null | undefined>
): UserProgress | null {
  let best: UserProgress | null = null;
  let bestScore = -1;
  for (const cand of candidates) {
    if (!cand || typeof cand !== 'object') continue;
    const norm = normalizeUserProgress(cand, uid);
    const ts = parseIsoTimestamp(norm.updatedAt);
    const skillCount = Object.keys(norm.skillProgress || {}).length;
    const hasActivity =
      norm.completedLessonIds.length > 0 ||
      norm.currentStreak > 0 ||
      norm.bestStreak > 0 ||
      skillCount > 0 ||
      Boolean(norm.lastCompletedDate);
    // Prefer candidates with explicit updatedAt; treat timestamp-less activity-free defaults as lowest priority (0).
    const score = ts > 0 ? ts : hasActivity ? 1 : 0;
    const bestSkillCount = best ? Object.keys(best.skillProgress || {}).length : 0;
    if (
      !best ||
      score > bestScore ||
      (score === bestScore &&
        (norm.completedLessonIds.length > best.completedLessonIds.length || skillCount > bestSkillCount))
    ) {
      best = norm;
      bestScore = score;
    }
  }
  return best;
}

function getUserProgress(): UserProgress | null {
  ensureActiveSessionFromBridge();
  if (!state.user) return null;
  const ovProg = readOverlayStore().progress?.[state.user.uid] || null;
  const base = pickBestUserProgress(state.user.uid, state.userProgress, ovProg) || createDefaultUserProgress(state.user.uid);
  const ls = getLearningState();
  const lpMap = parseLessonProgressMap(ls.lessonProgressJson);
  if (Object.keys(lpMap).length === 0) return base;
  const hydratedSkills: Record<string, LessonSkillMap> = { ...(base.skillProgress || {}) };
  for (const [lid, entry] of Object.entries(lpMap)) {
    const cur = hydratedSkills[lid] ? { ...hydratedSkills[lid] } : {};
    const mergedTp = mergeLessonProgressEntries(cur.tabProgress, entry);
    if (mergedTp) cur.tabProgress = mergedTp;
    hydratedSkills[lid] = cur;
  }
  return {
    ...base,
    skillProgress: hydratedSkills
  };
}

function isLessonCompleted(lessonId: string): boolean {
  ensureActiveSessionFromBridge();
  if (!state.user) return false;
  const key = normalizeLessonIdKey(lessonId);
  if (!key) return false;
  const progress = getUserProgress();
  if (!progress || !Array.isArray(progress.completedLessonIds)) return false;
  return progress.completedLessonIds.some((id) => normalizeLessonIdKey(id) === key);
}

function getProgressSummary(): ProgressSummary {
  ensureActiveSessionFromBridge();
  const isSignedIn = Boolean(state.user);
  if (!isSignedIn) {
    return {
      isSignedIn: false,
      uid: '',
      totalCompleted: 0,
      completedLessonIds: [],
      currentStreak: 0,
      bestStreak: 0,
      lastCompletedDate: '',
      streakDates: [],
      completedToday: false,
      reminderEnabled: false,
      reminderTime: '18:00',
      lastNotifiedDate: '',
      rank: getRankInfo(0)
    };
  }
  const progress = getUserProgress();
  const completedLessonIds =
    progress && Array.isArray(progress.completedLessonIds) ? [...progress.completedLessonIds] : [];
  const totalCompleted = completedLessonIds.length;
  const currentStreak = progress ? Number(progress.currentStreak) || 0 : 0;
  const bestStreak = progress ? Number(progress.bestStreak) || 0 : 0;
  const lastCompletedDate = progress ? progress.lastCompletedDate || '' : '';
  const streakDates = progress && Array.isArray(progress.streakDates) ? [...progress.streakDates] : [];
  const today = getLocalDateStr();
  const completedToday = Boolean(totalCompleted > 0 && lastCompletedDate && lastCompletedDate === today);
  return {
    isSignedIn: true,
    uid: state.user ? state.user.uid : '',
    totalCompleted,
    completedLessonIds,
    currentStreak,
    bestStreak,
    lastCompletedDate,
    streakDates,
    completedToday,
    reminderEnabled: progress ? progress.reminderEnabled !== false : true,
    reminderTime: progress ? progress.reminderTime || '18:00' : '18:00',
    lastNotifiedDate: progress ? progress.lastNotifiedDate || '' : '',
    rank: getRankInfo(totalCompleted)
  };
}

async function persistUserProgress(next: UserProgress): Promise<UserProgress> {
  if (!ensureActiveSessionFromBridge() || !state.user) throw new Error('Sign in required to save progress.');

  const mySeq = ++progressMutationSeq;
  const startEpoch = authSessionEpoch;
  const targetUid = state.user.uid;
  const nowIso = new Date().toISOString();
  const normalized = normalizeUserProgress(
    {
      ...next,
      uid: targetUid,
      completedLessonIds: dedupeCompletedLessonIds(next.completedLessonIds),
      updatedAt: nowIso
    },
    targetUid
  );
  const payload: UserProgress = {
    ...normalized,
    uid: targetUid,
    updatedAt: nowIso
  };

  // Update in-memory state, local overlay, session cache, and notify all subscribers synchronously
  // so Hub summary, Lesson Complete modal, Goal Reminder, and cards stay in lockstep immediately.
  state.userProgress = { ...payload };
  const overlay = readOverlayStore();
  overlay.progress[targetUid] = { ...payload };
  writeOverlayStore(overlay);
  saveSessionCache();
  emitState();

  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken() : false);
  if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch || state.user?.uid !== targetUid) {
    return payload;
  }
  if (hasBackend && hasToken) {
    const res = await backendApiFetch('/api/progress', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }).catch(() => null);
    if (explicitLoggedOutFlag || authSessionEpoch !== startEpoch || state.user?.uid !== targetUid) {
      return payload;
    }
    if (res?.ok && res.data?.userProgress && mySeq === progressMutationSeq) {
      const confirmed = normalizeUserProgress(res.data.userProgress, targetUid);
      state.userProgress = confirmed;
      const freshOverlay = readOverlayStore();
      freshOverlay.progress[targetUid] = { ...confirmed };
      writeOverlayStore(freshOverlay);
      saveSessionCache();
      emitState();
    }
    if (mySeq === progressMutationSeq && state.userProgress) {
      void syncUserProgressToFirestore(state.userProgress as UserProgress);
    }
  } else if (mySeq === progressMutationSeq && state.userProgress) {
    void syncUserProgressToFirestore(state.userProgress as UserProgress);
  }

  return (state.userProgress || payload) as UserProgress;
}

async function recordLessonCompletedProgress(lessonId: string, completed = true): Promise<UserProgress | null> {
  if (!ensureActiveSessionFromBridge() || !state.user) return null;

  const cleanId = String(lessonId || '').trim().slice(0, 128);
  const targetKey = normalizeLessonIdKey(cleanId);
  const current = getUserProgress() || createDefaultUserProgress(state.user.uid);
  const completedMap = new Map<string, string>();
  for (const existingId of dedupeCompletedLessonIds(current.completedLessonIds)) {
    const k = normalizeLessonIdKey(existingId);
    if (k) completedMap.set(k, existingId);
  }

  if (cleanId && targetKey) {
    if (completed) {
      if (!completedMap.has(targetKey)) {
        completedMap.set(targetKey, cleanId);
      }
    } else {
      completedMap.delete(targetKey);
    }
  }

  let currentStreak = current.currentStreak;
  let bestStreak = current.bestStreak;
  let lastCompletedDate = current.lastCompletedDate;
  const streakDates = [...(current.streakDates || [])];

  if (completed && completedMap.size > 0) {
    const today = getLocalDateStr();
    if (!lastCompletedDate) {
      currentStreak = 1;
    } else {
      const diff = getDateDiffDays(lastCompletedDate, today);
      if (diff === 0) {
        currentStreak = Math.max(1, currentStreak);
      } else if (diff === 1) {
        currentStreak = currentStreak + 1;
      } else {
        currentStreak = 1;
      }
    }
    lastCompletedDate = today;
    if (!streakDates.includes(today)) {
      streakDates.push(today);
    }
    bestStreak = Math.max(bestStreak, currentStreak);
  } else if (completedMap.size === 0) {
    currentStreak = 0;
    lastCompletedDate = '';
  }

  const nextSkills = sanitizeSkillProgressMap(current.skillProgress || {});
  const nowIso = new Date().toISOString();
  if (completed && cleanId) {
    const existingTp = nextSkills[cleanId]?.tabProgress;
    const totalTabs = Number(existingTp?.totalTabs) || 6;
    const allTabs = CLIENT_LESSON_TAB_ORDER.slice(0, totalTabs);
    const completedTp: LessonTabProgress = {
      completedTabs:
        existingTp && existingTp.completedTabs.length >= totalTabs
          ? existingTp.completedTabs
          : allTabs,
      totalTabs,
      highestUnlockedTab: allTabs[allTabs.length - 1] || 'bonus',
      lastCompletedTab: existingTp?.lastCompletedTab || allTabs[allTabs.length - 1] || 'speaking',
      progressPct: 100,
      isCompleted: true,
      updatedAt: nowIso
    };
    nextSkills[cleanId] = {
      ...(nextSkills[cleanId] || {}),
      tabProgress: completedTp
    };
    void saveLearningState(
      {
        lessonProgressPatch: {
          lessonId: cleanId,
          entry: completedTp
        }
      },
      { immediate: true, silent: true }
    ).catch(() => {});
  }

  return persistUserProgress({
    ...current,
    currentStreak,
    bestStreak,
    lastCompletedDate,
    streakDates: streakDates.slice(-366),
    completedLessonIds: Array.from(completedMap.values()).slice(-200),
    skillProgress: nextSkills
  });
}

async function saveReminderPreferences(prefs: {
  enabled?: boolean;
  time?: string;
  lastNotifiedDate?: string;
}): Promise<UserProgress | null> {
  if (!ensureActiveSessionFromBridge() || !state.user) return null;

  const current = getUserProgress() || createDefaultUserProgress(state.user.uid);
  return persistUserProgress({
    ...current,
    reminderEnabled: typeof prefs.enabled === 'boolean' ? prefs.enabled : current.reminderEnabled,
    reminderTime: prefs.time !== undefined ? sanitizeTimeStr(prefs.time) : current.reminderTime,
    lastNotifiedDate:
      prefs.lastNotifiedDate !== undefined ? sanitizeDateStr(prefs.lastNotifiedDate) : current.lastNotifiedDate
  });
}

async function recordLessonSkillProgress(input: {
  lessonId: string;
  skill: SkillCategory;
  attemptedDelta?: number;
  correctDelta?: number;
  scorePct?: number;
  completed?: boolean;
  missedItem?: {
    text: string;
    pinyin?: string;
    meaning?: string;
  } | null;
}): Promise<UserProgress | null> {
  if (!ensureActiveSessionFromBridge() || !state.user) return null;
  const cleanLessonId = String(input?.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const skill = input?.skill;
  if (!cleanLessonId || !['listening', 'reading', 'writing', 'speaking'].includes(String(skill))) {
    return null;
  }
  const current = getUserProgress() || createDefaultUserProgress(state.user.uid);
  const nowIso = new Date().toISOString();
  const nextSkillMap = sanitizeSkillProgressMap(current.skillProgress || {});
  const lessonEntry: LessonSkillMap = { ...(nextSkillMap[cleanLessonId] || {}) };
  const prevSkill = lessonEntry[skill] || {
    attempted: 0,
    correct: 0,
    bestScore: 0,
    completed: false,
    updatedAt: nowIso
  };
  const attDelta = Math.max(0, Math.round(Number(input.attemptedDelta) || 0));
  const corDelta = Math.max(0, Math.round(Number(input.correctDelta) || 0));
  const nextAttempted = Math.min(10000, prevSkill.attempted + attDelta);
  const nextCorrect = Math.min(nextAttempted || 10000, prevSkill.correct + corDelta);
  const computedPct =
    input.scorePct !== undefined && Number.isFinite(Number(input.scorePct))
      ? Math.max(0, Math.min(100, Math.round(Number(input.scorePct))))
      : nextAttempted > 0
      ? Math.round((nextCorrect / nextAttempted) * 100)
      : prevSkill.bestScore;

  lessonEntry[skill] = {
    attempted: nextAttempted,
    correct: nextCorrect,
    bestScore: Math.max(prevSkill.bestScore, computedPct),
    completed: Boolean(prevSkill.completed || input.completed || computedPct >= 60 || corDelta > 0),
    updatedAt: nowIso
  };
  nextSkillMap[cleanLessonId] = lessonEntry;

  let nextMissed = sanitizeMissedItemsList(current.missedItems || []);
  if (input.missedItem && String(input.missedItem.text || '').trim()) {
    const text = String(input.missedItem.text).trim().slice(0, 120);
    const key = `${cleanLessonId}:${skill}:${text}`.slice(0, 160);
    const idx = nextMissed.findIndex((m) => m.key === key);
    if (idx >= 0) {
      nextMissed[idx] = {
        ...nextMissed[idx],
        count: Math.min(5000, nextMissed[idx].count + 1),
        pinyin: String(input.missedItem.pinyin || nextMissed[idx].pinyin || '').trim().slice(0, 140),
        meaning: String(input.missedItem.meaning || nextMissed[idx].meaning || '').trim().slice(0, 180),
        lastMissedAt: nowIso
      };
    } else {
      nextMissed.push({
        key,
        text,
        pinyin: String(input.missedItem.pinyin || '').trim().slice(0, 140),
        meaning: String(input.missedItem.meaning || '').trim().slice(0, 180),
        skill,
        lessonId: cleanLessonId,
        count: 1,
        lastMissedAt: nowIso
      });
    }
    nextMissed = sanitizeMissedItemsList(nextMissed);
  }

  return persistUserProgress({
    ...current,
    skillProgress: nextSkillMap,
    missedItems: nextMissed
  });
}

async function recordLessonTabProgress(input: {
  lessonId: string;
  completedTabs?: LessonTabKey[];
  totalTabs?: number;
  highestUnlockedTab?: LessonTabKey;
  lastCompletedTab?: LessonTabKey | '';
  progressPct?: number;
  isCompleted?: boolean;
}): Promise<UserProgress | null> {
  if (!ensureActiveSessionFromBridge() || !state.user) return null;
  const cleanLessonId = String(input?.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  if (!cleanLessonId) return null;

  const current = getUserProgress() || createDefaultUserProgress(state.user.uid);
  const nowIso = new Date().toISOString();
  const nextSkillMap = sanitizeSkillProgressMap(current.skillProgress || {});
  const lessonEntry: LessonSkillMap = { ...(nextSkillMap[cleanLessonId] || {}) };
  const existingUserMap = parseLessonProgressMap(getLearningState().lessonProgressJson);
  const prevTp: LessonTabProgress =
    mergeLessonProgressEntries(lessonEntry.tabProgress, existingUserMap[cleanLessonId]) || {
      completedTabs: [],
      totalTabs: Math.max(1, Math.min(8, Math.round(Number(input.totalTabs) || 6))),
      highestUnlockedTab: 'video',
      lastCompletedTab: '',
      progressPct: 0,
      isCompleted: false,
      updatedAt: nowIso
    };

  const incomingTp = normalizeLessonProgressEntryClient(
    {
      completedTabs: Array.isArray(input.completedTabs) ? input.completedTabs : [],
      totalTabs: input.totalTabs || prevTp.totalTabs || 6,
      highestUnlockedTab: input.highestUnlockedTab || prevTp.highestUnlockedTab || 'video',
      lastCompletedTab: input.lastCompletedTab || '',
      progressPct: input.progressPct,
      isCompleted: input.isCompleted,
      updatedAt: nowIso
    },
    input.totalTabs || prevTp.totalTabs || 6
  );

  const nextTp: LessonTabProgress =
    mergeLessonProgressEntries(prevTp, incomingTp) || {
      ...prevTp,
      updatedAt: nowIso
    };
  nextTp.updatedAt = nowIso;

  lessonEntry.tabProgress = nextTp;
  nextSkillMap[cleanLessonId] = lessonEntry;

  // Store canonical lesson progress directly on Users table (Firestore users/{uid} + /api/auth/learning-state)
  void saveLearningState(
    {
      lessonProgressPatch: {
        lessonId: cleanLessonId,
        entry: nextTp
      }
    },
    { immediate: false, silent: true }
  ).catch(() => {});

  return persistUserProgress({
    ...current,
    skillProgress: nextSkillMap
  });
}

async function resetLessonProgress(
  lessonId: string,
  initialTab: LessonTabKey = 'video',
  totalTabs = 6
): Promise<UserProgress | null> {
  if (!ensureActiveSessionFromBridge() || !state.user) return null;
  const cleanId = String(lessonId || '').trim().slice(0, 128);
  const cleanSkillKey = cleanId.replace(/[^a-zA-Z0-9_-]/g, '-');
  const targetKey = normalizeLessonIdKey(cleanId);
  if (!cleanId || !targetKey) return null;

  const firstTab: LessonTabKey = VALID_LESSON_TABS.includes(initialTab) ? initialTab : 'video';
  const current = getUserProgress() || createDefaultUserProgress(state.user.uid);
  const nextCompleted = dedupeCompletedLessonIds(current.completedLessonIds).filter(
    (id) => normalizeLessonIdKey(id) !== targetKey
  );

  const nowIso = new Date().toISOString();
  const nextSkillMap = sanitizeSkillProgressMap(current.skillProgress || {});
  const resolvedTotal = Math.max(1, Math.min(8, Math.round(Number(totalTabs) || 6)));
  const resetTp: LessonTabProgress = {
    completedTabs: [],
    totalTabs: resolvedTotal,
    highestUnlockedTab: firstTab,
    lastCompletedTab: '',
    progressPct: 0,
    isCompleted: false,
    updatedAt: nowIso
  };

  let matchedSkillEntry = false;
  for (const skKey of Object.keys(nextSkillMap)) {
    if (skKey === cleanSkillKey || normalizeLessonIdKey(skKey) === targetKey) {
      nextSkillMap[skKey] = {
        ...nextSkillMap[skKey],
        tabProgress: { ...resetTp }
      };
      matchedSkillEntry = true;
    }
  }
  if (!matchedSkillEntry && cleanSkillKey) {
    nextSkillMap[cleanSkillKey] = {
      tabProgress: { ...resetTp }
    };
  }

  void saveLearningState(
    {
      lastLessonId: cleanId,
      lastLessonTab: firstTab,
      lastLessonVideoIndex: 0,
      clearVideoLessonId: cleanId,
      lessonProgressPatch: {
        lessonId: cleanSkillKey || cleanId,
        entry: resetTp
      }
    },
    { immediate: true, silent: true }
  ).catch(() => {});

  return persistUserProgress({
    ...current,
    completedLessonIds: nextCompleted,
    skillProgress: nextSkillMap
  });
}

function getAdminAllUserProgress(): Record<string, UserProgress> {
  if (!getComputedAdmin()) return {};
  const dataset = getMergedDataset();
  const out: Record<string, UserProgress> = { ...(dataset.progress || {}) };
  for (const [uid, prog] of Object.entries(state.allProgress || {})) {
    const picked = pickBestUserProgress(uid, prog, out[uid]);
    if (picked) out[uid] = picked;
  }
  return out;
}

function subscribe(cb: (s: AuthState) => void): () => void {
  subscribers.add(cb);
  cb(getState());
  return () => {
    subscribers.delete(cb);
  };
}

const TEACHER_PRESENTATIONS_STORAGE_KEY = 'linguapath_teacher_presentations_v1';

function readLocalTeacherPresentations(): TeacherPresentationRecord[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TEACHER_PRESENTATIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && x.id) : [];
  } catch {
    return [];
  }
}

function writeLocalTeacherPresentations(list: TeacherPresentationRecord[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    safeLocalStorageSetItem(TEACHER_PRESENTATIONS_STORAGE_KEY, JSON.stringify(list.slice(0, 120)));
  } catch {
    // ignore storage quota errors
  }
}

function isHydratedPresentation(item: Partial<TeacherPresentationRecord> | null | undefined): boolean {
  if (!item || item.summaryOnly) return false;
  return typeof item.slidesJson === 'string' && item.slidesJson.trim().length > 2;
}

function readCachedTeacherPresentations(): TeacherPresentationRecord[] {
  return readLocalTeacherPresentations().sort(
    (a, b) => parseIsoTimestamp(b.updatedAt) - parseIsoTimestamp(a.updatedAt)
  );
}

function mergeTeacherPresentationLists(
  lists: TeacherPresentationRecord[][]
): TeacherPresentationRecord[] {
  const map = new Map<string, TeacherPresentationRecord>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || !item.id) continue;
      const existing = map.get(item.id);
      const exTs = parseIsoTimestamp(existing?.updatedAt);
      const inTs = parseIsoTimestamp(item.updatedAt);
      if (!existing) {
        map.set(item.id, { ...item });
      } else if (inTs > exTs) {
        // Newer summary replaces metadata; preserve cached slides ONLY if timestamps match
        map.set(item.id, { ...item });
      } else if (inTs === exTs) {
        // Same timestamp: prefer the hydrated record so slidesJson is never clobbered by a summary
        if (isHydratedPresentation(existing) && !isHydratedPresentation(item)) {
          map.set(item.id, { ...item, slidesJson: existing.slidesJson, summaryOnly: false });
        } else {
          map.set(item.id, { ...item });
        }
      } else if (item.summaryOnly && isHydratedPresentation(existing)) {
        // Older summary never overwrites newer hydrated deck
        continue;
      }
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => parseIsoTimestamp(b.updatedAt) - parseIsoTimestamp(a.updatedAt)
  );
}

function normalizeServerPresentationRecord(p: any, summaryMode: boolean): TeacherPresentationRecord {
  const isSummary = summaryMode || Boolean(p.summaryOnly);
  return {
    ...p,
    id: String(p.id || p.presentationId),
    title: String(p.title || 'Untitled Presentation'),
    templateLevel: String(p.templateLevel || p.level || 'Raw'),
    subject: String(p.subject || ''),
    slideCount: Number(p.slideCount ?? p.slidesCount) || 0,
    slidesJson: isSummary ? '[]' : String(p.slidesJson || '[]'),
    summaryOnly: isSummary,
    lessonId: String(p.lessonId || ''),
    lessonTitle: String(p.lessonTitle || ''),
    linkToLessonDownload: Boolean(p.linkToLessonDownload && p.lessonId),
    ownerUid: String(p.ownerUid || ''),
    ownerName: String(p.ownerName || 'Teacher'),
    createdAt: String(p.createdAt || ''),
    updatedAt: String(p.updatedAt || '')
  } as TeacherPresentationRecord;
}

async function fetchTeacherPresentations(opts?: { summary?: boolean }): Promise<TeacherPresentationRecord[]> {
  if (!getComputedTeacher()) {
    throw new Error('Teacher or Administrator access required.');
  }
  const summaryMode = Boolean(opts && opts.summary);
  const localList = readLocalTeacherPresentations();
  const localById = new Map<string, TeacherPresentationRecord>();
  localList.forEach((item) => {
    if (item && item.id) localById.set(item.id, item);
  });

  let apiSucceeded = false;
  const serverList: TeacherPresentationRecord[] = [];
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      const qs = summaryMode ? '?summary=1' : '';
      const res = await backendApiFetch(`/api/teacher/presentations${qs}`, { method: 'GET' });
      if (res.ok && res.data?.success && Array.isArray(res.data.presentations)) {
        apiSucceeded = true;
        for (const p of res.data.presentations) {
          if (p && (p.id || p.presentationId)) {
            const norm = normalizeServerPresentationRecord(p, summaryMode && Boolean(p.summaryOnly));
            if (norm.summaryOnly) {
              const cached = localById.get(norm.id);
              if (cached && isHydratedPresentation(cached) && parseIsoTimestamp(cached.updatedAt) === parseIsoTimestamp(norm.updatedAt)) {
                norm.slidesJson = cached.slidesJson;
                norm.summaryOnly = false;
              }
            }
            serverList.push(norm);
          }
        }
      }
    } catch {
      // fallback to Firestore below
    }
  }

  // API-first: skip slow Firestore auth wait, probe & full collection scan when primary API succeeds
  if (apiSucceeded) {
    const merged = mergeTeacherPresentationLists([serverList]);
    writeLocalTeacherPresentations(merged);
    return merged;
  }

  const firestoreList: TeacherPresentationRecord[] = [];
  await waitForFirebaseAuthReady(1000);
  if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await testFirestoreConnection().catch(() => false))) {
    try {
      const snap = await getDocs(collection(firestoreDb, 'teacherPresentations'));
      snap.forEach((docSnap) => {
        const raw = docSnap.data() as Record<string, unknown>;
        const id = String(raw.presentationId || raw.id || docSnap.id || '').trim();
        if (!id) return;
        const lessonId = String(raw.lessonId || '').trim();
        firestoreList.push({
          id,
          title: String(raw.title || 'Untitled Presentation'),
          templateLevel: String(raw.level || raw.templateLevel || 'Raw'),
          subject: String(raw.subject || ''),
          lessonId,
          lessonTitle: String(raw.lessonTitle || ''),
          linkToLessonDownload: Boolean(raw.linkToLessonDownload && lessonId),
          ownerUid: String(raw.ownerUid || ''),
          ownerName: String(raw.ownerName || ''),
          slideCount: Number(raw.slidesCount ?? raw.slideCount) || 0,
          slidesJson: String(raw.slidesJson || '[]'),
          summaryOnly: false,
          createdAt: firestoreTimestampToIso(raw.createdAt),
          updatedAt: firestoreTimestampToIso(raw.updatedAt) || new Date().toISOString()
        });
      });
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        void markFirestoreOffline();
      } else {
        try {
          handleFirestoreError(err, OperationType.LIST, 'teacherPresentations');
        } catch {
          // non-fatal Firestore fallback
        }
      }
    }
  }

  const merged = mergeTeacherPresentationLists([localList, firestoreList]);
  writeLocalTeacherPresentations(merged);
  return merged;
}

async function fetchTeacherPresentationById(presentationId: string): Promise<TeacherPresentationRecord | null> {
  if (!getComputedTeacher()) {
    throw new Error('Teacher or Administrator access required.');
  }
  const cleanId = sanitizeDocId(presentationId);
  if (!cleanId) return null;

  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  let found: TeacherPresentationRecord | null = null;
  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/teacher/presentations/${encodeURIComponent(cleanId)}`, { method: 'GET' });
      if (res.ok && res.data?.success && res.data?.presentation) {
        found = normalizeServerPresentationRecord(res.data.presentation, false);
        found.summaryOnly = false;
      } else if (res.status === 404 && !res.isHtml) {
        // Check legacy backend list fallback only if single-deck route returned 404? Keep Firestore fallback below
      }
    } catch {
      // fall back to Firestore or local cache below
    }
  }

  if (!found) {
    await waitForFirebaseAuthReady(900);
    if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await testFirestoreConnection().catch(() => false))) {
      try {
        const snap = await getDoc(doc(firestoreDb, 'teacherPresentations', cleanId));
        if (snap.exists()) {
          const raw = snap.data() as Record<string, unknown>;
          const lessonId = String(raw.lessonId || '').trim();
          found = {
            id: cleanId,
            title: String(raw.title || 'Untitled Presentation'),
            templateLevel: String(raw.level || raw.templateLevel || 'Raw'),
            subject: String(raw.subject || ''),
            lessonId,
            lessonTitle: String(raw.lessonTitle || ''),
            linkToLessonDownload: Boolean(raw.linkToLessonDownload && lessonId),
            ownerUid: String(raw.ownerUid || ''),
            ownerName: String(raw.ownerName || ''),
            slideCount: Number(raw.slidesCount ?? raw.slideCount) || 0,
            slidesJson: String(raw.slidesJson || '[]'),
            summaryOnly: false,
            createdAt: firestoreTimestampToIso(raw.createdAt),
            updatedAt: firestoreTimestampToIso(raw.updatedAt) || new Date().toISOString()
          };
        }
      } catch (err) {
        if (isFirestoreOfflineError(err)) {
          void markFirestoreOffline();
        }
        // fall through to local cache
      }
    }
  }

  if (!found) {
    const localHit = readLocalTeacherPresentations().find((p) => p.id === cleanId);
    if (localHit && isHydratedPresentation(localHit)) {
      return { ...localHit, summaryOnly: false };
    }
    return null;
  }

  const mergedLocal = mergeTeacherPresentationLists([readLocalTeacherPresentations(), [found]]);
  writeLocalTeacherPresentations(mergedLocal);
  return found;
}

async function saveTeacherPresentation(
  deck: Partial<TeacherPresentationRecord> & { id: string }
): Promise<{ presentation: TeacherPresentationRecord; syncedToServer: boolean; syncedToFirestore: boolean }> {
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  if (deck.summaryOnly) {
    throw new Error('Cannot save a presentation before its slides are loaded.');
  }
  const cleanId = sanitizeDocId(deck.id);
  if (!cleanId) throw new Error('Invalid presentation ID.');
  const nowIso = new Date().toISOString();
  const normalizedLevel = String(deck.templateLevel || 'Raw').trim() === 'HKS01'
    ? 'HSK01'
    : String(deck.templateLevel || 'Raw').trim();
  const cleanLessonId = String(deck.lessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const cleanLessonTitle = String(deck.lessonTitle || '').trim().slice(0, 160);
  const flaggedForLesson = Boolean(deck.linkToLessonDownload && cleanLessonId);

  const record: TeacherPresentationRecord = {
    id: cleanId,
    title: String(deck.title || 'Untitled Presentation').trim().slice(0, 160) || 'Untitled Presentation',
    templateLevel: normalizedLevel || 'Raw',
    subject: String(deck.subject || '').trim().slice(0, 160),
    lessonId: cleanLessonId,
    lessonTitle: cleanLessonTitle,
    linkToLessonDownload: flaggedForLesson,
    ownerUid: String(deck.ownerUid || state.profile?.uid || state.user.uid),
    ownerName: String(deck.ownerName || state.profile?.username || state.user.displayName || 'Teacher').slice(0, 80),
    slideCount: Math.max(0, Math.min(200, Number(deck.slideCount) || 0)),
    slidesJson: typeof deck.slidesJson === 'string' ? deck.slidesJson : '[]',
    createdAt: String(deck.createdAt || nowIso),
    updatedAt: nowIso
  };

  // 1. Always save locally first so edits never drop
  const mergedLocal = mergeTeacherPresentationLists([readLocalTeacherPresentations(), [record]]);
  writeLocalTeacherPresentations(mergedLocal);

  let syncedToServer = false;
  let syncedToFirestore = false;

  // 2. Persist to server backend
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch(`/api/teacher/presentations/${encodeURIComponent(cleanId)}`, {
        method: 'PUT',
        body: JSON.stringify(record)
      });
      if (res.ok && res.data?.success && res.data.presentation) {
        syncedToServer = true;
      }
    } catch {
      // non-fatal server sync fallback
    }
  }

  // 3. Mirror to Firestore teacherPresentations AND lessonSlideDownloads (strictly when flagged)
  await waitForFirebaseAuthReady(800);
  if (
    firebaseAuth.currentUser &&
    record.slidesJson.length <= 750000 &&
    !firestoreOfflineDetected &&
    (await testFirestoreConnection().catch(() => false))
  ) {
    const docPath = `teacherPresentations/${cleanId}`;
    const validLevel = ['Raw', 'HSK-Basic', 'HSK01', 'HSK02', 'HSK03', 'HSK04', 'HSK05', 'HSK06'].includes(record.templateLevel)
      ? record.templateLevel
      : 'Raw';
    let hitOffline = false;
    try {
      const existingSnap = await getDoc(doc(firestoreDb, 'teacherPresentations', cleanId));
      const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, unknown>) : null;
      await setDoc(doc(firestoreDb, 'teacherPresentations', cleanId), {
        presentationId: cleanId,
        title: record.title,
        level: validLevel,
        templateKey: String(existingData?.templateKey || record.subject || validLevel).slice(0, 64),
        subject: record.subject || '',
        lessonId: cleanLessonId,
        lessonTitle: cleanLessonTitle,
        linkToLessonDownload: flaggedForLesson,
        ownerUid: String(existingData?.ownerUid || firebaseAuth.currentUser.uid),
        ownerName: record.ownerName || 'Teacher',
        slidesCount: record.slideCount,
        slidesJson: record.slidesJson,
        updatedBy: firebaseAuth.currentUser.uid,
        createdAt: existingData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      syncedToFirestore = true;
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        hitOffline = true;
        void markFirestoreOffline();
      } else {
        try {
          handleFirestoreError(err, OperationType.WRITE, docPath);
        } catch {
          // non-fatal Firestore fallback
        }
      }
    }

    // Manage student download projection document
    if (!hitOffline && !firestoreOfflineDetected) {
      const dlDocRef = doc(firestoreDb, 'lessonSlideDownloads', cleanId);
      try {
        if (flaggedForLesson && cleanLessonId) {
          const existingDlSnap = await getDoc(dlDocRef);
          const existingDl = existingDlSnap.exists() ? (existingDlSnap.data() as Record<string, unknown>) : null;
          await setDoc(dlDocRef, {
            presentationId: cleanId,
            title: record.title,
            level: validLevel,
            subject: record.subject || '',
            lessonId: cleanLessonId,
            lessonTitle: cleanLessonTitle,
            linkToLessonDownload: true,
            ownerUid: String(existingDl?.ownerUid || firebaseAuth.currentUser.uid),
            ownerName: record.ownerName || 'Teacher',
            slidesCount: record.slideCount,
            slidesJson: record.slidesJson,
            updatedBy: firebaseAuth.currentUser.uid,
            createdAt: existingDl?.createdAt || serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        } else {
          await deleteDoc(dlDocRef).catch(() => {});
        }
      } catch (err) {
        if (isFirestoreOfflineError(err)) {
          void markFirestoreOffline();
        }
        // non-fatal lesson download projection sync
      }
    }
  }

  return { presentation: record, syncedToServer, syncedToFirestore };
}

async function deleteTeacherPresentation(presentationId: string): Promise<boolean> {
  if (!getComputedTeacher()) {
    throw new Error('Teacher or Administrator access required.');
  }
  const cleanId = sanitizeDocId(presentationId);
  if (!cleanId) return false;

  const remaining = readLocalTeacherPresentations().filter((p) => p.id !== cleanId);
  writeLocalTeacherPresentations(remaining);

  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      await backendApiFetch(`/api/teacher/presentations/${encodeURIComponent(cleanId)}`, {
        method: 'DELETE'
      });
    } catch {
      // ignore offline
    }
  }

  await waitForFirebaseAuthReady(800);
  if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await testFirestoreConnection().catch(() => false))) {
    const docPath = `teacherPresentations/${cleanId}`;
    try {
      await deleteDoc(doc(firestoreDb, 'teacherPresentations', cleanId));
      await deleteDoc(doc(firestoreDb, 'lessonSlideDownloads', cleanId)).catch(() => {});
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        void markFirestoreOffline();
      } else {
        try {
          handleFirestoreError(err, OperationType.DELETE, docPath);
        } catch {
          // non-fatal Firestore fallback
        }
      }
    }
  }
  return true;
}

async function fetchStudentLessonSlideDecks(lessonId?: string): Promise<TeacherPresentationRecord[]> {
  const targetKey = normalizeLessonIdKey(lessonId || '');
  const results = new Map<string, TeacherPresentationRecord>();
  const addIfFlagged = (raw: Partial<TeacherPresentationRecord> & Record<string, unknown>) => {
    if (!raw || raw.linkToLessonDownload !== true) return;
    const rawLId = String(raw.lessonId || '').trim();
    if (!rawLId) return;
    if (targetKey && normalizeLessonIdKey(rawLId) !== targetKey) return;
    const id = String(raw.id || raw.presentationId || '').trim();
    if (!id) return;
    const existing = results.get(id);
    const inTs = parseIsoTimestamp(raw.updatedAt);
    const exTs = parseIsoTimestamp(existing?.updatedAt);
    if (!existing || inTs >= exTs) {
      results.set(id, {
        id,
        title: String(raw.title || 'Lesson Slides'),
        templateLevel: String(raw.templateLevel || raw.level || 'HSK02'),
        subject: String(raw.subject || ''),
        lessonId: rawLId,
        lessonTitle: String(raw.lessonTitle || ''),
        linkToLessonDownload: true,
        ownerUid: String(raw.ownerUid || ''),
        ownerName: String(raw.ownerName || 'Teacher'),
        slideCount: Number(raw.slideCount ?? raw.slidesCount) || 0,
        slidesJson: String(raw.slidesJson || '[]'),
        createdAt: String(raw.createdAt || ''),
        updatedAt: String(raw.updatedAt || '')
      });
    }
  };

  // 1. Local cache fallback (only strictly flagged items)
  readLocalTeacherPresentations().forEach((item) => addIfFlagged(item as unknown as Record<string, unknown>));

  // 2. Backend public endpoint
  const { hasBackend } = getBackendBridge();
  if (hasBackend) {
    try {
      const qs = lessonId ? `?lessonId=${encodeURIComponent(lessonId)}` : '';
      const res = await backendApiFetch(`/api/lessons/slide-downloads${qs}`, { method: 'GET' });
      if (res.ok && res.data?.success && Array.isArray(res.data.decks)) {
        res.data.decks.forEach((d: Record<string, unknown>) => addIfFlagged(d));
      }
    } catch {
      // ignore offline backend
    }
  }

  // 3. Firestore lessonSlideDownloads collection (publicly listable only when linkToLessonDownload == true)
  if (!firestoreOfflineDetected && (await probeFirestoreReachable().catch(() => false))) {
    try {
      const q = query(collection(firestoreDb, 'lessonSlideDownloads'), where('linkToLessonDownload', '==', true));
      let slideTimer: ReturnType<typeof setTimeout> | null = null;
      const snap = await Promise.race([
        getDocs(q),
        new Promise<null>((resolve) => {
          slideTimer = setTimeout(() => resolve(null), 3000);
        })
      ]);
      if (slideTimer) clearTimeout(slideTimer);
      if (snap) {
        snap.forEach((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          addIfFlagged({
            ...d,
            id: String(d.presentationId || docSnap.id),
            createdAt: firestoreTimestampToIso(d.createdAt),
            updatedAt: firestoreTimestampToIso(d.updatedAt)
          });
        });
      }
    } catch {
      // ignore offline or restricted Firestore
    }
  }

  return Array.from(results.values()).sort(
    (a, b) => parseIsoTimestamp(b.updatedAt) - parseIsoTimestamp(a.updatedAt)
  );
}

const TEACHER_CLASSES_STORAGE_KEY = 'linguapath_teacher_classes_cache_v1';
const TEACHER_SUMMARIES_STORAGE_KEY = 'linguapath_teacher_summaries_cache_v1';

function readLocalClassBatches(): ClassBatch[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TEACHER_CLASSES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && x.batchId) : [];
  } catch {
    return [];
  }
}

function writeLocalClassBatches(list: ClassBatch[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    safeLocalStorageSetItem(TEACHER_CLASSES_STORAGE_KEY, JSON.stringify(list.slice(0, 60)));
  } catch {
    // ignore storage quota errors
  }
}

function readLocalStudentSummaries(): StudentProgressSummary[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TEACHER_SUMMARIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && x.uid) : [];
  } catch {
    return [];
  }
}

function writeLocalStudentSummaries(list: StudentProgressSummary[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    safeLocalStorageSetItem(TEACHER_SUMMARIES_STORAGE_KEY, JSON.stringify(list.slice(0, 400)));
  } catch {
    // ignore storage quota errors
  }
}

function readCachedTeacherWorkspace(): {
  batches: ClassBatch[];
  studentSummaries: StudentProgressSummary[];
} {
  const callerUid = String(state.profile?.uid || state.user?.uid || '').trim();
  const isAdm = getComputedAdmin();
  const fbUid = firebaseAuth.currentUser?.uid || '';
  const batches = readLocalClassBatches().filter(
    (b) => isAdm || !callerUid || b.teacherUid === callerUid || (fbUid && b.teacherUid === fbUid)
  );
  const allowedBatchIds = new Set(batches.map((b) => b.batchId));
  const studentSummaries = readLocalStudentSummaries().filter(
    (s) => isAdm || (Array.isArray(s.batchIds) && s.batchIds.some((bid) => allowedBatchIds.has(bid)))
  );
  return { batches, studentSummaries };
}

async function fetchTeacherWorkspaceData(): Promise<{
  batches: ClassBatch[];
  studentSummaries: StudentProgressSummary[];
}> {
  if (!getComputedTeacher()) {
    throw new Error('Teacher or Administrator access required.');
  }
  const callerUid = String(state.profile?.uid || state.user?.uid || '').trim();
  const isAdm = getComputedAdmin();
  const batchMap = new Map<string, ClassBatch>();
  const summaryMap = new Map<string, StudentProgressSummary>();

  const mergeSkillProgressMapsClient = (
    aRaw: Record<string, LessonSkillMap> | undefined,
    bRaw: Record<string, LessonSkillMap> | undefined
  ): Record<string, LessonSkillMap> => {
    const a = sanitizeSkillProgressMap(aRaw);
    const b = sanitizeSkillProgressMap(bRaw);
    const out: Record<string, LessonSkillMap> = {};
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const lid of keys) {
      const ea = a[lid] || {};
      const eb = b[lid] || {};
      const mergedLesson: LessonSkillMap = {};
      for (const sk of ['listening', 'reading', 'writing', 'speaking'] as const) {
        const sa = ea[sk];
        const sb = eb[sk];
        if (!sa && !sb) continue;
        if (!sa) {
          mergedLesson[sk] = sb;
        } else if (!sb) {
          mergedLesson[sk] = sa;
        } else {
          const saMs = parseIsoTimestamp(sa.updatedAt);
          const sbMs = parseIsoTimestamp(sb.updatedAt);
          mergedLesson[sk] = {
            attempts: Math.max(Number(sa.attempts) || 0, Number(sb.attempts) || 0),
            correct: Math.max(Number(sa.correct) || 0, Number(sb.correct) || 0),
            total: Math.max(Number(sa.total) || 0, Number(sb.total) || 0),
            scorePct: Math.max(Number(sa.scorePct) || 0, Number(sb.scorePct) || 0),
            completed: Boolean(sa.completed || sb.completed),
            updatedAt: sbMs >= saMs ? sb.updatedAt || sa.updatedAt : sa.updatedAt || sb.updatedAt
          };
        }
      }
      const mergedTp = mergeLessonProgressEntries(ea.tabProgress, eb.tabProgress);
      if (mergedTp) {
        mergedLesson.tabProgress = mergedTp;
      }
      if (Object.keys(mergedLesson).length > 0) {
        out[lid] = mergedLesson;
      }
    }
    return out;
  };

  const mergeStudentSummaryRecords = (
    base: StudentProgressSummary | undefined,
    incoming: StudentProgressSummary
  ): StudentProgressSummary => {
    if (!base) {
      const lpMap = parseLessonProgressMap(incoming.lessonProgressJson);
      const skills = sanitizeSkillProgressMap(incoming.skillProgress);
      for (const [lid, entry] of Object.entries(lpMap)) {
        const cur = skills[lid] || {};
        const mergedTp = mergeLessonProgressEntries(cur.tabProgress, entry);
        if (mergedTp) skills[lid] = { ...cur, tabProgress: mergedTp };
      }
      return {
        ...incoming,
        lessonProgressJson: serializeLessonProgressMap(lpMap),
        skillProgress: skills
      };
    }
    const baseMs = parseIsoTimestamp(base.updatedAt);
    const incMs = parseIsoTimestamp(incoming.updatedAt);
    const mergedLpMap = mergeLessonProgressMaps(base.lessonProgressJson, incoming.lessonProgressJson);
    const mergedSkills = mergeSkillProgressMapsClient(base.skillProgress, incoming.skillProgress);
    for (const [lid, entry] of Object.entries(mergedLpMap)) {
      const cur = mergedSkills[lid] || {};
      const mergedTp = mergeLessonProgressEntries(cur.tabProgress, entry);
      if (mergedTp) mergedSkills[lid] = { ...cur, tabProgress: mergedTp };
    }
    for (const [lid, lessonObj] of Object.entries(mergedSkills)) {
      if (lessonObj?.tabProgress) {
        const synced = mergeLessonProgressEntries(mergedLpMap[lid], lessonObj.tabProgress);
        if (synced) mergedLpMap[lid] = synced;
      }
    }
    const pickNonGenericName = (aName: string, bName: string): string => {
      const aClean = String(aName || '').trim();
      const bClean = String(bName || '').trim();
      if (aClean && aClean !== 'Student') return aClean;
      if (bClean && bClean !== 'Student') return bClean;
      return aClean || bClean || 'Student';
    };
    const pickAttendance = (aAtt: string, bAtt: string): string => {
      const aClean = String(aAtt || '').trim();
      const bClean = String(bAtt || '').trim();
      if (incMs >= baseMs && bClean && bClean !== 'Unmarked') return bClean;
      if (aClean && aClean !== 'Unmarked') return aClean;
      if (bClean && bClean !== 'Unmarked') return bClean;
      return aClean || bClean || 'Unmarked';
    };
    const lastActiveA = parseIsoTimestamp(base.lastActiveAt);
    const lastActiveB = parseIsoTimestamp(incoming.lastActiveAt);
    const completedUnion = Array.from(
      new Set([...(base.completedLessonIds || []), ...(incoming.completedLessonIds || [])].filter(Boolean))
    ).slice(0, 200);
    const batchUnion = Array.from(new Set([...(base.batchIds || []), ...(incoming.batchIds || [])].filter(Boolean))).slice(
      0,
      30
    );
    const teacherUnion = Array.from(
      new Set([...(base.assignedTeacherUids || []), ...(incoming.assignedTeacherUids || [])].filter(Boolean))
    ).slice(0, 20);
    const unlockedUnion = Array.from(
      new Set([...(base.unlockedLevels || []), ...(incoming.unlockedLevels || [])].filter(Boolean))
    );
    const finalUnlocked =
      unlockedUnion.length > 1 ? unlockedUnion.filter((lv) => lv !== 'Free Preview') : unlockedUnion;
    const missedCombined = sanitizeMissedItemsList([...(base.missedItems || []), ...(incoming.missedItems || [])]);

    return {
      uid: base.uid || incoming.uid,
      displayName: pickNonGenericName(base.displayName, incoming.displayName),
      batchIds: batchUnion,
      assignedTeacherUids: teacherUnion,
      currentStreak: Math.max(Number(base.currentStreak) || 0, Number(incoming.currentStreak) || 0),
      bestStreak: Math.max(Number(base.bestStreak) || 0, Number(incoming.bestStreak) || 0),
      lastCompletedDate:
        String(incoming.lastCompletedDate || '') > String(base.lastCompletedDate || '')
          ? String(incoming.lastCompletedDate || '')
          : String(base.lastCompletedDate || ''),
      completedLessonIds: completedUnion,
      unlockedLevels: finalUnlocked.length > 0 ? finalUnlocked : ['Free Preview'],
      attendanceStatus: pickAttendance(base.attendanceStatus, incoming.attendanceStatus),
      lessonProgressJson: serializeLessonProgressMap(mergedLpMap),
      lastActiveAt: lastActiveB >= lastActiveA ? incoming.lastActiveAt || base.lastActiveAt : base.lastActiveAt || incoming.lastActiveAt,
      skillProgress: mergedSkills,
      missedItems: missedCombined,
      updatedAt: incMs >= baseMs ? incoming.updatedAt || base.updatedAt : base.updatedAt || incoming.updatedAt
    };
  };

  let backendSucceeded = false;
  const backendFetchedUids = new Set<string>();
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch('/api/teacher/classes', { method: 'GET' });
      if (res.ok && res.data?.success) {
        backendSucceeded = true;
        if (Array.isArray(res.data.batches)) {
          res.data.batches.forEach((b: ClassBatch) => {
            if (b && b.batchId) batchMap.set(b.batchId, b);
          });
        }
        if (Array.isArray(res.data.studentSummaries)) {
          res.data.studentSummaries.forEach((s: StudentProgressSummary) => {
            if (s && s.uid) {
              backendFetchedUids.add(s.uid);
              summaryMap.set(s.uid, mergeStudentSummaryRecords(summaryMap.get(s.uid), s));
            }
          });
        }
      }
    } catch {
      // fallback to Firestore below
    }
  }

  // API-first: skip Firestore auth wait, reachability probe, and duplicate collection scans when primary API succeeds
  if (!backendSucceeded) {
    await waitForFirebaseAuthReady(900);
    if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await probeFirestoreReachable().catch(() => false))) {
      const fbUid = firebaseAuth.currentUser.uid;
      try {
        const q = isAdm
          ? collection(firestoreDb, 'classBatches')
          : query(collection(firestoreDb, 'classBatches'), where('teacherUid', '==', fbUid));
      const snap = await getDocs(q);
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const batchId = String(d.batchId || docSnap.id || '').trim();
        if (!batchId) return;
        const fsUpdated = firestoreTimestampToIso(d.updatedAt);
        const existing = batchMap.get(batchId);
        if (!existing || parseIsoTimestamp(fsUpdated) > parseIsoTimestamp(existing.updatedAt)) {
          batchMap.set(batchId, {
            batchId,
            name: String(d.name || 'Class Batch'),
            courseLevel: String(d.courseLevel || 'HSK 2'),
            lessonId: String(d.lessonId || ''),
            lessonTitle: String(d.lessonTitle || ''),
            teacherUid: String(d.teacherUid || ''),
            teacherName: String(d.teacherName || 'Teacher'),
            studentUids: Array.isArray(d.studentUids) ? (d.studentUids as string[]) : [],
            attendanceByStudent: (d.attendanceByStudent && typeof d.attendanceByStudent === 'object'
              ? d.attendanceByStudent
              : {}) as Record<string, ClassAttendanceEntry>,
            scheduleSlots: Array.isArray(d.scheduleSlots) ? (d.scheduleSlots as ClassScheduleSlot[]) : [],
            sessionNotes: String(d.sessionNotes || ''),
            updatedBy: String(d.updatedBy || ''),
            createdAt: firestoreTimestampToIso(d.createdAt),
            updatedAt: fsUpdated
          });
        }
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, 'classBatches');
      } catch {
        // non-fatal
      }
    }

    try {
      const sq = isAdm
        ? collection(firestoreDb, 'studentProgressSummaries')
        : query(collection(firestoreDb, 'studentProgressSummaries'), where('assignedTeacherUids', 'array-contains', fbUid));
      const sSnap = await getDocs(sq);
      sSnap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const uid = String(d.uid || docSnap.id || '').trim();
        if (!uid) return;
        const fsUpdated = firestoreTimestampToIso(d.updatedAt);
        const fsSummary: StudentProgressSummary = {
          uid,
          displayName: String(d.displayName || 'Student'),
          batchIds: Array.isArray(d.batchIds) ? (d.batchIds as string[]) : [],
          assignedTeacherUids: Array.isArray(d.assignedTeacherUids) ? (d.assignedTeacherUids as string[]) : [],
          currentStreak: Number(d.currentStreak) || 0,
          bestStreak: Number(d.bestStreak) || 0,
          lastCompletedDate: String(d.lastCompletedDate || ''),
          completedLessonIds: Array.isArray(d.completedLessonIds) ? (d.completedLessonIds as string[]) : [],
          unlockedLevels: Array.isArray(d.unlockedLevels) ? (d.unlockedLevels as string[]) : ['Free Preview'],
          attendanceStatus: String(d.attendanceStatus || 'Unmarked'),
          lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(d.lessonProgressJson)),
          lastActiveAt: String(d.lastActiveAt || fsUpdated),
          skillProgress: sanitizeSkillProgressMap(d.skillProgress),
          missedItems: sanitizeMissedItemsList(d.missedItems),
          updatedAt: fsUpdated
        };
        // ALWAYS merge Firestore summaries instead of overwriting backend Users table progress
        summaryMap.set(uid, mergeStudentSummaryRecords(summaryMap.get(uid), fsSummary));
      });
    } catch {
      // non-fatal
    }
    }
  }

  if (batchMap.size === 0) {
    readLocalClassBatches()
      .filter((b) => isAdm || b.teacherUid === callerUid || b.teacherUid === firebaseAuth.currentUser?.uid)
      .forEach((b) => batchMap.set(b.batchId, b));
  } else {
    writeLocalClassBatches(Array.from(batchMap.values()));
  }

  // Collect all enrolled student UIDs across merged batches (including Firestore-only batches)
  const allMergedBatches = Array.from(batchMap.values());
  const allEnrolledUids = new Set<string>();
  allMergedBatches.forEach((b) => {
    (Array.isArray(b.studentUids) ? b.studentUids : []).forEach((u) => {
      const clean = String(u || '').trim();
      if (clean) allEnrolledUids.add(clean);
    });
  });

  // Always hydrate live Users table progress from backend for any Firestore-enrolled UIDs not already returned
  const missingBackendUids = Array.from(allEnrolledUids).filter((u) => !backendFetchedUids.has(u));
  if (hasBackend && hasToken && missingBackendUids.length > 0) {
    try {
      const queryStr = encodeURIComponent(missingBackendUids.slice(0, 200).join(','));
      const res = await backendApiFetch(`/api/teacher/classes?studentUids=${queryStr}`, { method: 'GET' });
      if (res.ok && res.data?.success && Array.isArray(res.data.studentSummaries)) {
        res.data.studentSummaries.forEach((s: StudentProgressSummary) => {
          if (s && s.uid) {
            summaryMap.set(s.uid, mergeStudentSummaryRecords(summaryMap.get(s.uid), s));
          }
        });
      }
    } catch {
      // non-fatal fallback to dataset below
    }
  }

  // Merge synced Users dataset (users.json / users.xlsx) & active session for every enrolled student
  const dataset = getMergedDataset();
  const activeSessionUid = String(state.profile?.uid || state.user?.uid || '').trim();
  const activeFbUid = String(firebaseAuth.currentUser?.uid || '').trim();
  allEnrolledUids.forEach((uid) => {
    const stuBatches = allMergedBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(uid));
    const batchIds = stuBatches.map((b) => b.batchId);
    const teacherUids = Array.from(new Set(stuBatches.map((b) => String(b.teacherUid || '').trim()).filter(Boolean)));
    let batchAtt = 'Unmarked';
    for (const b of stuBatches) {
      const att = b.attendanceByStudent?.[uid]?.status;
      if (att && att !== 'Unmarked') {
        batchAtt = String(att);
        break;
      }
    }

    const rawEntry = dataset.users?.[uid];
    const dsProfile = (rawEntry as ExcelUserRecord)?.profile
      ? (rawEntry as ExcelUserRecord).profile
      : (rawEntry as unknown as UserProfile | undefined);
    if (dsProfile) {
      const dsProg = normalizeUserProgress(dataset.progress?.[uid], uid);
      const dsSummary: StudentProgressSummary = {
        uid,
        displayName: String(dsProfile.username || '').trim() || String(dsProfile.email || '').split('@')[0] || 'Student',
        batchIds,
        assignedTeacherUids: teacherUids,
        currentStreak: dsProg.currentStreak,
        bestStreak: dsProg.bestStreak,
        lastCompletedDate: dsProg.lastCompletedDate,
        completedLessonIds: dsProg.completedLessonIds,
        unlockedLevels: buildUnlockedLevelsLabelsForSummary(dsProfile),
        attendanceStatus: batchAtt,
        lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(dsProfile.lessonProgressJson)),
        lastActiveAt: String(dsProfile.lastLessonUpdatedAt || dsProg.updatedAt || dsProfile.updatedAt || ''),
        skillProgress: sanitizeSkillProgressMap(dsProg.skillProgress),
        missedItems: sanitizeMissedItemsList(dsProg.missedItems),
        updatedAt: String(dsProfile.updatedAt || dsProg.updatedAt || '')
      };
      summaryMap.set(uid, mergeStudentSummaryRecords(summaryMap.get(uid), dsSummary));
    }

    // If the currently signed-in user (e.g. Admin or Teacher test student) is enrolled in this batch,
    // also merge their live in-memory session & Firebase UID summary so progress is instantaneously consistent.
    if (uid === activeSessionUid || (activeFbUid && uid === activeFbUid)) {
      const liveProg = getUserProgress();
      const liveLs = getLearningState();
      const liveSummary: StudentProgressSummary = {
        uid,
        displayName: String(state.profile?.username || state.user?.displayName || 'Student').trim() || 'Student',
        batchIds,
        assignedTeacherUids: teacherUids,
        currentStreak: liveProg?.currentStreak || 0,
        bestStreak: liveProg?.bestStreak || 0,
        lastCompletedDate: liveProg?.lastCompletedDate || '',
        completedLessonIds: liveProg?.completedLessonIds || [],
        unlockedLevels: buildUnlockedLevelsLabelsForSummary(state.profile),
        attendanceStatus: batchAtt,
        lessonProgressJson: serializeLessonProgressMap(parseLessonProgressMap(liveLs.lessonProgressJson)),
        lastActiveAt: String(liveLs.lastLessonUpdatedAt || liveProg?.updatedAt || state.profile?.updatedAt || ''),
        skillProgress: sanitizeSkillProgressMap(liveProg?.skillProgress),
        missedItems: sanitizeMissedItemsList(liveProg?.missedItems),
        updatedAt: String(liveProg?.updatedAt || liveLs.lastLessonUpdatedAt || new Date().toISOString())
      };
      summaryMap.set(uid, mergeStudentSummaryRecords(summaryMap.get(uid), liveSummary));
      if (activeFbUid && activeFbUid !== uid && summaryMap.has(activeFbUid)) {
        const fbPeer = summaryMap.get(activeFbUid)!;
        summaryMap.set(uid, mergeStudentSummaryRecords(summaryMap.get(uid), { ...fbPeer, uid, batchIds, assignedTeacherUids: teacherUids }));
        summaryMap.delete(activeFbUid);
      }
    }

    // Ensure batchIds / assignedTeacherUids are attached to existing summary entry
    const cur = summaryMap.get(uid);
    if (cur) {
      cur.batchIds = Array.from(new Set([...(cur.batchIds || []), ...batchIds])).slice(0, 30);
      cur.assignedTeacherUids = Array.from(new Set([...(cur.assignedTeacherUids || []), ...teacherUids])).slice(0, 20);
      if (batchAtt !== 'Unmarked' && (!cur.attendanceStatus || cur.attendanceStatus === 'Unmarked')) {
        cur.attendanceStatus = batchAtt;
      }
    }
  });

  // Remove stray unassigned Firebase-UID duplicate docs that are not enrolled in any visible batch
  if (allEnrolledUids.size > 0) {
    for (const [sumUid, sumVal] of Array.from(summaryMap.entries())) {
      if (!allEnrolledUids.has(sumUid) && (!Array.isArray(sumVal.batchIds) || sumVal.batchIds.length === 0)) {
        summaryMap.delete(sumUid);
      }
    }
  }

  const sortedBatches = allMergedBatches.sort((a, b) => a.name.localeCompare(b.name));
  const sortedSummaries = Array.from(summaryMap.values()).sort((a, b) => a.displayName.localeCompare(b.displayName));
  writeLocalStudentSummaries(sortedSummaries);
  return {
    batches: sortedBatches,
    studentSummaries: sortedSummaries
  };
}

function normalizeAttendanceLabel(rawVal: unknown): AttendanceStatusLabel {
  const key = String(rawVal || '').trim().toLowerCase();
  if (key === 'present' || key === 'active') return 'Present';
  if (key === 'late') return 'Late';
  if (key === 'absent') return 'Absent';
  if (key === 'excused') return 'Excused';
  return 'Unmarked';
}

function isBackendRouteMissing(res: { status?: number; isHtml?: boolean } | null | undefined): boolean {
  if (!res) return true;
  return res.status === 404 || res.status === 405 || Boolean(res.isHtml);
}

function sanitizeClassBatchLocal(
  raw: Partial<ClassBatch>,
  existing: ClassBatch | null,
  callerUid: string
): ClassBatch {
  const cleanId = sanitizeDocId(raw.batchId || existing?.batchId || `batch_${Date.now()}`) || `batch_${Date.now()}`;
  const nowIso = new Date().toISOString();
  const studentUids = Array.isArray(raw.studentUids)
    ? Array.from(new Set(raw.studentUids.map((u) => String(u || '').trim().slice(0, 128)).filter(Boolean))).slice(0, 100)
    : existing?.studentUids || [];
  const allowedSet = new Set(studentUids);
  const rawAtt = raw.attendanceByStudent !== undefined ? raw.attendanceByStudent : existing?.attendanceByStudent || {};
  const attendanceByStudent: Record<string, ClassAttendanceEntry> = {};
  if (rawAtt && typeof rawAtt === 'object') {
    for (const [uid, val] of Object.entries(rawAtt)) {
      const cleanUid = String(uid || '').trim().slice(0, 128);
      if (!cleanUid || (allowedSet.size > 0 && !allowedSet.has(cleanUid))) continue;
      if (val && typeof val === 'object') {
        const entry = val as ClassAttendanceEntry;
        attendanceByStudent[cleanUid] = {
          status: normalizeAttendanceLabel(entry.status),
          attendedCount: Math.max(0, Math.min(500, Math.round(Number(entry.attendedCount) || 0))),
          totalCount: Math.max(0, Math.min(500, Math.round(Number(entry.totalCount) || 0))),
          updatedAt: String(entry.updatedAt || nowIso).slice(0, 40)
        };
      }
    }
  }
  const teacherUid = String(raw.teacherUid ?? existing?.teacherUid ?? '').trim().slice(0, 128);
  let resolvedTeacherName = String(raw.teacherName ?? existing?.teacherName ?? '').trim().slice(0, 80);
  if ((!resolvedTeacherName || resolvedTeacherName === 'Unassigned') && teacherUid) {
    const dataset = getMergedDataset();
    const rawTeacher = dataset.users?.[teacherUid];
    const tProf = (rawTeacher as ExcelUserRecord)?.profile
      ? (rawTeacher as ExcelUserRecord).profile
      : (rawTeacher as unknown as UserProfile | undefined);
    if (tProf) {
      resolvedTeacherName =
        String(tProf.username || '').trim() || String(tProf.email || '').split('@')[0] || 'Teacher';
    }
  }
  const rawLessonId = raw.lessonId !== undefined ? raw.lessonId : existing?.lessonId || '';
  const cleanLessonId = String(rawLessonId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 128);
  const rawLessonTitle = raw.lessonTitle !== undefined ? raw.lessonTitle : existing?.lessonTitle || '';
  const cleanLessonTitle = cleanLessonId ? String(rawLessonTitle || '').trim().slice(0, 160) : '';
  const rawSlots = raw.scheduleSlots !== undefined ? raw.scheduleSlots : existing?.scheduleSlots || [];
  return {
    batchId: cleanId,
    name: String(raw.name || existing?.name || 'HSK 2 Class').trim().slice(0, 120) || 'HSK 2 Class',
    courseLevel: String(raw.courseLevel || existing?.courseLevel || 'HSK 2').trim().slice(0, 80) || 'HSK 2',
    lessonId: cleanLessonId,
    lessonTitle: cleanLessonTitle,
    teacherUid,
    teacherName: resolvedTeacherName || 'Unassigned',
    studentUids,
    attendanceByStudent,
    scheduleSlots: Array.isArray(rawSlots) ? rawSlots.slice(0, 20) : [],
    sessionNotes: String(raw.sessionNotes !== undefined ? raw.sessionNotes : existing?.sessionNotes || '').trim().slice(0, 4000),
    updatedBy: String(callerUid || 'admin').slice(0, 128),
    createdAt: String(existing?.createdAt || raw.createdAt || nowIso),
    updatedAt: nowIso
  };
}

async function saveTeacherOnlineClass(
  batchId: string,
  payload: {
    scheduleSlots: ClassScheduleSlot[];
    sessionNotes: string;
    notifyStudents?: boolean;
    notifySlots?: ClassScheduleSlot[];
  }
): Promise<ClassBatch & { notificationResult?: Record<string, unknown> }> {
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  const cleanId = sanitizeDocId(batchId);
  if (!cleanId) throw new Error('Invalid class batch ID.');

  let updatedBatch: ClassBatch | null = null;
  let notificationResult: Record<string, unknown> | undefined = undefined;
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
    try {
      res = await backendApiFetch(`/api/teacher/classes/${encodeURIComponent(cleanId)}/online-class`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
    } catch {
      res = null;
    }
    if (res && res.ok && res.data?.success && res.data.batch) {
      updatedBatch = res.data.batch as ClassBatch;
      if (res.data.notificationResult && typeof res.data.notificationResult === 'object') {
        notificationResult = res.data.notificationResult as Record<string, unknown>;
      }
    } else if (res && !isBackendRouteMissing(res)) {
      throw new Error(String(res.data?.error || 'Could not save online class settings.'));
    }
  }

  await waitForFirebaseAuthReady(800);
  if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await probeFirestoreReachable().catch(() => false))) {
    try {
      const ref = doc(firestoreDb, 'classBatches', cleanId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const cur = snap.data() as Record<string, unknown>;
        await setDoc(ref, {
          batchId: cleanId,
          name: String(cur.name || updatedBatch?.name || 'Class Batch'),
          courseLevel: String(cur.courseLevel || updatedBatch?.courseLevel || 'HSK 2'),
          lessonId: String(cur.lessonId || updatedBatch?.lessonId || ''),
          lessonTitle: String(cur.lessonTitle || updatedBatch?.lessonTitle || ''),
          teacherUid: String(cur.teacherUid || updatedBatch?.teacherUid || ''),
          teacherName: String(cur.teacherName || updatedBatch?.teacherName || ''),
          studentUids: Array.isArray(cur.studentUids) ? cur.studentUids : [],
          attendanceByStudent: (cur.attendanceByStudent && typeof cur.attendanceByStudent === 'object' ? cur.attendanceByStudent : {}),
          scheduleSlots: Array.isArray(payload.scheduleSlots) ? payload.scheduleSlots.slice(0, 20) : [],
          sessionNotes: String(payload.sessionNotes || '').slice(0, 4000),
          updatedBy: firebaseAuth.currentUser.uid,
          createdAt: cur.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        if (!updatedBatch) {
          updatedBatch = sanitizeClassBatchLocal(
            {
              batchId: cleanId,
              name: String(cur.name || 'Class Batch'),
              courseLevel: String(cur.courseLevel || 'HSK 2'),
              lessonId: String(cur.lessonId || ''),
              lessonTitle: String(cur.lessonTitle || ''),
              teacherUid: String(cur.teacherUid || ''),
              teacherName: String(cur.teacherName || ''),
              studentUids: Array.isArray(cur.studentUids) ? (cur.studentUids as string[]) : [],
              attendanceByStudent: (cur.attendanceByStudent && typeof cur.attendanceByStudent === 'object'
                ? cur.attendanceByStudent
                : {}) as Record<string, ClassAttendanceEntry>,
              scheduleSlots: Array.isArray(payload.scheduleSlots) ? payload.scheduleSlots.slice(0, 20) : [],
              sessionNotes: String(payload.sessionNotes || '').slice(0, 4000),
              createdAt: firestoreTimestampToIso(cur.createdAt)
            },
            null,
            firebaseAuth.currentUser.uid
          );
        }
      }
    } catch {
      // non-fatal Firestore fallback
    }
  }

  if (!updatedBatch) {
    const localList = readLocalClassBatches();
    const idx = localList.findIndex((b) => b.batchId === cleanId);
    if (idx >= 0) {
      updatedBatch = {
        ...localList[idx],
        scheduleSlots: payload.scheduleSlots,
        sessionNotes: payload.sessionNotes,
        updatedAt: new Date().toISOString()
      };
      localList[idx] = updatedBatch;
      writeLocalClassBatches(localList);
    } else {
      throw new Error('Class batch not found.');
    }
  } else {
    const localList = readLocalClassBatches().filter((b) => b.batchId !== cleanId);
    localList.push(updatedBatch);
    writeLocalClassBatches(localList);
  }
  return notificationResult ? { ...updatedBatch, notificationResult } : updatedBatch;
}

async function saveTeacherBatchAttendance(
  batchId: string,
  studentUid: string,
  status: string
): Promise<ClassBatch> {
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  const cleanBatchId = sanitizeDocId(batchId);
  const cleanStudentUid = sanitizeDocId(studentUid);
  if (!cleanBatchId || !cleanStudentUid) {
    throw new Error('Invalid class batch or student ID.');
  }
  const normalizedStatus = normalizeAttendanceLabel(status);
  const nowIso = new Date().toISOString();

  let updatedBatch: ClassBatch | null = null;
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
    try {
      res = await backendApiFetch(`/api/teacher/classes/${encodeURIComponent(cleanBatchId)}/attendance`, {
        method: 'PUT',
        body: JSON.stringify({ studentUid: cleanStudentUid, status: normalizedStatus })
      });
    } catch {
      res = null;
    }
    if (res && res.ok && res.data?.success && res.data.batch) {
      updatedBatch = res.data.batch as ClassBatch;
    } else if (res && !isBackendRouteMissing(res)) {
      throw new Error(String(res.data?.error || 'Could not update student attendance.'));
    }
  }

  await waitForFirebaseAuthReady(800);
  if (firebaseAuth.currentUser && !firestoreOfflineDetected && (await probeFirestoreReachable().catch(() => false))) {
    try {
      const ref = doc(firestoreDb, 'classBatches', cleanBatchId);
      const snap = await getDoc(ref);
      if (snap.exists()) {
        const cur = snap.data() as Record<string, unknown>;
        const nextAttendance = {
          ...((cur.attendanceByStudent && typeof cur.attendanceByStudent === 'object'
            ? cur.attendanceByStudent
            : {}) as Record<string, ClassAttendanceEntry>),
          [cleanStudentUid]: {
            status: normalizedStatus,
            updatedAt: nowIso
          }
        };
        await setDoc(ref, {
          batchId: cleanBatchId,
          name: String(cur.name || updatedBatch?.name || 'Class Batch'),
          courseLevel: String(cur.courseLevel || updatedBatch?.courseLevel || 'HSK 2'),
          lessonId: String(cur.lessonId || updatedBatch?.lessonId || ''),
          lessonTitle: String(cur.lessonTitle || updatedBatch?.lessonTitle || ''),
          teacherUid: String(cur.teacherUid || updatedBatch?.teacherUid || ''),
          teacherName: String(cur.teacherName || updatedBatch?.teacherName || ''),
          studentUids: Array.isArray(cur.studentUids) ? cur.studentUids : [],
          attendanceByStudent: nextAttendance,
          scheduleSlots: Array.isArray(cur.scheduleSlots) ? cur.scheduleSlots : [],
          sessionNotes: String(cur.sessionNotes || ''),
          updatedBy: firebaseAuth.currentUser.uid,
          createdAt: cur.createdAt || serverTimestamp(),
          updatedAt: serverTimestamp()
        });
        if (!updatedBatch) {
          updatedBatch = sanitizeClassBatchLocal(
            {
              batchId: cleanBatchId,
              name: String(cur.name || 'Class Batch'),
              courseLevel: String(cur.courseLevel || 'HSK 2'),
              lessonId: String(cur.lessonId || ''),
              lessonTitle: String(cur.lessonTitle || ''),
              teacherUid: String(cur.teacherUid || ''),
              teacherName: String(cur.teacherName || ''),
              studentUids: Array.isArray(cur.studentUids) ? (cur.studentUids as string[]) : [],
              attendanceByStudent: nextAttendance,
              scheduleSlots: Array.isArray(cur.scheduleSlots) ? (cur.scheduleSlots as ClassScheduleSlot[]) : [],
              sessionNotes: String(cur.sessionNotes || ''),
              createdAt: firestoreTimestampToIso(cur.createdAt)
            },
            null,
            firebaseAuth.currentUser.uid
          );
        }
      }
      await updateDoc(doc(firestoreDb, 'studentProgressSummaries', cleanStudentUid), {
        attendanceStatus: normalizedStatus,
        updatedAt: serverTimestamp()
      }).catch(() => {});
    } catch {
      // non-fatal Firestore fallback
    }
  }

  if (!updatedBatch) {
    const localList = readLocalClassBatches();
    const idx = localList.findIndex((b) => b.batchId === cleanBatchId);
    if (idx < 0) {
      throw new Error('Class batch not found.');
    }
    const curBatch = localList[idx];
    updatedBatch = {
      ...curBatch,
      attendanceByStudent: {
        ...(curBatch.attendanceByStudent || {}),
        [cleanStudentUid]: {
          ...(curBatch.attendanceByStudent?.[cleanStudentUid] || {}),
          status: normalizedStatus,
          updatedAt: nowIso
        }
      },
      updatedAt: nowIso
    };
    localList[idx] = updatedBatch;
    writeLocalClassBatches(localList);
  } else {
    const localList = readLocalClassBatches().filter((b) => b.batchId !== cleanBatchId);
    localList.push(updatedBatch);
    writeLocalClassBatches(localList);
  }

  return updatedBatch;
}

async function adminFetchClassBatches(): Promise<{
  batches: ClassBatch[];
  teachers: Array<{ uid: string; displayName: string; role: string; email?: string }>;
  students: Array<{ uid: string; displayName: string; email?: string; accountStatus?: string; unlockedLevels?: string[] }>;
}> {
  if (!getComputedAdmin()) {
    throw new Error('Administrator access required.');
  }
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      const res = await backendApiFetch('/api/admin/classes', { method: 'GET' });
      if (res.ok && res.data?.success) {
        const batches = Array.isArray(res.data.batches) ? (res.data.batches as ClassBatch[]) : [];
        writeLocalClassBatches(batches);
        return {
          batches,
          teachers: Array.isArray(res.data.teachers) ? res.data.teachers : [],
          students: Array.isArray(res.data.students) ? res.data.students : []
        };
      }
    } catch {
      // fall through cleanly to Firestore & local cache
    }
  }

  const batchMap = new Map<string, ClassBatch>();
  readLocalClassBatches().forEach((b) => {
    if (b && b.batchId) batchMap.set(b.batchId, b);
  });

  await waitForFirebaseAuthReady(800);
  if (
    firebaseAuth.currentUser &&
    (await canWriteFirestoreAsAdmin()) &&
    !firestoreOfflineDetected &&
    (await probeFirestoreReachable().catch(() => false))
  ) {
    try {
      const snap = await getDocs(collection(firestoreDb, 'classBatches'));
      snap.forEach((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        const batchId = String(d.batchId || docSnap.id || '').trim();
        if (!batchId) return;
        const fsUpdated = firestoreTimestampToIso(d.updatedAt);
        const existing = batchMap.get(batchId);
        if (!existing || parseIsoTimestamp(fsUpdated) >= parseIsoTimestamp(existing.updatedAt)) {
          batchMap.set(batchId, {
            batchId,
            name: String(d.name || 'Class Batch'),
            courseLevel: String(d.courseLevel || 'HSK 2'),
            lessonId: String(d.lessonId || ''),
            lessonTitle: String(d.lessonTitle || ''),
            teacherUid: String(d.teacherUid || ''),
            teacherName: String(d.teacherName || 'Teacher'),
            studentUids: Array.isArray(d.studentUids) ? (d.studentUids as string[]) : [],
            attendanceByStudent: (d.attendanceByStudent && typeof d.attendanceByStudent === 'object'
              ? d.attendanceByStudent
              : {}) as Record<string, ClassAttendanceEntry>,
            scheduleSlots: Array.isArray(d.scheduleSlots) ? (d.scheduleSlots as ClassScheduleSlot[]) : [],
            sessionNotes: String(d.sessionNotes || ''),
            updatedBy: String(d.updatedBy || ''),
            createdAt: firestoreTimestampToIso(d.createdAt),
            updatedAt: fsUpdated
          });
        }
      });
    } catch {
      // non-fatal Firestore list fallback
    }
  }

  const mergedBatches = Array.from(batchMap.values()).sort((a, b) => a.name.localeCompare(b.name));
  if (mergedBatches.length > 0) {
    writeLocalClassBatches(mergedBatches);
  }

  const dataset = getMergedDataset();
  const profiles = Object.values(dataset.users || {})
    .map((entry) => ((entry as ExcelUserRecord)?.profile ? (entry as ExcelUserRecord).profile : (entry as unknown as UserProfile)))
    .filter((p): p is UserProfile => Boolean(p && p.uid));
  return {
    batches: mergedBatches,
    teachers: profiles
      .filter((u) => {
        const r = normalizeUserRole(u.role, u.email);
        return (r === 'teacher' || r === 'admin') && normalizeAccountStatus(u.accountStatus, u.email) !== 'inactive';
      })
      .map((u) => {
        const cleanEmail = String(u.email || '').trim();
        const cleanName = String(u.username || '').trim() || cleanEmail.split('@')[0] || 'Teacher';
        return { uid: u.uid, displayName: cleanName, role: normalizeUserRole(u.role, u.email), email: cleanEmail };
      }),
    students: profiles
      .filter((u) => normalizeUserRole(u.role, u.email) === 'student' && normalizeAccountStatus(u.accountStatus, u.email) !== 'inactive')
      .map((u) => {
        const cleanEmail = String(u.email || '').trim();
        const cleanName = String(u.username || '').trim() || cleanEmail.split('@')[0] || 'Student';
        return {
          uid: u.uid,
          displayName: cleanName,
          email: cleanEmail,
          accountStatus: normalizeAccountStatus(u.accountStatus, u.email),
          unlockedLevels: buildUnlockedLevelsLabelsForSummary(u)
        };
      })
  };
}

async function adminSaveClassBatch(batch: Partial<ClassBatch>): Promise<ClassBatch> {
  if (!getComputedAdmin()) {
    throw new Error('Administrator access required.');
  }
  const cleanId = sanitizeDocId(batch.batchId || `batch_${Date.now()}`);
  if (!cleanId) throw new Error('Invalid batch ID.');

  const existingLocal = readLocalClassBatches().find((b) => b.batchId === cleanId) || null;
  let saved: ClassBatch | null = null;
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean } | null = null;
    try {
      res = await backendApiFetch(`/api/admin/classes/${encodeURIComponent(cleanId)}`, {
        method: 'PUT',
        body: JSON.stringify({ ...batch, batchId: cleanId })
      });
    } catch {
      res = null;
    }
    if (res && res.ok && res.data?.success && res.data.batch) {
      saved = res.data.batch as ClassBatch;
    } else if (res && !isBackendRouteMissing(res)) {
      throw new Error(String(res.data?.error || 'Could not save class batch.'));
    }
  }

  if (!saved) {
    saved = sanitizeClassBatchLocal(
      { ...batch, batchId: cleanId },
      existingLocal,
      String(state.profile?.uid || state.user?.uid || 'admin')
    );
  }

  if (saved) {
    const localList = readLocalClassBatches().filter((b) => b.batchId !== cleanId);
    localList.push(saved);
    writeLocalClassBatches(localList);
  }

  // Mirror to Firestore when Admin Google session is active
  await waitForFirebaseAuthReady(800);
  if (
    saved &&
    firebaseAuth.currentUser &&
    (await canWriteFirestoreAsAdmin()) &&
    !firestoreOfflineDetected &&
    (await probeFirestoreReachable().catch(() => false))
  ) {
    try {
      const batchRef = doc(firestoreDb, 'classBatches', cleanId);
      const ex = await getDoc(batchRef);
      const exData = ex.exists() ? (ex.data() as Record<string, unknown>) : null;
      await setDoc(batchRef, {
        batchId: saved.batchId,
        name: saved.name,
        courseLevel: saved.courseLevel,
        lessonId: saved.lessonId || '',
        lessonTitle: saved.lessonTitle || '',
        teacherUid: saved.teacherUid,
        teacherName: saved.teacherName,
        studentUids: saved.studentUids.slice(0, 100),
        attendanceByStudent: saved.attendanceByStudent || {},
        scheduleSlots: saved.scheduleSlots.slice(0, 20),
        sessionNotes: saved.sessionNotes || '',
        updatedBy: firebaseAuth.currentUser.uid,
        createdAt: exData?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp()
      });

      // Refresh PII-free summaries for enrolled students preserving existing progress & lessonProgressJson
      const allBatches = readLocalClassBatches();
      const dataset = getMergedDataset();
      for (const sUid of saved.studentUids) {
        const rawEntry = dataset.users?.[sUid];
        const stuProfile = (rawEntry as ExcelUserRecord)?.profile
          ? (rawEntry as ExcelUserRecord).profile
          : (rawEntry as unknown as UserProfile | undefined);
        if (!stuProfile) continue;
        const stuBatches = allBatches.filter((b) => Array.isArray(b.studentUids) && b.studentUids.includes(sUid));
        const stuProg = normalizeUserProgress(dataset.progress?.[sUid], sUid);
        const teacherUids = Array.from(new Set(stuBatches.map((b) => b.teacherUid).filter(Boolean))).slice(0, 20);
        const att = normalizeAttendanceLabel(saved.attendanceByStudent?.[sUid]?.status || 'Unmarked');
        const sumRef = doc(firestoreDb, 'studentProgressSummaries', sUid);
        const existingSumSnap = await getDoc(sumRef).catch(() => null);
        const existingSum =
          existingSumSnap && existingSumSnap.exists() ? (existingSumSnap.data() as Record<string, unknown>) : null;
        const mergedLpMap = mergeLessonProgressMaps(existingSum?.lessonProgressJson, stuProfile.lessonProgressJson);
        const existingSkills = sanitizeSkillProgressMap(existingSum?.skillProgress);
        const dsSkills = sanitizeSkillProgressMap(stuProg.skillProgress);
        const mergedSkills: Record<string, LessonSkillMap> = { ...existingSkills, ...dsSkills };
        for (const [lid, entry] of Object.entries(mergedLpMap)) {
          const cur = mergedSkills[lid] || {};
          const mergedTp = mergeLessonProgressEntries(cur.tabProgress, entry);
          if (mergedTp) mergedSkills[lid] = { ...cur, tabProgress: mergedTp };
        }
        const mergedCompleted = Array.from(
          new Set([
            ...(Array.isArray(existingSum?.completedLessonIds) ? (existingSum.completedLessonIds as string[]) : []),
            ...(stuProg.completedLessonIds || [])
          ].filter(Boolean))
        ).slice(0, 200);
        await setDoc(sumRef, {
          uid: sUid,
          displayName: String(stuProfile.username || '').trim() || String(stuProfile.email || '').split('@')[0] || 'Student',
          batchIds: stuBatches.map((b) => b.batchId).slice(0, 30),
          assignedTeacherUids: teacherUids,
          currentStreak: Math.max(Number(existingSum?.currentStreak) || 0, stuProg.currentStreak),
          bestStreak: Math.max(Number(existingSum?.bestStreak) || 0, stuProg.bestStreak),
          lastCompletedDate:
            String(stuProg.lastCompletedDate || '') > String(existingSum?.lastCompletedDate || '')
              ? stuProg.lastCompletedDate
              : String(existingSum?.lastCompletedDate || ''),
          completedLessonIds: mergedCompleted,
          unlockedLevels: buildUnlockedLevelsLabelsForSummary(stuProfile),
          attendanceStatus: String(att).slice(0, 40),
          lessonProgressJson: serializeLessonProgressMap(mergedLpMap),
          lastActiveAt: String(
            stuProfile.lastLessonUpdatedAt ||
              stuProg.updatedAt ||
              existingSum?.lastActiveAt ||
              stuProfile.updatedAt ||
              ''
          ).slice(0, 40),
          skillProgress: mergedSkills,
          missedItems: sanitizeMissedItemsList([
            ...(Array.isArray(existingSum?.missedItems) ? existingSum.missedItems : []),
            ...(stuProg.missedItems || [])
          ]),
          updatedAt: serverTimestamp()
        }).catch(() => {});
      }
    } catch {
      // non-fatal Firestore batch mirror
    }
  }

  return saved;
}

async function adminDeleteClassBatch(batchId: string): Promise<boolean> {
  if (!getComputedAdmin()) {
    throw new Error('Administrator access required.');
  }
  const cleanId = sanitizeDocId(batchId);
  if (!cleanId) return false;
  const { hasBackend } = getBackendBridge();
  const hasToken = Boolean(getApiToken()) || (hasBackend ? await ensureServerToken().catch(() => false) : false);
  if (hasBackend && hasToken) {
    try {
      await backendApiFetch(`/api/admin/classes/${encodeURIComponent(cleanId)}`, { method: 'DELETE' });
    } catch {
      // non-fatal backend fallback
    }
  }
  writeLocalClassBatches(readLocalClassBatches().filter((b) => b.batchId !== cleanId));
  await waitForFirebaseAuthReady(800);
  if (
    firebaseAuth.currentUser &&
    (await canWriteFirestoreAsAdmin()) &&
    !firestoreOfflineDetected &&
    (await probeFirestoreReachable().catch(() => false))
  ) {
    await deleteDoc(doc(firestoreDb, 'classBatches', cleanId)).catch(() => {});
  }
  return true;
}

async function generateTeacherAiSlides(input: {
  course: string;
  lessonTitle: string;
  focusNotes?: string;
  accentTheme?: string;
  provider?: 'cloudflare' | 'gemini';
}): Promise<{
  title: string;
  templateLevel: string;
  subject: string;
  course: string;
  lessonTitle: string;
  providerUsed?: 'cloudflare' | 'gemini';
  fallbackUsed?: boolean;
  fallbackReason?: string;
  sources?: Array<{ url: string; title?: string; domain?: string }>;
  slides: any[];
}> {
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  const course = String(input?.course || '').trim();
  const lessonTitle = String(input?.lessonTitle || '').trim();
  const focusNotes = String(input?.focusNotes || '').trim();
  const accentTheme = String(input?.accentTheme || 'jade-studio').trim();
  const provider: 'cloudflare' | 'gemini' = input?.provider === 'gemini' ? 'gemini' : 'cloudflare';
  if (!course || !lessonTitle) {
    throw new Error('Please enter both Course and Lesson Title.');
  }
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Backend API server is required for AI slide generation.');
  }
  const hasToken = Boolean(getApiToken()) || (await ensureServerToken().catch(() => false));
  if (!hasToken) {
    throw new Error('Please sign in again with your Teacher or Administrator account to verify your session.');
  }
  const res = await backendApiFetch(
    '/api/teacher/ai-generate-slides',
    {
      method: 'POST',
      body: JSON.stringify({ course, lessonTitle, focusNotes, accentTheme, provider })
    },
    { retries: 0, timeoutMs: 150000 }
  );
  if (!res.ok || !res.data?.success || !res.data.deck) {
    throw new Error(String(res.data?.error || 'AI slide generation failed. Please try again.'));
  }
  const deck = res.data.deck;
  return {
    ...deck,
    providerUsed: deck.providerUsed || res.data.providerUsed || provider,
    fallbackUsed: Boolean(deck.fallbackUsed ?? res.data.fallbackUsed),
    fallbackReason: String(deck.fallbackReason ?? res.data.fallbackReason ?? '')
  };
}

const TEACHER_SINGLE_SHOT_UPLOAD_LIMIT = Math.floor(3.5 * 1024 * 1024);

async function uploadTeacherMediaChunked(
  fileOrBlob: File | Blob,
  fname: string,
  opts?: { signal?: AbortSignal }
): Promise<{ url: string; mediaType: 'images' | 'audio'; filename: string; size: number }> {
  const signal = opts?.signal;
  const mimeType =
    String(fileOrBlob.type || '').trim() ||
    (/\.mp3$/i.test(fname)
      ? 'audio/mpeg'
      : /\.wav$/i.test(fname)
      ? 'audio/wav'
      : /\.ogg$/i.test(fname)
      ? 'audio/ogg'
      : /\.m4a$/i.test(fname)
      ? 'audio/mp4'
      : /\.aac$/i.test(fname)
      ? 'audio/aac'
      : /\.webp$/i.test(fname)
      ? 'image/webp'
      : /\.jpe?g$/i.test(fname)
      ? 'image/jpeg'
      : 'image/png');

  const initRes = await backendApiFetch(
    '/api/teacher/upload-media/init',
    {
      method: 'POST',
      signal,
      body: JSON.stringify({
        filename: fname,
        size: fileOrBlob.size,
        mimeType
      })
    },
    { retries: 0, timeoutMs: 25000 }
  );
  if (!initRes.ok || !initRes.data?.success || !initRes.data.mediaId) {
    throw new Error(String(initRes.data?.error || 'Could not initialize large media upload.'));
  }

  const mediaId = String(initRes.data.mediaId);
  const chunkSize = Math.max(256 * 1024, Number(initRes.data.chunkSize) || 512 * 1024);
  const chunkCount = Math.max(1, Number(initRes.data.chunkCount) || Math.ceil(fileOrBlob.size / chunkSize));

  try {
    for (let idx = 0; idx < chunkCount; idx++) {
      if (signal?.aborted) {
        const abortErr = new Error('Upload cancelled.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      const start = idx * chunkSize;
      const end = Math.min(fileOrBlob.size, start + chunkSize);
      const chunkSlice = fileOrBlob.slice(start, end);
      const chunkBuf = await chunkSlice.arrayBuffer();
      const partRes = await backendApiFetch(
        `/api/teacher/upload-media/chunk?mediaId=${encodeURIComponent(mediaId)}&index=${idx}`,
        {
          method: 'POST',
          signal,
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunkBuf
        },
        { retries: 1, timeoutMs: 45000 }
      );
      if (!partRes.ok || !partRes.data?.success) {
        throw new Error(String(partRes.data?.error || `Failed uploading chunk ${idx + 1} of ${chunkCount}.`));
      }
    }

    const doneRes = await backendApiFetch(
      '/api/teacher/upload-media/complete',
      {
        method: 'POST',
        signal,
        body: JSON.stringify({ mediaId })
      },
      { retries: 0, timeoutMs: 60000 }
    );
    if (!doneRes.ok || !doneRes.data?.success || !doneRes.data.url) {
      throw new Error(String(doneRes.data?.error || 'Could not finalize uploaded media file.'));
    }

    if (doneRes.data.githubPath && doneRes.data.cloudflareUrl) {
      try {
        const { lb } = getBackendBridge();
        if (lb && typeof lb.registerMediaMapping === 'function') {
          lb.registerMediaMapping(String(doneRes.data.githubPath), String(doneRes.data.cloudflareUrl));
        }
      } catch {}
    }

    return {
      url: String(doneRes.data.url),
      mediaType: doneRes.data.mediaType === 'audio' ? 'audio' : 'images',
      filename: String(doneRes.data.filename || fname),
      size: Number(doneRes.data.size || fileOrBlob.size || 0)
    };
  } catch (err) {
    await backendApiFetch(
      `/api/teacher/upload-media/abort?mediaId=${encodeURIComponent(mediaId)}`,
      { method: 'DELETE' },
      { retries: 0, timeoutMs: 8000 }
    ).catch(() => {});
    throw err;
  }
}

async function uploadTeacherMedia(
  fileOrBlob: File | Blob,
  filenameHint?: string,
  opts?: { signal?: AbortSignal }
): Promise<{ url: string; mediaType: 'images' | 'audio'; filename: string; size: number }> {
  const signal = opts?.signal;
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  const { hasBackend } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Backend API server is required to upload slide media.');
  }
  const hasToken = Boolean(getApiToken()) || (await ensureServerToken().catch(() => false));
  if (!hasToken) {
    throw new Error('Please sign in again with your Teacher or Administrator account to verify your session.');
  }
  if (signal?.aborted) {
    const abortErr = new Error('Upload cancelled.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }
  const fname =
    filenameHint ||
    (fileOrBlob && 'name' in fileOrBlob && (fileOrBlob as File).name) ||
    (fileOrBlob.type && fileOrBlob.type.startsWith('audio/') ? 'audio-clip.mp3' : 'pasted-image.png');

  if (fileOrBlob.size > TEACHER_SINGLE_SHOT_UPLOAD_LIMIT) {
    return uploadTeacherMediaChunked(fileOrBlob, fname, { signal });
  }

  const form = new FormData();
  form.append('file', fileOrBlob, fname);

  let res: { ok: boolean; status: number; data: any; rawText: string; isHtml: boolean };
  try {
    res = await backendApiFetch(
      '/api/teacher/upload-media',
      {
        method: 'POST',
        signal,
        body: form
      },
      { retries: 0, timeoutMs: 60000 }
    );
  } catch (err: any) {
    if (signal?.aborted || err?.name === 'AbortError') {
      const abortErr = new Error('Upload cancelled.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    const rawMsg = String(err?.message || '').toLowerCase();
    if (rawMsg.includes('failed to fetch') || rawMsg.includes('networkerror')) {
      throw new Error('Network error while uploading slide media. Please check your connection and try again.');
    }
    throw err;
  }
  if (res.status === 413) {
    return uploadTeacherMediaChunked(fileOrBlob, fname, { signal });
  }
  if (!res.ok || !res.data?.success || !res.data.url) {
    const uploadErr: any = new Error(String(res.data?.error || 'Media upload failed. Please try again.'));
    uploadErr.status = res.status;
    throw uploadErr;
  }
  if (res.data.githubPath && res.data.cloudflareUrl) {
    try {
      const { lb } = getBackendBridge();
      if (lb && typeof lb.registerMediaMapping === 'function') {
        lb.registerMediaMapping(String(res.data.githubPath), String(res.data.cloudflareUrl));
      }
    } catch {}
  }
  return {
    url: String(res.data.url),
    mediaType: res.data.mediaType === 'audio' ? 'audio' : 'images',
    filename: String(res.data.filename || fname),
    size: Number(res.data.size || fileOrBlob.size || 0)
  };
}

async function importTeacherPptx(
  file: File,
  onProgress?: (progress: {
    stage: string;
    current: number;
    total: number;
    percent?: number;
    bytesOriginal?: number;
    bytesOptimized?: number;
    dedupedCount?: number;
    retrying?: number;
    detail?: string;
  }) => void,
  importOpts?: { quality?: 'fast' | 'balanced' | 'high'; signal?: AbortSignal; concurrency?: number }
): Promise<{
  title: string;
  templateLevel: string;
  subject: string;
  slides: any[];
  mediaUploaded?: number;
  mediaSkipped?: number;
  bytesOriginal?: number;
  bytesOptimized?: number;
  dedupedCount?: number;
}> {
  if (!getComputedTeacher() || !state.user) {
    throw new Error('Teacher or Administrator access required.');
  }
  const { hasBackend, isStaticHost } = getBackendBridge();
  if (!hasBackend) {
    throw new Error('Backend API server is required to import PowerPoint files.');
  }
  const hasToken = Boolean(getApiToken()) || (await ensureServerToken().catch(() => false));
  if (!hasToken) {
    throw new Error('Please sign in again with your Teacher or Administrator account to verify your session.');
  }

  // Primary path: parse .pptx directly in the browser, compress & deduplicate media, and upload concurrently.
  // Works reliably on Cloudflare Workers / jiede-edu.com and slower connections without request size or timeout errors.
  const browserImporter = (window as any).LinguaPptxImporter;
  if (browserImporter && typeof browserImporter.importPptxInBrowser === 'function') {
    return browserImporter.importPptxInBrowser(file, {
      uploadMedia: (blob: Blob, filenameHint?: string, uploadOpts?: { signal?: AbortSignal }) =>
        uploadTeacherMedia(blob, filenameHint, uploadOpts),
      onProgress,
      quality: importOpts?.quality,
      signal: importOpts?.signal,
      concurrency: importOpts?.concurrency || 3
    });
  }

  // Fallback only for self-hosted local Express server when the browser bundle hasn't loaded yet.
  if (isStaticHost) {
    throw new Error('PowerPoint importer module is still loading. Please refresh the page and try again.');
  }

  const form = new FormData();
  form.append('file', file, file.name || 'presentation.pptx');
  try {
    const res = await backendApiFetch(
      '/api/teacher/import-ppt',
      {
        method: 'POST',
        body: form
      },
      { retries: 0, timeoutMs: 65000 }
    );
    if (!res.ok || !res.data?.success || !res.data.deck) {
      throw new Error(String(res.data?.error || 'Could not import .pptx presentation.'));
    }
    return res.data.deck;
  } catch (err: any) {
    const rawMsg = String(err?.message || '').toLowerCase();
    if (rawMsg.includes('failed to fetch') || rawMsg.includes('networkerror')) {
      throw new Error('Unable to reach the slide import service. Please refresh the page and try again.');
    }
    throw err;
  }
}

function getRbac(): any {
  return state.rbac || null;
}

function hasPermission(moduleKey: string, actionKey: string): boolean {
  const email = String(state.user?.email || state.profile?.email || '').trim().toLowerCase();
  if (email === ADMIN_EMAIL || email === 'syndkyaw@gmail.com') return true;
  if (!getComputedAdmin()) return false;
  const rbac = state.rbac;
  if (!rbac || typeof rbac !== 'object') return false;
  if (rbac.isSuperAdmin === true) return true;
  const modPerms = rbac.permissions && typeof rbac.permissions === 'object' ? rbac.permissions[moduleKey] : null;
  if (Array.isArray(modPerms)) return modPerms.includes(actionKey);
  return Boolean(modPerms && modPerms[actionKey] === true);
}

async function ensureAdminRbacHeaders(): Promise<Record<string, string>> {
  if (!getApiToken()) {
    await ensureServerToken().catch(() => false);
  }
  return buildAdminAuthHeadersForMutation();
}

async function fetchAdminRbac(): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const res = await backendApiFetch('/api/admin/rbac', { method: 'GET', headers, cache: 'no-store' }, { retries: 1, timeoutMs: 15000 });
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not load roles and permissions.'));
  }
  if (res.data.currentRbac && typeof res.data.currentRbac === 'object') {
    state.rbac = res.data.currentRbac;
    saveSessionCache();
    emitState();
  }
  return res.data;
}

async function saveAdminDepartment(dept: { id?: string; name: string; description?: string }): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const isEdit = Boolean(dept?.id);
  const path = isEdit
    ? `/api/admin/rbac/departments/${encodeURIComponent(String(dept.id))}`
    : '/api/admin/rbac/departments';
  const res = await backendApiFetch(
    path,
    { method: isEdit ? 'PUT' : 'POST', headers, body: JSON.stringify(dept) },
    { retries: 0, timeoutMs: 15000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not save department.'));
  }
  if (res.data.currentRbac && typeof res.data.currentRbac === 'object') {
    state.rbac = res.data.currentRbac;
    saveSessionCache();
    emitState();
  }
  return res.data;
}

async function deleteAdminDepartment(id: string, reassignToDepartmentId?: string): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const res = await backendApiFetch(
    `/api/admin/rbac/departments/${encodeURIComponent(String(id))}`,
    {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ reassignToDepartmentId: reassignToDepartmentId || '' })
    },
    { retries: 0, timeoutMs: 15000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not delete department.'));
  }
  return res.data;
}

async function saveAdminRole(role: {
  id?: string;
  name: string;
  departmentId: string;
  description?: string;
  permissions: Record<string, string[] | Record<string, boolean>>;
}): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const isEdit = Boolean(role?.id);
  const path = isEdit
    ? `/api/admin/rbac/roles/${encodeURIComponent(String(role.id))}`
    : '/api/admin/rbac/roles';
  const res = await backendApiFetch(
    path,
    { method: isEdit ? 'PUT' : 'POST', headers, body: JSON.stringify(role) },
    { retries: 0, timeoutMs: 15000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not save role.'));
  }
  if (res.data.currentRbac && typeof res.data.currentRbac === 'object') {
    state.rbac = res.data.currentRbac;
    saveSessionCache();
    emitState();
  }
  return res.data;
}

async function deleteAdminRole(id: string): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const res = await backendApiFetch(
    `/api/admin/rbac/roles/${encodeURIComponent(String(id))}`,
    { method: 'DELETE', headers },
    { retries: 0, timeoutMs: 15000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not delete role.'));
  }
  return res.data;
}

async function assignAdminRole(uid: string, roleId: string): Promise<any> {
  const headers = await ensureAdminRbacHeaders();
  const res = await backendApiFetch(
    '/api/admin/rbac/assignments',
    { method: 'PUT', headers, body: JSON.stringify({ uid, roleId }) },
    { retries: 0, timeoutMs: 15000 }
  );
  if (!res.ok || !res.data?.success) {
    throw new Error(String(res.data?.error || 'Could not assign role.'));
  }
  if (res.data.currentRbac && typeof res.data.currentRbac === 'object') {
    state.rbac = res.data.currentRbac;
    saveSessionCache();
    emitState();
  }
  return res.data;
}

function getState(): AuthState {
  return {
    ...state,
    excelSummary: getExcelSyncSummary(),
    isAdmin: getComputedAdmin(),
    isTeacher: getComputedTeacher(),
    rbac: state.rbac || null
  };
}

const LinguaAuth = {
  CONTACT_INFO,
  MEMBERSHIP_PLANS,
  DEFAULT_SITE_CONFIG,
  ACCOUNT_DISABLED_MESSAGE,
  normalizeAccountStatus,
  normalizeMembershipStatus,
  getDaysUntilExpiry,
  evaluateMembershipLifecycle,
  forceSignOutDisabledAccount,
  calculateAge,
  normalizeCourseName,
  getLessonCourseName,
  getState,
  subscribe,
  waitUntilReady,
  syncSessionFromExternal,
  syncPendingLocalActions: syncPendingLocalActionsToBackend,
  retryPendingLocalSync,
  getIdToken,
  getSiteConfig,
  reloadSiteConfig,
  saveSiteConfig,
  getPendingSiteConfigDraft,
  syncSiteConfigAllPlatforms,
  syncSiteConfigToFirestoreDetailed,
  exportSiteConfigJson,
  registerWithEmail,
  verifyEmailRegistration,
  resendVerificationEmail,
  loginWithEmail,
  reauthenticateWithPassword,
  resetPasswordWithVerification,
  sendPasswordReset,
  changePassword,
  reloadAuthSession,
  logout,
  updateProfileDetails,
  submitSubscriptionRequest,
  cancelPendingRequest,
  encodeSubscriptionRequestCode,
  decodeSubscriptionRequestCode,
  importSubscriptionRequestFromCode,
  pullFirestoreRequestsAndUsersForAdmin,
  mirrorAdminRequestsToFirestore,
  subscribeAdminLiveRequests,
  isFirestoreAdminReady,
  checkFirestoreRelayAvailable,
  fetchContentWorkbookFromFirestore,
  saveContentWorkbookToFirestore,
  fetchSiteConfigFromFirestore,
  mirrorSiteConfigToFirestore,
  saveMediaAssetToFirestore,
  fetchMediaAssetFromFirestore,
  getCachedMediaAssetFromMemory,
  savePdfAssetToFirestore,
  fetchPdfAssetFromFirestore,
  markPdfAssetMirroredInFirestore,
  subscribeContentWorkbookFromFirestore,
  subscribeSiteConfigFromFirestore,
  getFirebaseDomainDiagnostics,
  refreshStudentAccessAndRequests,
  approveSubscriptionRequest,
  rejectSubscriptionRequest,
  updateUserMembershipAdmin,
  adminUpdateUserDetails,
  markUserReviewedAdmin,
  adminResetUserPassword,
  adminDeleteUser,
  adminPurgeEmail,
  adminCreateUserAccount,
  fetchTeacherPresentations,
  fetchTeacherPresentationById,
  readCachedTeacherPresentations,
  saveTeacherPresentation,
  deleteTeacherPresentation,
  fetchStudentLessonSlideDecks,
  fetchTeacherWorkspaceData,
  readCachedTeacherWorkspace,
  saveTeacherOnlineClass,
  saveTeacherBatchAttendance,
  adminFetchClassBatches,
  adminSaveClassBatch,
  adminDeleteClassBatch,
  generateTeacherAiSlides,
  uploadTeacherMedia,
  importTeacherPptx,
  verifyAdminWithGoogle,
  getRbac,
  hasPermission,
  fetchAdminRbac,
  saveAdminDepartment,
  deleteAdminDepartment,
  saveAdminRole,
  deleteAdminRole,
  assignAdminRole,
  saveLessonCatalogItems,
  removeLessonCatalogItems,
  syncValidLessonIds: updateActiveLessonsRegistry,
  getValidLessonIds,
  getLessonTitle,
  isLessonIdActive,
  exportUsersWorkbook,
  importUsersWorkbook,
  reloadUsersWorkbookFromRepo,
  syncLocalDataToDatabase,
  refreshUsersFromBackend,
  getExcelSyncSummary,
  getLessonPricing,
  getCoursePrice,
  getCoursePracticePrice,
  getCourseIntroVideo,
  getPracticePrice,
  getDefaultLessonPrice,
  getDefaultPracticePrice,
  lessonHasExercises,
  courseHasExercises,
  getLessonExerciseCount,
  createCourseAdmin,
  renameCourseAdmin,
  deleteCourseAdmin,
  hasActiveMembership,
  hasCourseAccess,
  getCourseAccessMode,
  getLessonAccessMode,
  hasPendingRequest,
  canAccessLesson,
  RANK_DEFINITIONS,
  getRankInfo,
  getUserProgress,
  getProgressSummary,
  isLessonCompleted,
  recordLessonCompletedProgress,
  recordLessonSkillProgress,
  recordLessonTabProgress,
  resetLessonProgress,
  getAdminAllUserProgress,
  saveReminderPreferences,
  getLearningState,
  saveLearningState,
  getLessonProgressMap,
  parseLessonProgressMap,
  getGmailSenderStatus,
  connectGmailSender,
  disconnectGmailSender,
  fetchWelcomeEmailState,
  saveWelcomeEmailConfig,
  sendWelcomeEmailViaGmail,
  dismissWelcomeEmailQueueItems
};

declare global {
  interface Window {
    LinguaAuth?: typeof LinguaAuth;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('linguapath-catalog-synced', (e: Event) => {
    const detail = (e as CustomEvent)?.detail;
    if (detail && detail.lessonCatalog && typeof detail.lessonCatalog === 'object') {
      const incoming = detail.lessonCatalog as Record<string, LessonCatalogItem>;
      baseWorkbookStore.lessonCatalog = { ...incoming };
      state.lessonCatalog = { ...incoming };
      emitState();
    }
  });
  let lastClientResumeAt = 0;
  const handleWebKitResume = () => {
    const now = Date.now();
    if (now - lastClientResumeAt < 1500) return;
    lastClientResumeAt = now;
    void (async () => {
      const recovered = await recoverAuthFromMirrorsIfNeeded().catch(() => false);
      if (state.user && state.profile) {
        // Re-ensure local/session/IndexedDB mirrors stay warm if WebKit trimmed one layer
        if (!getSessionUid()) setSessionUid(state.profile.uid);
        saveSessionCache();
        if (!recovered) emitState();
        if (getBackendBridge().hasBackend && getApiToken()) {
          void syncPendingLocalActionsToBackend().catch(() => {});
        }
        void refreshStudentAccessAndRequests({ force: false }).catch(() => {});
        if (getComputedAdmin()) {
          void pullFirestoreRequestsAndUsersForAdmin({ force: false }).catch(() => {});
        } else {
          startActiveSessionWatcher();
          void checkServerActiveSessionStatus();
        }
      }
    })();
  };

  // Start watcher automatically whenever an existing non-admin session hydrates on page load
  subscribe((nextState) => {
    if (nextState.user && !nextState.isAdmin) {
      startActiveSessionWatcher();
    } else if (!nextState.user || nextState.isAdmin) {
      stopActiveSessionWatcher();
    }
  });

  window.addEventListener('pageshow', (e) => {
    if ((e as PageTransitionEvent)?.persisted || !state.user) {
      handleWebKitResume();
    }
  });
  window.addEventListener('focus', handleWebKitResume);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        handleWebKitResume();
      }
    });
  }

  window.addEventListener('online', () => {
    if (ensureActiveSessionFromBridge() || state.user) {
      void (async () => {
        const hasToken = await ensureServerToken().catch(() => false);
        if (hasToken) {
          await syncPendingLocalActionsToBackend().catch(() => {});
        }
        await refreshStudentAccessAndRequests({ force: true }).catch(() => {});
      })();
    }
  });
}

window.LinguaAuth = LinguaAuth;

if (typeof window !== 'undefined') {
  void handleAdminGoogleRedirectResult();
  // Subscribe to live SiteConfig updates from Firebase Cloud Primary so all pages stay in sync
  try {
    subscribeSiteConfigFromFirestore();
  } catch {}
  try {
    if (typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('linguapath-firebase-ready', { detail: { ready: true } }));
    }
  } catch {}
}

export default LinguaAuth;
