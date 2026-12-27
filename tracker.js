
/* =========================================================
   EXAM PILOT — SHARED STUDENT PROGRESS TRACKER
   Version: 3.0 FIRESTORE CLOUD EDITION

   FEATURES:
   - Firebase Authentication
   - Cloud Firestore synchronization
   - JAMB, WAEC and NECO CBT results
   - Study session tracking
   - Cross-device student progress
   - Multiple browser tabs
   - Local progress cache
   - Automatic cloud synchronization
   - Student-specific data security
   - Practice and study history
   ========================================================= */

import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";

import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";


/* =========================================================
   1. FIREBASE CONFIGURATION
   ========================================================= */

export const firebaseConfig = {
  apiKey: "AIzaSyD05LRLDK3x4EohzvGFNTCwP0eaF50HoaE",
  authDomain: "exam-pilot-51fbe.firebaseapp.com",
  projectId: "exam-pilot-51fbe",
  storageBucket: "exam-pilot-51fbe.firebasestorage.app",
  messagingSenderId: "861356898551",
  appId: "1:861356898551:web:002760b4e0838fb39b7bf2"
};

const app = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

export const auth = getAuth(app);

export const db = getFirestore(app);


/* =========================================================
   2. CONFIGURATION
   ========================================================= */

const PRACTICE_PREFIX = "ep_practice_";
const STUDY_PREFIX = "ep_study_";

const MAX_RECORDS = 1000;

let currentUser = null;
let authReady = false;
let authPromise = null;
let persistencePromise = null;

const isBrowser = typeof window !== "undefined";

const syncPromises = new Map();


/* =========================================================
   3. GENERAL UTILITIES
   ========================================================= */

function makeId(prefix) {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return prefix + "_" + crypto.randomUUID();
  }

  return prefix + "_" +
    Date.now() + "_" +
    Math.random().toString(36).slice(2, 12);
}


function cleanText(value, fallback, maxLength = 150) {
  const result = String(value ?? fallback)
    .trim()
    .slice(0, maxLength);

  return result || fallback;
}


function cleanNumber(value, fallback = 0) {
  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : fallback;
}


function normalizeExam(exam, fallback = "JAMB") {
  const value = cleanText(
    exam,
    fallback,
    30
  ).toUpperCase();

  return ["JAMB", "WAEC", "NECO", "ALL"].includes(value)
    ? value
    : fallback;
}


function storageKey(type, uid) {
  return (
    type === "practice"
      ? PRACTICE_PREFIX
      : STUDY_PREFIX
  ) + uid;
}


function cloudCollection(uid, type) {
  return collection(
    db,
    "users",
    uid,
    type
  );
}


function notifyProgress(detail = {}) {
  if (!isBrowser) return;

  window.dispatchEvent(
    new CustomEvent("ep:progress-updated", {
      detail: {
        ...detail,
        updatedAt: new Date().toISOString()
      }
    })
  );
}


/* =========================================================
   4. FIREBASE AUTHENTICATION
   ========================================================= */

function initializePersistence() {
  if (!persistencePromise) {
    persistencePromise = setPersistence(
      auth,
      browserLocalPersistence
    ).catch(error => {
      console.warn(
        "Exam Pilot: Persistence warning:",
        error
      );

      return false;
    });
  }

  return persistencePromise;
}


export function getActiveUid() {
  return auth.currentUser?.uid || null;
}


export function getCurrentUser() {
  return auth.currentUser || currentUser || null;
}


export async function waitForUser() {
  if (authReady) {
    return auth.currentUser || null;
  }

  if (!authPromise) {
    authPromise = (async () => {
      await initializePersistence();

      if (
        typeof auth.authStateReady === "function"
      ) {
        await auth.authStateReady();

        currentUser = auth.currentUser || null;
        authReady = true;

        return currentUser;
      }

      return new Promise(resolve => {
        const unsubscribe = onAuthStateChanged(
          auth,
          user => {
            currentUser = user || null;
            authReady = true;

            unsubscribe();
            resolve(currentUser);
          },
          error => {
            console.error(
              "Exam Pilot: Authentication error:",
              error
            );

            currentUser = null;
            authReady = true;

            unsubscribe();
            resolve(null);
          }
        );
      });
    })();
  }

  return authPromise;
}


/* =========================================================
   5. LOCAL STORAGE
   ========================================================= */

