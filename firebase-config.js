// Firebase web app config for Bahikhaata. Replace every REPLACE_WITH_... value with the
// config from your Firebase project (see README.md, "2. Create the Firebase project"):
// Firebase console -> Project settings -> General -> Your apps -> Web app -> Config.
//
// This config is not a secret: it only names your project. The Firestore security rules
// (firestore.rules) are what keep household data private.
//
// While the placeholders are here the app shows the sign-in screen with a setup notice
// and makes no network calls.
export const firebaseConfig = {
  apiKey: 'REPLACE_WITH_API_KEY',
  authDomain: 'REPLACE_WITH_PROJECT_ID.firebaseapp.com',
  projectId: 'REPLACE_WITH_PROJECT_ID',
  storageBucket: 'REPLACE_WITH_PROJECT_ID.firebasestorage.app',
  messagingSenderId: 'REPLACE_WITH_SENDER_ID',
  appId: 'REPLACE_WITH_APP_ID',
};
