import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD05LRLDK3x4EohzvGFNTCwP0eaF50HoaE",
  authDomain: "exam-pilot-51fbe.firebaseapp.com",
  projectId: "exam-pilot-51fbe",
  storageBucket: "exam-pilot-51fbe.firebasestorage.app",
  messagingSenderId: "861356898551",
  appId: "1:861356898551:web:002760b4e0838fb39b7bf2"
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

let authInitialized = false;

export function requireAuth(callback) {
  if (authInitialized) return;
  authInitialized = true;

  setPersistence(auth, browserLocalPersistence)
    .catch(error => {
      console.warn("Persistence fallback:", error);
    })
    .finally(() => {
      onAuthStateChanged(auth, user => {
        if (!user) {
          if (!window.location.pathname.endsWith("/auth.html") && !window.location.pathname.endsWith("auth.html")) {
            window.location.replace("auth.html");
          }
          return;
        }
        if (callback) callback(user);
      });
    });
}
