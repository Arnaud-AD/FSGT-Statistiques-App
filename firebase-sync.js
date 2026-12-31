/**
 * Firebase Sync — FSGT Statistiques App
 *
 * Gère la synchronisation des matchs entre localStorage et Firestore,
 * l'authentification Google, et l'UI auth (bouton connexion).
 *
 * Dépendances : firebase-config.js (doit être chargé avant)
 */

// ============================================================
// FirebaseSync — Synchronisation Firestore
// ============================================================

const FirebaseSync = {

    /** Collection Firestore pour les matchs */
    COLLECTION: 'matches',

    /**
     * Firebase est-il disponible ? (SDK chargé et firebase-config.js exécuté)
     */
    isConfigured() {
        return typeof db !== 'undefined';
    },

    /**
     * Vérifie si l'utilisateur courant est l'admin (propriétaire).
     * Nécessite admin-config.js (ADMIN_UID) chargé avant.
     * @returns {boolean}
     */
    isAdmin() {
        if (typeof ADMIN_UID === 'undefined') return false;
        if (typeof auth === 'undefined' || !auth.currentUser) return false;
        return auth.currentUser.uid === ADMIN_UID;
    },

    /**
     * Charger tous les matchs completed depuis Firestore.
     * source 'server' : sans réseau, erreur au lieu d'une liste vide prise pour « aucun match ».
     * @returns {Promise<Array>} Liste des matchs
     */
    async getCompletedMatches() {
        if (!this.isConfigured()) return [];

        const snapshot = await db.collection(this.COLLECTION)
            .where('status', '==', 'completed')
            .get({ source: 'server' });

        return snapshot.docs.map(doc => this._plain(doc));
    },

    /** Données d'un document, date de synchro convertie en nombre */
    _plain(doc) {
        const data = doc.data();
        if (data.syncedAt && data.syncedAt.toMillis) data.syncedAt = data.syncedAt.toMillis();
        return data;
    },

    /**
     * Supprimer un match de Firestore
     * @param {string} matchId
     * @returns {Promise<void>}
     */
    async deleteMatch(matchId) {
        if (!this.isConfigured()) return;

        if (!this.isAdmin()) {
            console.warn('[FirebaseSync] Non admin — suppression Firestore ignorée');
            return;
        }

        await db.collection(this.COLLECTION).doc(matchId).delete();
        console.log('[FirebaseSync] Match supprimé de Firestore :', matchId);

        // Nettoyer le tombstone local si présent (suppression Firebase réussie)
        var tombstones;
        try { tombstones = JSON.parse(localStorage.getItem('volleyball_deleted_matches') || '[]'); }
        catch(e) { tombstones = []; }
        var idx = tombstones.indexOf(matchId);
        if (idx !== -1) {
            tombstones.splice(idx, 1);
            localStorage.setItem('volleyball_deleted_matches', JSON.stringify(tombstones));
        }
    },

    /**
     * Réunit les matchs de cet appareil et ceux de Firestore (même match : voir _remoteWins)
     * @param {Array} localMatches
     * @param {Array} firebaseMatches
     * @returns {Array} Matchs fusionnés
     */
    mergeMatches(localMatches, firebaseMatches) {
        const merged = new Map();

        // Exclure les matchs supprimés localement (tombstones)
        let tombstones;
        try { tombstones = JSON.parse(localStorage.getItem('volleyball_deleted_matches') || '[]'); }
        catch(e) { tombstones = []; }

        // Ajouter les matchs locaux
        localMatches.forEach(m => merged.set(m.id, m));

        firebaseMatches.forEach(fbMatch => {
            if (tombstones.indexOf(fbMatch.id) !== -1) return;

            const localMatch = merged.get(fbMatch.id);
            if (!localMatch || this._remoteWins(localMatch, fbMatch)) merged.set(fbMatch.id, fbMatch);
        });

        // Trier par date décroissante
        return Array.from(merged.values())
            .sort((a, b) => (b.matchDate || b.timestamp || 0) - (a.matchDate || a.timestamp || 0));
    },

    /**
     * Même match sur cet appareil et dans Firestore : la version de Firestore gagne-t-elle ?
     * La plus récemment enregistrée gagne (un point annulé hors connexion ne revient donc pas).
     */
    _remoteWins(local, remote) {
        const localDate = local.updatedAt || 0, remoteDate = remote.updatedAt || 0;
        if (localDate !== remoteDate) return remoteDate > localDate;
        // Même enregistrement : Firestore peut avoir été corrigé depuis (console admin)
        if (localDate) return true;

        // Matchs enregistrés avant la v30.06, sans date : le plus avancé gagne
        if (remote.status === 'completed' && local.status === 'completed') return true;
        const sets = m => (m.sets || []).length;
        const points = m => (m.sets || []).reduce((sum, s) => sum + (s.points?.length || 0), 0);
        if (sets(remote) !== sets(local)) return sets(remote) > sets(local);
        if (points(remote) !== points(local)) return points(remote) > points(local);
        return remote.status === 'completed' && local.status !== 'completed';
    },

    // ==================== ROSTER SYNC ====================

    /**
     * Sauvegarder le roster dans Firestore
     * @param {Array} players - Liste des noms de joueurs
     */
    async saveRoster(players) {
        if (!this.isConfigured() || !this.isAdmin()) return;
        await db.collection('config').doc('roster').set({
            players: players,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    },

    /**
     * Charger le roster depuis Firestore
     * @returns {Promise<Array|null>} Liste des joueurs ou null
     */
    async getRoster() {
        if (!this.isConfigured()) return null;
        const doc = await db.collection('config').doc('roster').get();
        if (doc.exists) {
            return doc.data().players || [];
        }
        return null;
    },

    // ==================== MATCH IN PROGRESS SYNC ====================

    /**
     * Sauvegarder un match (tous statuts) vers Firestore
     * @param {Object} match
     */
    async saveMatchAny(match) {
        if (!this.isConfigured() || !this.isAdmin()) return;
        await db.collection(this.COLLECTION).doc(match.id).set(this._matchData(match));
    },

    /** Change seulement quelques champs d'un match déjà dans Firestore */
    async updateMatch(matchId, fields) {
        if (!this.isConfigured() || !this.isAdmin()) return;
        await db.collection(this.COLLECTION).doc(matchId).update(fields);
    },

    /** Match tel qu'il est écrit dans Firestore */
    _matchData(match) {
        return {
            ...match,
            seal: this._seal(match),
            syncedAt: firebase.firestore.FieldValue.serverTimestamp(),
            syncedBy: auth.currentUser.uid
        };
    },

    /**
     * Charger tous les matchs depuis Firestore (tous statuts)
     * @returns {Promise<Array>}
     */
    async getAllMatches() {
        if (!this.isConfigured()) return [];
        const snapshot = await db.collection(this.COLLECTION).get();
        return snapshot.docs.map(doc => this._plain(doc));
    },

    /**
     * Charger les matchs en cours (non terminés) depuis Firestore
     * @returns {Promise<Array>}
     */
    async getInProgressMatches() {
        if (!this.isConfigured()) return [];
        const snapshot = await db.collection(this.COLLECTION).where('status', '==', 'in_progress').get();
        return snapshot.docs.map(doc => this._plain(doc));
    },

    /**
     * Charger un match par ID depuis Firestore
     * @param {string} matchId
     * @param {Object} [options] - { source: 'server' } : erreur sans réseau
     * @returns {Promise<Object|null>} null si absent
     */
    async getMatch(matchId, options) {
        if (!this.isConfigured()) return null;
        const doc = await db.collection(this.COLLECTION).doc(matchId).get(options);
        if (!doc.exists) return null;
        return this._plain(doc);
    },

    // ==================== PASS GRIDS SYNC ====================

    /**
     * Sauvegarder les grilles de qualité de passe dans Firestore
     * @param {Object} grids - Les 9 grilles (3 zones x 3 contextes)
     */
    async savePassGrids(grids) {
        if (!this.isConfigured() || !this.isAdmin()) return;
        await db.collection('config').doc('passGrids').set({
            grids: grids,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    },

    /**
     * Charger les grilles de qualité de passe depuis Firestore
     * @returns {Promise<Object|null>} Les grilles ou null
     */
    async getPassGrids() {
        if (!this.isConfigured()) return null;
        const doc = await db.collection('config').doc('passGrids').get();
        if (doc.exists) {
            return doc.data().grids || null;
        }
        return null;
    },

    // ==================== STATE SYNC ====================

    /**
     * Sauvegarder le current match ID dans Firestore
     * @param {string|null} matchId
     */
    async saveCurrentMatchId(matchId) {
        if (!this.isConfigured() || !this.isAdmin()) return;
        await db.collection('config').doc('state').set({
            currentMatchId: matchId,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
    },

    /**
     * Charger le current match ID depuis Firestore
     * @returns {Promise<string|null>}
     */
    async getCurrentMatchId() {
        if (!this.isConfigured()) return null;
        const doc = await db.collection('config').doc('state').get();
        if (doc.exists) {
            return doc.data().currentMatchId || null;
        }
        return null;
    },

    // ==================== FULL SYNC ====================

    /**
     * Renvoie les matchs dont Firestore n'a pas confirmé la dernière version (réseau coupé, page
     * fermée trop tôt). Rien n'est écrasé sans accord : si Firestore ne contient plus exactement ce
     * que cet appareil y avait écrit, l'admin choisit la version à garder.
     * @returns {Promise<boolean>} true si une copie de cet appareil a été remplacée
     */
    async pushUnsent() {
        let replaced = false;
        if (!this.isConfigured() || !this.isAdmin()) return replaced;
        for (const match of Storage.getUnsentMatches()) {
            try {
                if (await this._pushMatch(match)) replaced = true;
            } catch (e) {
                console.warn('[FirebaseSync] Envoi reporté à la prochaine ouverture :', match.id, e.message);
            }
        }
        return replaced;
    },

    async _pushMatch(match) {
        const remote = await this.getMatch(match.id, { source: 'server' });
        if (!remote && Storage.wasInFirestore(match)) {
            console.warn('[FirebaseSync] Match supprimé de Firestore, non renvoyé :', match.id);
            Storage.setSync(match.id, null);
            return false;
        }
        const older = remote && (remote.updatedAt > match.updatedAt
            || (remote.status === 'completed' && match.status !== 'completed'));
        if (remote && (older || remote.seal !== this._seal(remote))) {
            const keepDevice = confirm(
                `Match contre ${match.opponent} : la version de cet appareil et celle du site sont différentes.\n\n`
                + `Cet appareil : ${this._describe(match)}\nSite : ${this._describe(remote)}\n\n`
                + 'OK : garder la version de cet appareil\nAnnuler : garder la version du site');
            Storage.keepDiscarded(keepDevice ? remote : match);
            if (!keepDevice) {
                Storage.replaceMatch(remote);
                return true;
            }
        }
        // Même version déjà reçue (seule la confirmation manquait) : rien à écrire
        if (!remote || remote.seal !== this._seal(match)) await this._replaceRemote(match, remote);
        Storage.setSync(match.id, { confirmed: match.updatedAt });
        console.log('[FirebaseSync] Match renvoyé :', match.id);
        return false;
    },

    /** Écrit un match à condition que Firestore contienne toujours `expected` (null : pas de document) */
    async _replaceRemote(match, expected) {
        const ref = db.collection(this.COLLECTION).doc(match.id);
        await db.runTransaction(async transaction => {
            const doc = await transaction.get(ref);
            const same = doc.exists ? !!expected && this._seal(doc.data()) === this._seal(expected) : !expected;
            if (!same) throw new Error('Match ' + match.id + ' modifié pendant l\'envoi');
            transaction.set(ref, this._matchData(match));
        });
    },

    _describe(match) {
        const sets = match.sets || [];
        const points = sets.reduce((sum, s) => sum + (s.points || []).length, 0);
        const date = match.updatedAt || match.syncedAt;
        return `${sets.length} set(s), ${points} points, ${match.status === 'completed' ? 'terminé' : 'en cours'}`
            + (date ? ', ' + new Date(date).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '');
    },

    /**
     * Sceau : empreinte du contenu d'un match et de l'appareil qui l'écrit. Recalculé sur un match lu
     * dans Firestore, il n'est identique que si cet appareil l'a écrit et que personne ne l'a modifié depuis.
     */
    _seal(match) {
        let device = localStorage.getItem('volleyball_device_id');
        if (!device) {
            device = Math.random().toString(36).slice(2, 12);
            localStorage.setItem('volleyball_device_id', device);
        }
        const { syncedAt, syncedBy, seal, ...content } = match;
        const text = device + JSON.stringify(content, (key, value) => // clés triées : Firestore ne garde pas l'ordre
            value && typeof value === 'object' && !Array.isArray(value)
                ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value);
        let a = 0xdeadbeef, b = 0x41c6ce57; // cyrb53 : détecte un changement, ce n'est pas une protection
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            a = Math.imul(a ^ code, 2654435761);
            b = Math.imul(b ^ code, 1597334677);
        }
        return (a >>> 0).toString(36) + (b >>> 0).toString(36);
    },

    /**
     * Sync complète : charge toutes les données Firebase → localStorage
     * Appelé au chargement pour récupérer les données partagées
     */
    async pullAll() {
        if (!this.isConfigured()) return;

        await this.pushUnsent();

        // Roster
        const roster = await this.getRoster();
        if (roster && roster.length > 0) {
            localStorage.setItem(Storage.KEYS.PLAYERS, JSON.stringify(roster));
        }

        // Matchs : merge Firebase + local — V26.5 : ne garder que les matchs in_progress en local
        const remoteInProgress = await this.getInProgressMatches();
        const merged = this.mergeMatches(Storage.getAllMatches(), remoteInProgress);
        localStorage.setItem(Storage.KEYS.MATCHES, JSON.stringify(merged));

        // Current match ID
        const remoteId = await this.getCurrentMatchId();
        if (remoteId) {
            localStorage.setItem(Storage.KEYS.CURRENT_ID, remoteId);
        }
        // Cohérence : si le currentMatchId (local ou remote) pointe vers un match completed, nettoyer
        const effectiveId = localStorage.getItem(Storage.KEYS.CURRENT_ID);
        if (effectiveId) {
            let matches;
            try { matches = JSON.parse(localStorage.getItem(Storage.KEYS.MATCHES) || '[]'); }
            catch(e) { matches = []; }
            const match = matches.find(m => m.id === effectiveId);
            if (match && match.status === 'completed') {
                localStorage.removeItem(Storage.KEYS.CURRENT_ID);
                // Nettoyer aussi Firebase si c'est lui qui avait l'ID stale
                if (this.isAdmin()) {
                    this.saveCurrentMatchId(null).catch(() => {});
                }
                console.log('[FirebaseSync] pullAll: currentMatchId nettoyé (match completed)');
            }
        }

        // Pass grids — ne jamais ecraser des grilles calibrees locales
        const passGrids = await this.getPassGrids();
        if (passGrids) {
            const remoteHasData = Object.values(passGrids).some(zone =>
                zone && Object.values(zone).some(ctx =>
                    Array.isArray(ctx) && ctx.some(row =>
                        Array.isArray(row) && row.some(v => v > 2)
                    )
                )
            );
            const localRaw = localStorage.getItem('volleyball_pass_grids');
            const localHasData = localRaw && (() => {
                try {
                    const parsed = JSON.parse(localRaw);
                    return Object.values(parsed).some(zone =>
                        zone && Object.values(zone).some(ctx =>
                            Array.isArray(ctx) && ctx.some(row =>
                                Array.isArray(row) && row.some(v => v > 2)
                            )
                        )
                    );
                } catch(e) { return false; }
            })();
            // Ecraser local seulement si Firebase a des donnees calibrees (P3/P4)
            // ET que le local n'a PAS de donnees calibrees
            if (remoteHasData && !localHasData) {
                localStorage.setItem('volleyball_pass_grids', JSON.stringify(passGrids));
            } else if (remoteHasData) {
                // Les deux ont des donnees — on garde le local (source de verite offline-first)
                console.log('[FirebaseSync] pullAll: grilles locales calibrees conservees');
            }
        }

        console.log('[FirebaseSync] Pull complet : roster, matchs, state, passGrids');
    }
};


// ============================================================
// FirebaseAuthUI — Interface d'authentification
// ============================================================

const FirebaseAuthUI = {

    /** Conteneur pour le bouton auth (ID dans le HTML) */
    CONTAINER_ID: 'firebase-auth-container',

    /**
     * Initialise l'UI d'authentification
     * Le bouton n'apparaît que si ?admin est dans l'URL, et seulement sur le Mac (start.command)
     */
    init() {
        if (!FirebaseSync.isConfigured()) return;
        if (/\.github\.io$/.test(location.hostname)) return this._closePublicSession();

        const container = document.getElementById(this.CONTAINER_ID);
        if (!container) return;

        // Mode admin : le bouton n'apparaît que si ?admin est dans l'URL
        const isAdminMode = new URLSearchParams(window.location.search).has('admin');

        // Écouter les changements d'état auth
        auth.onAuthStateChanged(user => {
            if (isAdminMode || user) {
                // Afficher si mode admin OU si déjà connecté (pour pouvoir se déconnecter)
                this._render(container, user);
            } else {
                // Pas de mode admin et pas connecté → cacher le bouton
                container.innerHTML = '';
            }
            // Dispatch un événement custom pour que les pages puissent réagir
            window.dispatchEvent(new CustomEvent('firebase-auth-changed', { detail: { user } }));
        });
    },

    /**
     * Site public : pas d'admin. Une session restée ouverte est fermée, un script malveillant ne pourrait
     * pas s'en servir. Ce navigateur est noté d'abord, pour que ses visites ne soient jamais comptées.
     */
    _closePublicSession() {
        auth.onAuthStateChanged(user => {
            if (!user) return;
            localStorage.setItem('analytics_optout', '1');
            this.signOut();
        });
    },

    /**
     * Rend le bouton auth (connecté / déconnecté)
     * @param {HTMLElement} container
     * @param {Object|null} user - L'utilisateur Firebase ou null
     */
    _render(container, user) {
        if (user) {
            const photoURL = user.photoURL || '';
            const initial = (user.displayName || user.email || '?')[0].toUpperCase();
            const safePhotoURL = photoURL && /^https:\/\//.test(photoURL) ? photoURL : '';
            const avatarImg = safePhotoURL
                ? `<img src="${safePhotoURL}" alt="" class="firebase-auth-avatar" referrerpolicy="no-referrer">`
                : `<div class="firebase-auth-avatar" style="display:flex;align-items:center;justify-content:center;background:var(--bg-e8eaed);font-size:13px;font-weight:500;color:var(--text-secondary);">${initial}</div>`;
            container.innerHTML = `
                <div class="firebase-auth-bar">
                    <button class="firebase-auth-btn firebase-auth-signout" id="firebase-signout-btn">
                        ${avatarImg}
                        Déconnexion
                    </button>
                </div>
            `;
            document.getElementById('firebase-signout-btn')
                .addEventListener('click', () => this.signOut());
        } else {
            container.innerHTML = `
                <div class="firebase-auth-bar">
                    <button class="firebase-auth-btn" id="firebase-signin-btn">
                        <svg width="14" height="14" viewBox="0 0 48 48"><path fill="#4285F4" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#34A853" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59A14.5 14.5 0 019.5 24c0-1.59.28-3.13.76-4.59l-7.98-6.19A23.99 23.99 0 000 24c0 3.77.87 7.34 2.44 10.51l8.09-5.92z"/><path fill="#EA4335" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
                        Connexion
                    </button>
                </div>
            `;
            document.getElementById('firebase-signin-btn')
                .addEventListener('click', () => this.signIn());
        }
    },

    /**
     * Connexion avec Google
     */
    async signIn() {
        if (!FirebaseSync.isConfigured()) return;

        try {
            const provider = new firebase.auth.GoogleAuthProvider();
            await auth.signInWithPopup(provider);
        } catch (err) {
            if (err.code !== 'auth/popup-closed-by-user') {
                console.error('[FirebaseAuth] Erreur connexion :', err);
                alert('Erreur de connexion : ' + err.message);
            }
        }
    },

    /**
     * Déconnexion
     */
    async signOut() {
        if (!FirebaseSync.isConfigured()) return;

        try {
            await auth.signOut();
        } catch (err) {
            console.error('[FirebaseAuth] Erreur déconnexion :', err);
        }
    }
};

// ============================================================
// SyncToast : feedback utilisateur sur les erreurs de sync cloud
// Notification non-bloquante (les données restent en local).
// ============================================================
window.SyncToast = {
    _styleInjected: false,
    _injectStyle() {
        if (this._styleInjected) return;
        const style = document.createElement('style');
        style.textContent = `
            #sync-toast-container {
                position: fixed; top: 16px; right: 16px;
                z-index: 9999; pointer-events: none;
                display: flex; flex-direction: column; gap: 8px;
                font-family: 'Roboto', 'Google Sans', sans-serif;
            }
            .sync-toast {
                background: var(--bg-fef3c7); color: var(--tx-78350f);
                border-left: 4px solid #d97706;
                padding: 12px 16px; border-radius: 6px;
                box-shadow: 0 4px 12px rgba(0,0,0,0.15);
                font-size: 14px; line-height: 1.4; max-width: 360px;
                opacity: 0; transform: translateX(20px);
                transition: opacity .25s ease, transform .25s ease;
                pointer-events: auto; cursor: pointer;
            }
            .sync-toast.visible { opacity: 1; transform: translateX(0); }
            .sync-toast.error { background: var(--bg-fee2e2); color: var(--tx-991b1b); border-left-color: #dc2626; }
        `;
        document.head.appendChild(style);
        this._styleInjected = true;
    },
    _ensureContainer() {
        let c = document.getElementById('sync-toast-container');
        if (!c) {
            c = document.createElement('div');
            c.id = 'sync-toast-container';
            document.body.appendChild(c);
        }
        return c;
    },
    show(message, type) {
        try {
            if (typeof document === 'undefined' || !document.body) return;
            this._injectStyle();
            const container = this._ensureContainer();
            const toast = document.createElement('div');
            toast.className = 'sync-toast' + (type === 'error' ? ' error' : '');
            toast.textContent = message;
            toast.addEventListener('click', () => toast.remove());
            container.appendChild(toast);
            requestAnimationFrame(() => toast.classList.add('visible'));
            setTimeout(() => {
                toast.classList.remove('visible');
                setTimeout(() => toast.remove(), 300);
            }, 5000);
        } catch (e) {
            console.error('[SyncToast] échec affichage toast', e);
        }
    },
    // Préfabriqués : message uniforme pour les erreurs Firebase courantes
    syncFailed(operation) {
        const messages = {
            saveMatch:  'Match gardé sur cet appareil, envoi échoué. Il repartira tout seul à la prochaine ouverture.',
            saveDate:   'Date non enregistrée. Réessayez en ligne.',
            deleteMatch:'Suppression locale OK — sync cloud échouée. Réessayez en ligne.',
            saveRoster: 'Roster sauvegardé localement — sync cloud échouée. Réessayez en ligne.'
        };
        this.show(messages[operation] || 'Sync cloud échouée — données conservées en local.', 'warn');
    }
};
