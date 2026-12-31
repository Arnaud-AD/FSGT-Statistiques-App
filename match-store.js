/**
 * match-store.js : lecture rapide des matchs terminés (historique.html)
 *
 * Avant : chaque visite retéléchargeait tous les matchs de toutes les saisons (environ 10 Mo).
 * Maintenant :
 *   1. les matchs déjà vus sont relus dans le navigateur (IndexedDB) : affichage immédiat ;
 *   2. une liste légère (identifiant, saison, date de modification) est demandée à Firestore ;
 *   3. seuls les matchs nouveaux ou modifiés sont téléchargés, la saison affichée d'abord.
 *
 * Lecture seule : ce fichier n'écrit jamais dans Firestore ni dans le localStorage.
 * La copie IndexedDB peut être effacée sans risque, elle se reconstruit à la visite suivante.
 *
 * Usage : inclure AVANT historique.js. Firebase peut arriver après (jeton App Check, clé, projet).
 */
const MatchStore = {

    DB_NAME: 'fsgt-historique',
    DB_VERSION: 1,            // à augmenter si le format des données gardées change
    BATCH_SIZE: 6,            // matchs par requête (1 match = 0,5 Mo environ avant compression)
    PARALLEL: 3,              // requêtes en même temps
    TOKEN_TIMEOUT: 30000,     // le tout premier jeton (reCAPTCHA) peut être très lent sur Safari
    FETCH_TIMEOUT: 60000,

    version: 0,               // change à chaque modification des matchs en mémoire

    _records: new Map(),      // id → { id, season, updateTime, data }
    _list: null,              // dernière liste connue du serveur : [{ id, season, updateTime }]
    _seasonsRead: new Set(),  // saisons complètes même sans liste (toute première visite)
    _roster: null,
    _dbPromise: null,

    /** Rejetée si le navigateur bloque reCAPTCHA : dans ce cas le SDK attendrait sans fin. */
    _captchaBlocked: new Promise((_, reject) => {
        window.addEventListener('error', e => {
            if (!/recaptcha/.test((e.target && e.target.src) || '')) return;
            // Un jeton encore valable a pu être gardé : on lui laisse le temps d'arriver
            setTimeout(() => reject(new Error('reCAPTCHA bloqué')), 1500);
        }, true);
    }),

    // ==================== LECTURE (synchrone) ====================

    /** Matchs en mémoire, dans l'ordre des identifiants (même ordre que Firestore). */
    matches() {
        return Array.from(this._records.values())
            .sort((a, b) => (a.id < b.id ? -1 : 1))
            .map(r => r.data);
    },

    roster() { return this._roster; },

    /** Tous les matchs de la saison ('ALL' = toutes) sont-ils en mémoire ? */
    isReady(season) {
        if (this._seasonsRead.has(season)) return true;
        return !!this._list && this._list.every(e =>
            (season !== 'ALL' && e.season !== season) || this._records.has(e.id));
    },

    // ==================== COPIE LOCALE (IndexedDB) ====================
    // Toute erreur est sans conséquence (navigation privée, espace plein…) : on télécharge.

    _open() {
        if (!this._dbPromise) {
            const opening = new Promise((resolve, reject) => {
                const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    Array.from(db.objectStoreNames).forEach(n => db.deleteObjectStore(n));
                    db.createObjectStore('matches', { keyPath: 'id' }).createIndex('season', 'season');
                    db.createObjectStore('meta');
                };
                req.onsuccess = () => {
                    req.result.onversionchange = () => req.result.close();
                    resolve(req.result);
                };
                req.onerror = () => reject(req.error);
            });
            // Certaines versions de Safari laissent parfois l'ouverture sans réponse
            this._dbPromise = this._timeout(opening, 2000, 'IndexedDB').catch(() => null);
        }
        return this._dbPromise;
    },

    _request(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    /**
     * Relit la copie locale, la saison demandée d'abord. onData reçoit à chaque fois les saisons lues.
     */
    async readCache(season, onData) {
        try {
            const db = await this._open();
            if (!db) return;
            const read = names => db.transaction(names).objectStore(names);
            const [list, roster] = await Promise.all([
                this._request(read('meta').get('list')),
                this._request(read('meta').get('roster'))
            ]);
            if (!list) return;
            this._list = list;
            this._roster = roster || null;
            if (season !== 'ALL') {
                this._remember(await this._request(read('matches').index('season').getAll(season)));
                if (this.isReady(season)) onData(new Set([season]));
            }
            const others = list.map(e => e.season).filter((s, i, all) => s !== season && all.indexOf(s) === i);
            for (const s of others) this._remember(await this._request(read('matches').index('season').getAll(s)));
            if (this.isReady('ALL')) onData(new Set(others));
        } catch (e) { /* pas de copie locale : on télécharge */ }
    },

    /** Écrit dans la copie locale. Au retour, les données sont clonées : la page peut les transformer. */
    async _write(fill) {
        try {
            const db = await this._open();
            if (!db) return;
            const tx = db.transaction(['matches', 'meta'], 'readwrite');
            fill(tx.objectStore('matches'), tx.objectStore('meta'));
        } catch (e) { /* espace plein : tant pis, la page marche sans copie */ }
    },

    /** Retire un match supprimé par l'admin. */
    remove(id) {
        this._records.delete(id);
        this.version++;
        if (this._list) this._list = this._list.filter(e => e.id !== id);
        return this._write((matches, meta) => {
            matches.delete(id);
            meta.put(this._list || [], 'list');
        });
    },

    // ==================== FIRESTORE (API REST, lecture seule) ====================

    _timeout(promise, ms, label) {
        let timer;
        const limit = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(label + ' : pas de réponse')), ms);
        });
        return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
    },

    /** Jeton App Check : sans lui Firestore refuse toute lecture. */
    async _token(renew) {
        try {
            const token = await this._timeout(
                Promise.race([firebase.appCheck().getToken(!!renew), this._captchaBlocked]),
                this.TOKEN_TIMEOUT, 'App Check');
            return token.token;
        } catch (e) {
            e.isAppCheck = true;
            throw e;
        }
    },

    async _post(method, body, renewToken) {
        const token = await this._token(renewToken);
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), this.FETCH_TIMEOUT);
        try {
            const res = await fetch('https://firestore.googleapis.com/v1/' + this._root() + ':' + method +
                '?key=' + firebaseConfig.apiKey, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': token },
                body: JSON.stringify(body),
                signal: abort.signal
            });
            // Jeton gardé par le navigateur mais refusé par Firestore : on en demande un neuf, une fois
            if ((res.status === 401 || res.status === 403) && !renewToken) return this._post(method, body, true);
            if (!res.ok) throw new Error('Firestore ' + res.status);
            return await res.json();
        } finally {
            clearTimeout(timer);
        }
    },

    _root() {
        return 'projects/' + firebaseConfig.projectId + '/databases/(default)/documents';
    },

    /** Traduit une valeur typée de l'API en valeur simple (clés triées : ordre toujours identique). */
    _decode(value) {
        const type = Object.keys(value)[0];
        const v = value[type];
        switch (type) {
            case 'integerValue':
            case 'doubleValue': return Number(v);
            case 'timestampValue': return Date.parse(v);
            case 'nullValue': return null;
            case 'arrayValue': return (v.values || []).map(x => this._decode(x));
            case 'mapValue': return this._decodeFields(v.fields);
            default: return v;
        }
    },

    _decodeFields(fields) {
        const out = {};
        Object.keys(fields || {}).sort().forEach(k => { out[k] = this._decode(fields[k]); });
        return out;
    },

    _toRecord(doc) {
        const data = this._decodeFields(doc.fields);
        return {
            id: doc.name.split('/').pop(),
            season: data.season || '2025-2026',   // matchs sans saison = anciens 2025-2026
            updateTime: doc.updateTime,
            data: data
        };
    },

    _query(filters, fields) {
        const where = filters.map(([field, value]) => ({
            fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } }
        }));
        const query = {
            from: [{ collectionId: 'matches' }],
            where: where.length === 1 ? where[0] : { compositeFilter: { op: 'AND', filters: where } }
        };
        if (fields) query.select = { fields: fields.map(f => ({ fieldPath: f })) };
        return this._post('runQuery', { structuredQuery: query })
            .then(rows => rows.filter(r => r.document).map(r => this._toRecord(r.document)));
    },

    async _get(paths) {
        const rows = await this._post('batchGet', { documents: paths.map(p => this._root() + '/' + p) });
        return rows.filter(r => r.found).map(r => r.found);
    },

    _remember(records) {
        records.forEach(r => this._records.set(r.id, r));
        this.version++;
    },

    /** Range des matchs reçus : copie locale d'abord (données brutes), puis mémoire. */
    async _keep(records) {
        await this._write(store => records.forEach(r => store.put(r)));
        this._remember(records);
    },

    /**
     * Met à jour depuis Firestore. onUpdate est appelé dès que la saison affichée est complète,
     * puis à la fin.
     * @param {function(): string} getSeason - saison affichée (peut changer pendant le téléchargement)
     * @param {function(Set<string>)} onUpdate - reçoit les saisons modifiées depuis le dernier appel
     */
    async refresh(getSeason, onUpdate) {
        let changed = new Set();
        const publish = () => { const c = changed; changed = new Set(); onUpdate(c); };

        const rosterDone = this._get(['config/roster']).then(docs => {
            const roster = docs.length ? this._decodeFields(docs[0].fields).players || [] : [];
            if (!roster.length || JSON.stringify(roster) === JSON.stringify(this._roster)) return;
            this._roster = roster;
            changed.add('roster');
            return this._write((matches, meta) => meta.put(roster, 'roster'));
        }).catch(() => {});

        // Première visite : on demande la saison affichée sans attendre la liste
        const season = getSeason();
        const firstSeason = async () => {
            await this._keep(await this._query([['season', season], ['status', 'completed']]));
            this._seasonsRead.add(season);
            changed.add(season);
            await rosterDone;
            publish();
        };
        const [list] = await Promise.all([
            this._query([['status', 'completed']], ['season']),
            this._list || season === 'ALL' ? null : firstSeason(),
            rosterDone
        ]);

        // Matchs supprimés ou rouverts : ils ne sont plus dans la liste
        const listed = new Set(list.map(e => e.id));
        const gone = Array.from(this._records.values()).filter(r => !listed.has(r.id));
        gone.forEach(r => { this._records.delete(r.id); changed.add(r.season); });
        this.version++;
        this._list = list.map(e => ({ id: e.id, season: e.season, updateTime: e.updateTime }));
        await this._write((matches, meta) => {
            gone.forEach(r => matches.delete(r.id));
            meta.put(this._list, 'list');
        });

        // Matchs nouveaux ou modifiés, la saison affichée d'abord
        let todo = this._list.filter(e => (this._records.get(e.id) || {}).updateTime !== e.updateTime);
        while (todo.length) {
            const current = getSeason();
            todo.sort((a, b) => (b.season === current) - (a.season === current));
            const batches = [];
            for (let i = 0; i < this.PARALLEL && i * this.BATCH_SIZE < todo.length; i++) {
                batches.push(todo.slice(i * this.BATCH_SIZE, (i + 1) * this.BATCH_SIZE));
            }
            await Promise.all(batches.map(async batch => {
                const docs = await this._get(batch.map(e => 'matches/' + e.id));
                await this._keep(docs.map(d => this._toRecord(d)));
                batch.forEach(e => changed.add(e.season));
            }));
            todo = todo.slice(this.PARALLEL * this.BATCH_SIZE);
            const shown = getSeason();
            if (changed.has(shown) && !todo.some(e => e.season === shown)) publish();
        }

        // Match supprimé entre la liste et son téléchargement
        this._list = this._list.filter(e => this._records.has(e.id));
        this._seasonsRead.clear();
        publish();
    },

    /** Secours : matchs lus par le SDK Firestore. Non gardés dans la copie locale (date inconnue). */
    useAll(matches, roster) {
        this._records.clear();
        if (roster && roster.length) this._roster = roster;
        this._remember(matches.map(m => ({
            id: m.id, season: m.season || '2025-2026', updateTime: null, data: m
        })));
        this._list = matches.map(m => ({ id: m.id, season: m.season || '2025-2026', updateTime: null }));
    }
};
