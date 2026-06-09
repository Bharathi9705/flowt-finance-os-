// ═══════════════════════════════════════════════
//  FLOWT — Firebase Configuration
//  firebase-config.js
// ═══════════════════════════════════════════════

import { initializeApp }        from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth,
         createUserWithEmailAndPassword,
         signInWithEmailAndPassword,
         signInWithPopup,
         GoogleAuthProvider,
         sendPasswordResetEmail,
         signOut,
         onAuthStateChanged,
         updateProfile }        from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore,
         doc, collection,
         setDoc, getDoc, addDoc,
         updateDoc, deleteDoc,
         getDocs, query, orderBy,
         serverTimestamp }      from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey:            "AIzaSyCTDgSjeBztNIRs1n1OTROkR78hVWGqCvw",
  authDomain:        "flowt-app-63a55.firebaseapp.com",
  projectId:         "flowt-app-63a55",
  storageBucket:     "flowt-app-63a55.firebasestorage.app",
  messagingSenderId: "810525580782",
  appId:             "1:810525580782:web:c084e4c085a7b6b45b02ff"
};

const app      = initializeApp(firebaseConfig);
const auth     = getAuth(app);
const db       = getFirestore(app);
const provider = new GoogleAuthProvider();

export {
  auth, db, provider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  updateProfile,
  doc, collection,
  setDoc, getDoc, addDoc,
  updateDoc, deleteDoc,
  getDocs, query, orderBy,
  serverTimestamp
};
