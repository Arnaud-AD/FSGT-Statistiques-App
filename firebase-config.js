/**
 * Firebase Configuration — FSGT Statistiques App
 *
 * Les clés ci-dessous sont PUBLIQUES par design (identifient le projet, pas l'accès).
 * La sécurité repose sur les Firestore Security Rules côté serveur.
 */

const firebaseConfig = {
    apiKey: "AIzaSyAwO1RtalQXt1M9b7kAkiwZF5nU69T7EJI",
    authDomain: "fsgt-stats.firebaseapp.com",
    projectId: "fsgt-stats",
    storageBucket: "fsgt-stats.firebasestorage.app",
    messagingSenderId: "359241380045",
    appId: "1:359241380045:web:d3d40b30796a096f2cf984"
};

// SDK compat chargé via CDN dans les HTML. S'il manque (réseau filtré, hors connexion), db et auth
// restent undefined : chaque page le teste et continue sans Firebase, au lieu d'erreurs en chaîne.
const firebaseSdkLoaded = typeof firebase !== 'undefined' && !!firebase.firestore && !!firebase.auth;

// App Check (reCAPTCHA Enterprise) : prouve à Firebase que les requêtes viennent du vrai site.
// Clé du site PUBLIQUE par design (Enterprise : pas de clé secrète, liée au projet Google Cloud).
// En local : jeton de debug affiché dans la console, à enregistrer dans
// Firebase → App Check → Apps → ⋮ → Gérer les jetons de débogage.
const RECAPTCHA_SITE_KEY = '6LfCj-0tAAAAAJuRSg5hP7XViiPt3hHS6xjvkIj9';

if (firebaseSdkLoaded) {
    firebase.initializeApp(firebaseConfig);
    if (typeof firebase.appCheck === 'function') {
        if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
            self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
        }
        firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(RECAPTCHA_SITE_KEY), true);
    }
}

// Services Firebase exposés globalement
const db = firebaseSdkLoaded ? firebase.firestore() : undefined;
const auth = firebaseSdkLoaded ? firebase.auth() : undefined;