function readList(key) {
  try {
    const raw = localStorage.getItem(key);

    if (!raw) return [];

    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed)) return [];

    return parsed.filter(item =>
      item &&
      typeof item === "object" &&
      typeof item.id === "string"
    );

  } catch (error) {
    console.error(
      "Exam Pilot: Local read error:",
      error
    );

    return [];
  }
}


function writeList(key, records) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify(records.slice(-MAX_RECORDS))
    );

    return true;

  } catch (error) {
    console.error(
      "Exam Pilot: Local save error:",
      error
    );

    return false;
  }
}


/* =========================================================
   6. CLOUD RECORD HELPERS
   ========================================================= */

async function uploadRecords(uid, type, records) {
  if (!uid || !Array.isArray(records)) {
    return false;
  }

  // Firebase batch limit is 500 writes.
  // Use smaller batches for safety.

  for (
    let i = 0;
    i < records.length;
    i += 400
  ) {
    const batch = writeBatch(db);

    const group = records.slice(i, i + 400);

    group.forEach(record => {
      if (!record.id) return;

      const reference = doc(
        db,
        "users",
        uid,
        type,
        record.id
      );

      batch.set(reference, record);
    });

    await batch.commit();
  }

  return true;
}


async function downloadRecords(uid, type) {
  const snapshot = await getDocs(
    cloudCollection(uid, type)
  );

  return snapshot.docs.map(item => ({
    ...item.data(),
    id: item.id
  }));
}


function mergeRecords(localRecords, cloudRecords) {
  const records = new Map();

  // Cloud records first.
  cloudRecords.forEach(record => {
    records.set(record.id, record);
  });

  // Preserve local records that are not in cloud.
  localRecords.forEach(record => {
    if (!records.has(record.id)) {
      records.set(record.id, record);
    }
  });

  return Array.from(records.values())
    .sort(
      (a, b) =>
        (Number(a.timestamp) || 0) -
        (Number(b.timestamp) || 0)
    )
    .slice(-MAX_RECORDS);
}


/* =========================================================
   7. SYNCHRONIZE STUDENT DATA
   ========================================================= */

export async function syncUserProgress(uid = getActiveUid()) {
  if (!uid) return false;

  if (syncPromises.has(uid)) {
    return syncPromises.get(uid);
  }

  const operation = (async () => {
    try {
      // Never synchronize a different logged-in user.
      if (getActiveUid() !== uid) {
        return false;
      }

      const localPractice = readList(
        storageKey("practice", uid)
      );

      const localStudy = readList(
        storageKey("study", uid)
      );

      // Download cloud records.
      const [
        cloudPractice,
        cloudStudy
      ] = await Promise.all([
        downloadRecords(uid, "practice"),
        downloadRecords(uid, "study")
      ]);

      if (getActiveUid() !== uid) {
        return false;
      }

      // Merge local and cloud records.
      const practice = mergeRecords(
        localPractice,
        cloudPractice
      );

      const study = mergeRecords(
        localStudy,
        cloudStudy
      );

      // Update local cache.
      writeList(
        storageKey("practice", uid),
        practice
      );

      writeList(
        storageKey("study", uid),
        study
      );

      // Upload records missing from the cloud.
      await Promise.all([
        uploadRecords(uid, "practice", practice),
        uploadRecords(uid, "study", study)
      ]);

      notifyProgress({
        uid,
        synchronized: true
      });

      console.info(
        "Exam Pilot: Cloud synchronization successful."
      );

      return true;

    } catch (error) {
      console.error(
        "Exam Pilot: Cloud synchronization failed:",
        error
      );

      notifyProgress({
        uid,
        synchronized: false,
        error: error.code || error.message
      });

      return false;
    }
  })();

  syncPromises.set(uid, operation);

  try {
    return await operation;
  } finally {
    if (syncPromises.get(uid) === operation) {
      syncPromises.delete(uid);
    }
  }
}


/* =========================================================
   8. AUTOMATIC AUTHENTICATION LISTENER
   ========================================================= */

onAuthStateChanged(auth, async user => {
  currentUser = user || null;
  authReady = true;

  notifyProgress({
    uid: user?.uid || null,
    authenticationChanged: true
  });

  if (user) {
    await syncUserProgress(user.uid);
  }
});


/* =========================================================
   9. RECORD CBT / PRACTICE PROGRESS
   ========================================================= */

