/**
 * storage.js - Couche d'abstraction pour le stockage des matchs
 * 
 * Source unique : volleyball_matches (tableau de tous les matchs)
 * Pointeur : volleyball_current_match_id (ID du match actif)
 * 
 * Usage : inclure <script src="storage.js"></script> AVANT le script de la page
 */
const Storage = {

    // ==================== KEYS ====================
    KEYS: {
        MATCHES: 'volleyball_matches',
        CURRENT_ID: 'volleyball_current_match_id',
        PLAYERS: 'volleyball_players',
        SYNC: 'volleyball_match_sync',
        DISCARDED: 'volleyball_discarded_match_', // + id du match
        // Legacy keys (migration)
        LEGACY_CURRENT: 'volleyball_current_match',
        LEGACY_PLAYED: 'volleyball_played_matches',
        LEGACY_HISTORY: 'volleyball_match_history'
    },

    // ==================== INIT & MIGRATION ====================
    init() {
        // Migrate from legacy system if needed
        this._migrateLegacy();
    },

    _migrateLegacy() {
        const legacyCurrent = localStorage.getItem(this.KEYS.LEGACY_CURRENT);
        const hasNewSystem = localStorage.getItem(this.KEYS.MATCHES);

        if (legacyCurrent && !hasNewSystem) {
            // Old system had a match in progress - migrate it
            try {
                const match = JSON.parse(legacyCurrent);
                if (match && match.id) {
                    match.status = 'in_progress';
                    const matches = [match];
                    localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
                    localStorage.setItem(this.KEYS.CURRENT_ID, match.id);
                }
            } catch (e) {
                console.warn('Storage: failed to migrate legacy match', e);
            }
        }

        // Migrate completed matches from legacy history
        const legacyHistory = localStorage.getItem(this.KEYS.LEGACY_HISTORY);
        if (legacyHistory) {
            try {
                const history = JSON.parse(legacyHistory);
                if (Array.isArray(history) && history.length > 0) {
                    const matches = this.getAllMatches();
                    for (const oldMatch of history) {
                        if (oldMatch.id && !matches.find(m => m.id === oldMatch.id)) {
                            oldMatch.status = 'completed';
                            matches.push(oldMatch);
                        }
                    }
                    localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
                }
            } catch (e) {
                console.warn('Storage: failed to migrate legacy history', e);
            }
        }

        // Clean up legacy keys after successful migration
        if (hasNewSystem || legacyCurrent) {
            localStorage.removeItem(this.KEYS.LEGACY_CURRENT);
            localStorage.removeItem(this.KEYS.LEGACY_PLAYED);
            localStorage.removeItem(this.KEYS.LEGACY_HISTORY);
        }
    },

    // ==================== MATCHES CRUD ====================
    
    /**
     * Get all matches
     * @returns {Array} Array of match objects
     */
    getAllMatches() {
        try {
            return JSON.parse(localStorage.getItem(this.KEYS.MATCHES)) || [];
        } catch (e) {
            console.error('Storage: failed to read matches', e);
            return [];
        }
    },

    /**
     * Get a match by ID
     * @param {string} id - Match ID
     * @returns {Object|null} Match object or null
     */
    getMatchById(id) {
        const matches = this.getAllMatches();
        return matches.find(m => m.id === id) || null;
    },

    /**
     * Enregistre un match sur cet appareil, puis l'envoie à Firestore.
     * `updatedAt` date chaque enregistrement : entre deux versions d'un match, la plus récente gagne.
     * @param {Object} match - Match object (must have .id)
     * @returns {Promise<boolean>} true quand Firestore a confirmé (hors connexion : pas de réponse)
     */
    saveMatch(match) {
        if (!match || !match.id) {
            console.error('Storage: cannot save match without id');
            return Promise.resolve(false);
        }
        this._saveOnDevice(match);
        return this.sendMatch(match);
    },

    _saveOnDevice(match) {
        match.updatedAt = Math.max(Date.now(), (match.updatedAt || 0) + 1);
        let matches = this.getAllMatches();
        const index = matches.findIndex(m => m.id === match.id);
        if (index >= 0) {
            matches[index] = match;
        } else {
            matches.push(match);
        }
        try {
            localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
        } catch (e) {
            if (e.name === 'QuotaExceededError') {
                // Libérer de l'espace : supprimer les _undoStack de tous les matchs
                for (const m of matches) {
                    if (m.sets) {
                        for (const set of m.sets) {
                            if (set && set.points) {
                                for (const pt of set.points) {
                                    if (pt._undoStack) delete pt._undoStack;
                                }
                            }
                        }
                    }
                }
                try {
                    localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
                } catch (e2) {
                    // Faire de la place avec les seuls matchs terminés que Firestore a confirmés
                    const sync = this._sync();
                    matches = matches.filter(m => m.id === match.id || !this._isSent(m, sync));
                    try {
                        localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
                    } catch (e3) {
                        console.error('localStorage plein', e3);
                        alert('⚠️ Stockage plein ! Les données ne sont plus sauvegardées sur cet appareil.');
                    }
                }
            } else {
                throw e;
            }
        }
        this.setSync(match.id, { saved: match.updatedAt });
    },

    // ==================== ENVOI VERS FIRESTORE ====================
    // Pour chaque match saisi ici : { saved, confirmed } = dates (updatedAt) de la dernière version
    // enregistrée sur cet appareil et de la dernière confirmée par Firestore. Si elles diffèrent
    // (réseau coupé, page fermée trop tôt), FirebaseSync.pushUnsent() renvoie à l'ouverture suivante.

    _sync() {
        try { return JSON.parse(localStorage.getItem(this.KEYS.SYNC)) || {}; }
        catch (e) { return {}; }
    },

    /** @param {Object|null} change - Dates à noter pour ce match, null pour l'oublier */
    setSync(id, change) {
        const sync = this._sync();
        if (change) sync[id] = { ...sync[id], ...change }; else delete sync[id];
        try { localStorage.setItem(this.KEYS.SYNC, JSON.stringify(sync)); }
        catch (e) { console.warn('[Storage] Suivi des envois non enregistré :', e.message); }
    },

    /** Match terminé dont Firestore a confirmé la version de cet appareil : il peut être retiré d'ici */
    _isSent(match, sync) {
        return match.status === 'completed' && !!match.updatedAt && (sync[match.id] || {}).confirmed === match.updatedAt;
    },

    /** Matchs de cet appareil dont Firestore n'a pas confirmé la dernière version */
    getUnsentMatches() {
        const sync = this._sync();
        return this.getAllMatches().filter(m => sync[m.id] && sync[m.id].saved !== sync[m.id].confirmed);
    },

    /** Ce match a-t-il déjà existé dans Firestore, à la connaissance de cet appareil ? */
    wasInFirestore(match) {
        return !!match.syncedAt || !!(this._sync()[match.id] || {}).confirmed;
    },

    /** Remplace la copie de cet appareil par celle de Firestore, sans rien renvoyer */
    replaceMatch(match) {
        const matches = this.getAllMatches().map(m => m.id === match.id ? match : m);
        localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
        this.setSync(match.id, { saved: match.updatedAt, confirmed: match.updatedAt });
    },

    /** Garde une copie de la version écartée d'un match. Pas de place : erreur, rien n'est remplacé. */
    keepDiscarded(match) {
        localStorage.setItem(this.KEYS.DISCARDED + match.id, JSON.stringify(match));
    },

    /**
     * Change la date d'un match. Seul ce champ est écrit dans Firestore : la page peut afficher une copie
     * plus ancienne que lui. Un match pas encore envoyé part en entier, avec sa nouvelle date
     * et les mêmes contrôles qu'à l'ouverture (rien n'est écrasé sans accord).
     */
    async saveMatchDate(id, matchDate) {
        const unsent = this.getUnsentMatches().find(m => m.id === id);
        if (unsent) {
            this._saveOnDevice({ ...unsent, matchDate });
            if (await FirebaseSync.pushUnsent()) location.reload();
            return true;
        }
        const matches = this.getAllMatches();
        const local = matches.find(m => m.id === id);
        if (local) {
            local.matchDate = matchDate;
            localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(matches));
        }
        await FirebaseSync.updateMatch(id, { matchDate });
        return true;
    },

    async sendMatch(match) {
        if (typeof FirebaseSync === 'undefined' || !FirebaseSync.isConfigured() || !FirebaseSync.isAdmin()) return false;
        const version = match.updatedAt;
        try {
            await FirebaseSync.saveMatchAny(match);
        } catch (err) {
            console.warn('[Storage] saveMatch sync failed', err);
            if (typeof SyncToast !== 'undefined') SyncToast.syncFailed('saveMatch');
            return false;
        }
        this.setSync(match.id, { confirmed: version });
        return true;
    },

    /**
     * Fait de la place : retire de cet appareil les matchs terminés dont Firestore a tout reçu.
     * Le match `keepId`, les matchs en cours et ceux à envoyer restent.
     */
    purgeSentMatches(keepId) {
        const sync = this._sync();
        const all = this.getAllMatches();
        const kept = all.filter(m => m.id === keepId || !this._isSent(m, sync));
        localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(kept));
        console.log('[Storage] ' + (all.length - kept.length) + ' ancien(s) match(s) retiré(s) de cet appareil (conservés dans Firestore)');
    },

    /**
     * Delete a match from the collection
     * @param {string} id - Match ID
     */
    deleteMatch(id) {
        const matches = this.getAllMatches();
        const filtered = matches.filter(m => m.id !== id);
        localStorage.setItem(this.KEYS.MATCHES, JSON.stringify(filtered));
        this.setSync(id, null);
        // Clear current ID if it was this match
        if (this.getCurrentMatchId() === id) {
            this.clearCurrentMatchId();
        }
        // Sync Firebase (non-bloquant)
        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isConfigured() && FirebaseSync.isAdmin()) {
            FirebaseSync.deleteMatch(id).catch(err => {
                console.warn('[Storage] deleteMatch sync failed', err);
                if (typeof SyncToast !== 'undefined') SyncToast.syncFailed('deleteMatch');
            });
        }
    },

    // ==================== CURRENT MATCH ====================

    /**
     * Get the current match ID
     * @returns {string|null}
     */
    getCurrentMatchId() {
        return localStorage.getItem(this.KEYS.CURRENT_ID) || null;
    },

    /**
     * Set the current match ID
     * @param {string} id
     */
    setCurrentMatchId(id) {
        localStorage.setItem(this.KEYS.CURRENT_ID, id);
        // Sync Firebase (non-bloquant)
        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isConfigured() && FirebaseSync.isAdmin()) {
            FirebaseSync.saveCurrentMatchId(id).catch(() => {});
        }
    },

    /**
     * Clear the current match ID
     */
    clearCurrentMatchId() {
        localStorage.removeItem(this.KEYS.CURRENT_ID);
        // Sync Firebase (non-bloquant)
        if (typeof FirebaseSync !== 'undefined' && FirebaseSync.isConfigured() && FirebaseSync.isAdmin()) {
            FirebaseSync.saveCurrentMatchId(null).catch(() => {});
        }
    },

    /**
     * Get the current match object (convenience)
     * @returns {Object|null}
     */
    getCurrentMatch() {
        const id = this.getCurrentMatchId();
        if (!id) return null;
        return this.getMatchById(id);
    },

    /**
     * Save the current match (convenience - updates in the matches collection)
     * @param {Object} match - Match object
     */
    saveCurrentMatch(match) {
        return this.saveMatch(match);
    },

    // ==================== CANCEL / CLEANUP ====================

    /**
     * Cancel the current match setup.
     * - If match has no completed sets and no points: delete it entirely
     * - If match has data: keep it as "in_progress", just clear current ID
     */
    cancelCurrentMatch() {
        const match = this.getCurrentMatch();
        if (match) {
            const hasData = this._matchHasData(match);
            if (!hasData) {
                // No meaningful data - delete the match entirely
                this.deleteMatch(match.id);
            }
            // If has data, keep it in volleyball_matches (will show as "en cours")
        }
        this.clearCurrentMatchId();
    },

    /**
     * Check if a match has meaningful data (completed sets or points in progress)
     */
    _matchHasData(match) {
        if (!match.sets || match.sets.length === 0) return false;
        return match.sets.some(set => 
            set.completed || (set.points && set.points.length > 0)
        );
    },

    // ==================== RESUME ====================

    /**
     * Determine where to redirect to resume a match
     * @param {Object} match - Match object
     * @returns {string} URL to redirect to
     */
    getResumeTarget(match) {
        if (!match) return 'nouveau-match.html';

        // No players selected yet
        if (!match.players || match.players.length === 0) {
            return 'match-config.html';
        }

        // No adverse players
        if (!match.adversePlayers || match.adversePlayers.length === 0) {
            return 'match-adverse.html';
        }

        // No sets at all
        if (!match.sets || match.sets.length === 0) {
            return 'match-set-composition.html';
        }

        // Check last set
        const lastSet = match.sets[match.sets.length - 1];

        if (lastSet.completed) {
            // Last set is done - need to set up next set
            return 'match-set-composition.html';
        }

        // Last set not completed - check if it's configured
        const hasLineup = lastSet.homeLineup && lastSet.awayLineup &&
            Object.values(lastSet.homeLineup).filter(v => v).length === 4 &&
            Object.values(lastSet.awayLineup).filter(v => v).length === 4;

        if (!hasLineup) {
            return 'match-set-composition.html';
        }

        // Has lineup - check if configured (cameraSide, servingTeam set)
        if (lastSet.isFilmed === undefined) {
            return 'match-set-config.html';
        }

        // Fully configured - go to live
        return 'match-live.html';
    },

    // ==================== MATCH STATUS HELPERS ====================

    /**
     * Check if a match is over (someone has 3 sets)
     * @param {Object} match
     * @returns {boolean}
     */
    isMatchOver(match) {
        const result = this.getSetScore(match);
        return result.homeWins >= 3 || result.awayWins >= 3;
    },

    /**
     * Get the set score for a match
     * @param {Object} match
     * @returns {{ homeWins: number, awayWins: number }}
     */
    getSetScore(match) {
        if (!match || !match.sets) return { homeWins: 0, awayWins: 0 };
        const completed = match.sets.filter(s => s.completed);
        return {
            homeWins: completed.filter(s => s.winner === 'home').length,
            awayWins: completed.filter(s => s.winner === 'away').length
        };
    },

    /**
     * Determine if the current set is a tie-break (5th set when 2-2)
     * @param {Object} match
     * @returns {boolean}
     */
    isTieBreak(match) {
        const score = this.getSetScore(match);
        return score.homeWins === 2 && score.awayWins === 2;
    },

    /**
     * Get the target score for the current set
     * @param {Object} match
     * @returns {number} 25 for normal sets, 15 for tie-break
     */
    getTargetScore(match) {
        return this.isTieBreak(match) ? 15 : 25;
    },

    /**
     * Finalize a match as completed
     * @param {Object} match
     * @param {string} endReason - 'normal' | 'interruption'
     * @returns {Promise<boolean>} true quand Firestore a confirmé
     */
    finalizeMatch(match, endReason = 'normal') {
        // V20.27 : Nettoyer les caches _undoStack des points (inutiles après finalisation)
        if (match.sets) {
            for (const set of match.sets) {
                if (set.points) {
                    for (const point of set.points) {
                        delete point._undoStack;
                    }
                }
            }
        }

        const setScore = this.getSetScore(match);

        match.status = 'completed';
        match.completedAt = Date.now();
        match.endReason = endReason;
        match.setsWon = setScore.homeWins;
        match.setsLost = setScore.awayWins;

        // Determine winner
        if (setScore.homeWins > setScore.awayWins) {
            match.result = 'win';
        } else if (setScore.awayWins > setScore.homeWins) {
            match.result = 'loss';
        } else {
            // Tie in sets - compare cumulative points
            const totals = this.getCumulativePoints(match);
            if (totals.home > totals.away) {
                match.result = 'win';
            } else if (totals.away > totals.home) {
                match.result = 'loss';
            } else {
                // Still tied - should not happen (decisive point rule)
                match.result = 'draw';
            }
        }

        const sent = this.saveMatch(match);
        this.clearCurrentMatchId();
        return sent;
    },

    /**
     * Get cumulative points across all sets
     * @param {Object} match
     * @returns {{ home: number, away: number }}
     */
    getCumulativePoints(match) {
        let home = 0, away = 0;
        if (match && match.sets) {
            for (const set of match.sets) {
                if (set.completed) {
                    home += set.finalHomeScore || 0;
                    away += set.finalAwayScore || 0;
                } else {
                    // Set not completed (interruption) - use current score
                    home += set.homeScore || 0;
                    away += set.awayScore || 0;
                }
            }
        }
        return { home, away };
    },

    // ==================== PLAYERS ====================

    /**
     * Get the team roster
     * @returns {Array}
     */
    getPlayers() {
        try {
            return JSON.parse(localStorage.getItem(this.KEYS.PLAYERS)) || [];
        } catch (e) {
            return [];
        }
    }
};

// Auto-initialize on load
Storage.init();