export async function recordPracticeSession({
  exam = "JAMB",
  subject = "General",
  score = 0,
  total = 0,
  durationSec = 0,
  mode = "Practice",
  year = null,
  difficulty = "All",
  completed = true
} = {}) {

  await waitForUser();

  const uid = getActiveUid();

  if (!uid) {
    console.warn(
      "Exam Pilot: Practice not saved. Student is not authenticated."
    );

    return null;
  }

  const cleanTotal = Math.max(
    0,
    Math.floor(cleanNumber(total))
  );

  const cleanScore = Math.max(
    0,
    Math.min(
      cleanTotal,
      Math.floor(cleanNumber(score))
    )
  );

  const percentage = cleanTotal > 0
    ? Math.round(
        (cleanScore / cleanTotal) * 100
      )
    : 0;

  const record = {
    id: makeId("prac"),

    type: "practice",

    exam: normalizeExam(exam),

    subject: cleanText(subject, "General"),

    score: cleanScore,
    total: cleanTotal,
    percentage,

    durationSec: Math.max(
      0,
      Math.round(cleanNumber(durationSec))
    ),

    mode: cleanText(mode, "Practice"),

    year: year === null
      ? null
      : cleanText(year, "", 20),

    difficulty: cleanText(
      difficulty,
      "All"
    ),

    completed: Boolean(completed),

    completedAt: new Date().toISOString(),

    timestamp: Date.now()
  };

  // Save locally first.
  const key = storageKey("practice", uid);

  const records = readList(key);

  records.push(record);

  if (!writeList(key, records)) {
    return null;
  }

  notifyProgress({
    uid,
    type: "practice",
    record,
    localSaved: true
  });

  // Save to Firestore.
  try {
    await setDoc(
      doc(
        db,
        "users",
        uid,
        "practice",
        record.id
      ),
      record
    );

    notifyProgress({
      uid,
      type: "practice",
      record,
      cloudSaved: true
    });

  } catch (error) {
    console.error(
      "Exam Pilot: Cloud practice save failed:",
      error
    );

    notifyProgress({
      uid,
      type: "practice",
      record,
      cloudSaved: false
    });
  }

  return record;
}


/* =========================================================
   10. RECORD STUDY PROGRESS
   ========================================================= */

export async function recordStudySession({
  portal = "Study Portal",
  exam = "ALL",
  subject = "General",
  topic = "Study Topic",
  minutes = 5,
  completed = true
} = {}) {

  await waitForUser();

  const uid = getActiveUid();

  if (!uid) {
    console.warn(
      "Exam Pilot: Study not saved. Student is not authenticated."
    );

    return null;
  }

  const cleanMinutes = Math.max(
    1,
    Math.round(cleanNumber(minutes, 1))
  );

  const record = {
    id: makeId("study"),

    type: "study",

    portal: cleanText(
      portal,
      "Study Portal"
    ),

    exam: normalizeExam(exam, "ALL"),

    subject: cleanText(subject, "General"),

    topic: cleanText(topic, "Study Topic"),

    minutes: cleanMinutes,

    completed: Boolean(completed),

    completedAt: new Date().toISOString(),

    timestamp: Date.now()
  };

  // Save locally first.
  const key = storageKey("study", uid);

  const records = readList(key);

  records.push(record);

  if (!writeList(key, records)) {
    return null;
  }

  notifyProgress({
    uid,
    type: "study",
    record,
    localSaved: true
  });

  // Save to Firestore.
  try {
    await setDoc(
      doc(
        db,
        "users",
        uid,
        "study",
        record.id
      ),
      record
    );

    notifyProgress({
      uid,
      type: "study",
      record,
      cloudSaved: true
    });

  } catch (error) {
    console.error(
      "Exam Pilot: Cloud study save failed:",
      error
    );

    notifyProgress({
      uid,
      type: "study",
      record,
      cloudSaved: false
    });
  }

  return record;
}


/* =========================================================
   11. GET STUDENT PROGRESS
   ========================================================= */

// Synchronous local-cache version.
// Use refreshUserProgress() when fresh cloud
// information is required.

export function getUserProgress(uid = getActiveUid()) {
  if (!uid) {
    return {
      practice: [],
      study: []
    };
  }

  return {
    practice: readList(
      storageKey("practice", uid)
    ),

    study: readList(
      storageKey("study", uid)
    )
  };
}


// Retrieve the latest records from Firestore.

export async function refreshUserProgress(
  uid = getActiveUid()
) {
  if (!uid) {
    return {
      practice: [],
      study: []
    };
  }

  await syncUserProgress(uid);

  return getUserProgress(uid);
}


/* =========================================================
   12. CALCULATE STUDENT STATISTICS
   ========================================================= */

export function getProgressStats(uid = getActiveUid()) {
  const data = getUserProgress(uid);

  const practice = data.practice;
  const study = data.study;

  const totalQuestions = practice.reduce(
    (sum, item) =>
      sum + (Number(item.total) || 0),
    0
  );

  const correctAnswers = practice.reduce(
    (sum, item) =>
      sum + (Number(item.score) || 0),
    0
  );

  const incorrectAnswers = Math.max(
    0,
    totalQuestions - correctAnswers
  );

  const totalPracticeSessions = practice.length;

  const totalStudySessions = study.length;

  const totalStudyMinutes = study.reduce(
    (sum, item) =>
      sum + (
        item.completed
          ? Number(item.minutes) || 0
          : 0
      ),
    0
  );

  const averageScore = totalQuestions > 0
    ? Math.round(
        (correctAnswers / totalQuestions) * 100
      )
    : 0;

  return {
    totalQuestions,
    correctAnswers,
    incorrectAnswers,

    totalPracticeSessions,
    totalStudySessions,

    totalStudyMinutes,

    averageScore,

    totalSessions:
      totalPracticeSessions + totalStudySessions,

    practice,
    study
  };
}


/* =========================================================
   13. FILTER PRACTICE HISTORY
   ========================================================= */

export function getPracticeHistory({
  uid = getActiveUid(),
  exam = "ALL",
  subject = "ALL"
} = {}) {

  const records = getUserProgress(uid).practice;

  return records.filter(record => {
    const examMatches =
      exam === "ALL" ||
      record.exam === normalizeExam(exam);

    const subjectMatches =
      subject === "ALL" ||
      String(record.subject).toLowerCase() ===
        String(subject).toLowerCase();

    return examMatches && subjectMatches;

  }).sort(
    (a, b) =>
      (Number(b.timestamp) || 0) -
      (Number(a.timestamp) || 0)
  );
}


/* =========================================================
   14. CLEAR STUDENT PROGRESS
   ========================================================= */

export async function clearUserProgress(
  uid = getActiveUid()
) {
  if (!uid) return false;

  // Prevent clearing another student's records.
  if (getActiveUid() !== uid) {
    console.warn(
      "Exam Pilot: Cannot clear another student's progress."
    );

    return false;
  }

  try {
    // Clear local records.
    localStorage.removeItem(
      storageKey("practice", uid)
    );

    localStorage.removeItem(
      storageKey("study", uid)
    );

    // Delete cloud records.
    const [
      practiceSnapshot,
      studySnapshot
    ] = await Promise.all([
      getDocs(cloudCollection(uid, "practice")),
      getDocs(cloudCollection(uid, "study"))
    ]);

    const batch = writeBatch(db);

    [
      ...practiceSnapshot.docs,
      ...studySnapshot.docs
    ].forEach(item => {
      batch.delete(item.ref);
    });

    await batch.commit();

    notifyProgress({
      uid,
      cleared: true
    });

    return true;

  } catch (error) {
    console.error(
      "Exam Pilot: Could not clear cloud progress:",
      error
    );

    notifyProgress({
      uid,
      cleared: false,
      error: error.message
    });

    return false;
  }
}


/* =========================================================
   15. CROSS-TAB PROGRESS NOTIFICATIONS
   ========================================================= */

if (isBrowser) {

  window.addEventListener("storage", event => {
    if (
      event.key &&
      (
        event.key.startsWith(PRACTICE_PREFIX) ||
        event.key.startsWith(STUDY_PREFIX)
      )
    ) {
      notifyProgress({
        crossTab: true,
        key: event.key
      });
    }
  });


  // Retry cloud synchronization when internet returns.

  window.addEventListener("online", () => {
    const uid = getActiveUid();

    if (uid) {
      syncUserProgress(uid);
    }
  });


  /* =======================================================
     16. PUBLIC EXAM PILOT TRACKER API
     ======================================================= */

  window.ExamPilotTracker = {

    auth,
    db,

    waitForUser,

    getActiveUid,
    getCurrentUser,

    recordPracticeSession,
    recordStudySession,

    syncUserProgress,
    refreshUserProgress,

    getUserProgress,
    getProgressStats,
    getPracticeHistory,

    clearUserProgress

  };

}


/* =========================================================
   17. INITIALISE TRACKER
   ========================================================= */

initializePersistence();

console.info(
  "Exam Pilot Progress Tracker v3.0 loaded successfully."
);
