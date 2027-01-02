/**
 * V30.17 : export d'un match pour l'appli vidéo (admin en local uniquement, chargé au clic
 * sur « Télécharger le JSON » : le site en ligne ne charge jamais ce fichier).
 *
 * Ajoute au document Firestore :
 *  - la vraie date du match, prise dans le calendrier du classement (Standing/data) quand
 *    le match n'a pas de matchDate (sinon le timestamp est la date de saisie) ;
 *  - exportVideo : chaque point et chaque action avec sa note (S+, R4, P3, A+, D-…), obtenue
 *    en rejouant updateStatsFromRally() de match-live.html action par action. Les notes ne sont
 *    pas stockées par action : rejouer le vrai code de match-live garantit les mêmes notes que
 *    les stats du set. La vérification compare le total rejoué à set.stats stocké.
 * Lecture seule : rien n'est écrit, ni dans Firestore ni sur l'appareil.
 */
var MatchExport = {
    // Calendrier de chaque saison (équipe "jen" dans le championnat, nom exact dans la Ginette).
    // À chaque nouvelle saison : archiver le championnat de la saison finie sous <niveau>_<saison>.json
    SEASON_CALENDARS: {
        '2025-2026': { champ: 'Standing/data/elite_2025-2026.json', ginette: 'Standing/data/ginette_2025-2026.json' },
        '2026-2027': { champ: 'Standing/data/ultimate.json', ginette: 'Standing/data/ginette.json' }
    },
    HOME_TEAM: 'Jen et ses Saints',

    LABELS: {
        service: { ace: 'Ace', fser: 'FS', splus: 'S+' },
        reception: { r4: 'R4', r3: 'R3', r2: 'R2', r1: 'R1', frec: 'FR' },
        pass: { p4: 'P4', p3: 'P3', p2: 'P2', p1: 'P1', fp: 'FP' },
        attack: { attplus: 'A+', attminus: 'A-', fatt: 'FA', bp: 'BP' },
        defense: { defplus: 'D+', defneutral: 'D', defminus: 'D-', fdef: 'FD' },
        relance: { relplus: 'R+', relminus: 'R-', frel: 'FRel' },
        block: { blcplus: 'B+', blcminus: 'B-', fblc: 'FB' }
    },
    FLAG_KEYS: ['untouched', 'isDirectReturn', 'isDirectReturnWinner', 'directReturnEndPos', 'passThrough', 'faultTrajectory', 'incomingArrowType'],

    async build(id, data) {
        var doc = JSON.parse(JSON.stringify(data));
        if (typeof doc.syncedAt === 'number') doc.syncedAt = new Date(doc.syncedAt).toISOString();
        var when = await this.realDate(doc);
        var out = { id: id, date: null, dateSource: null, dateSaisie: null };
        Object.keys(doc).forEach(function(k) { if (k !== 'id') out[k] = doc[k]; });
        out.date = when.date;
        out.dateSource = when.source;
        if (when.dateSaisie) out.dateSaisie = when.dateSaisie; else delete out.dateSaisie;
        try {
            out.exportVideo = await this.gradedExport(id, doc);
        } catch (err) {
            console.warn('[MatchExport] Notes par action impossibles :', err);
            out.exportVideo = { erreur: 'Notes par action non calculées : ' + err.message };
        }
        return out;
    },

    // ==================== DATE RÉELLE ====================

    _iso(ts) {
        var d = new Date(ts);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    },
    _frToIso(s) { var p = (s || '').split('/'); return p.length === 3 ? p[2] + '-' + p[1] + '-' + p[0] : null; },

    async _json(url) {
        var r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error(url + ' : ' + r.status);
        return r.json();
    },

    async realDate(doc) {
        if (doc.matchDate) return { date: this._iso(doc.matchDate), source: 'matchDate' };
        var saisie = doc.timestamp ? this._iso(doc.timestamp) : null;
        var fallback = { date: saisie, source: 'timestamp (date de saisie)' };
        var cal = this.SEASON_CALENDARS[doc.season];
        if (!cal || !doc.opponent) return fallback;
        var self = this, opp = doc.opponent, dates = [];
        try {
            if (doc.type === 'ginette') {
                var g = await this._json(cal.ginette);
                (g.matches || []).forEach(function(m) {
                    var other = m.home === self.HOME_TEAM ? m.away : m.away === self.HOME_TEAM ? m.home : null;
                    if (other === opp && m.date) {
                        var js = m.home === self.HOME_TEAM ? [m.homeSets, m.awaySets] : [m.awaySets, m.homeSets];
                        dates.push({ d: self._frToIso(m.date), score: js });
                    }
                });
            } else {
                var c = await this._json(cal.champ);
                var teams = c.teams || {};
                (c.matchesPlayed || []).concat(c.matchesUpcoming || []).forEach(function(m) {
                    var other = m.home === 'jen' ? m.away : m.away === 'jen' ? m.home : null;
                    if (other && teams[other] && teams[other].name === opp && m.date) {
                        var js = m.home === 'jen' ? [m.scoreHome, m.scoreAway] : [m.scoreAway, m.scoreHome];
                        dates.push({ d: self._frToIso(m.date), score: js });
                    }
                });
            }
        } catch (err) {
            console.warn('[MatchExport] Calendrier illisible :', err.message);
            return fallback;
        }
        // Le match est saisi après avoir été joué : dernière rencontre avec cet adversaire
        // jouée au plus tard le jour de la saisie.
        // Même score en sets quand le calendrier le connaît (aller et retour contre le même adversaire).
        dates.sort(function(a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; });
        var before = dates.filter(function(x) { return !saisie || x.d <= saisie; });
        var won = doc.setsWon, lost = doc.setsLost;
        var sameScore = before.filter(function(x) { return x.score[0] === won && x.score[1] === lost; });
        var pick = (sameScore.length ? sameScore : before.filter(function(x) { return x.score[0] == null; })).pop()
            || (sameScore.length ? null : before[before.length - 1]);
        if (!pick) return fallback;
        var best = pick.d;
        return { date: best, source: doc.type === 'ginette' ? 'calendrier Ginette (' + cal.ginette + ')' : 'calendrier du championnat (' + cal.champ + ')', dateSaisie: saisie };
    },

    // ==================== NOTES PAR ACTION ====================

    async _engine() {
        if (this._engineCache) return this._engineCache;
        var r1 = await fetch('match-live.html', { cache: 'no-store' });
        var r2 = await fetch('match-live-helpers.js', { cache: 'no-store' });
        if (!r1.ok || !r2.ok) throw new Error('match-live introuvable');
        var html = await r1.text(), helpers = await r2.text();

        function extract(name) {
            var i = html.indexOf('function ' + name + '(');
            if (i < 0) throw new Error('fonction ' + name + ' absente de match-live.html');
            var k = html.indexOf('{', i), depth = 0;
            for (; k < html.length; k++) {
                if (html[k] === '{') depth++;
                else if (html[k] === '}') { depth--; if (!depth) break; }
            }
            return html.slice(i, k + 1);
        }
        var fns = ['_passCtx', 'initSetStats', 'initPlayerStats', 'getPlayerStats', 'receptionQualityToNote',
            'findNextAction', 'isDirectReturnExploited', 'analyzeAfterDefended', 'updateStatsFromRally'].map(extract).join('\n');
        var hook = 'const stats = getPlayerStats(team, player);';
        if (fns.indexOf(hook) < 0) throw new Error('updateStatsFromRally a changé : export à adapter');
        fns = fns.replace(hook, '__api.cur = i; ' + hook).replace(/^\s*const setStats\b/m, 'setStats');

        // Tout est local à cette fonction : rien ne touche la page ni l'appareil (document,
        // window et localStorage remplacés, sauf les grilles de passe lues comme match-live).
        var body =
            'var realStorage = __storage;\n' +
            'var localStorage = { getItem: function(k) { return k === "volleyball_pass_grids" ? realStorage.getItem(k) : null; }, setItem: function() {}, removeItem: function() {} };\n' +
            'var document = { getElementById: function() { return null; }, querySelectorAll: function() { return []; }, querySelector: function() { return null; }, createElement: function() { return {}; } };\n' +
            'var window = {};\n' +
            helpers.replace(/^const /gm, 'var ').replace(/^let /gm, 'var ') + '\n' +
            'var setStats, currentSet, cameraSide, gameState = {}, matchData = {};\n' +
            'function renderStatsTables() {} function renderMiniTimeline() {}\n' +
            fns + '\n' +
            'if (typeof loadPassGridsFromStorage === "function") loadPassGridsFromStorage();\n' +
            'return {\n' +
            '  startSet: function(set, side) { currentSet = set; cameraSide = side; initSetStats(); },\n' +
            '  setSide: function(side) { cameraSide = side; },\n' +
            '  getStats: function() { return setStats; }, putStats: function(s) { setStats = s; },\n' +
            '  rally: function(r) { updateStatsFromRally(r); }\n' +
            '};';
        var api = { cur: -1, log: [] };
        var engine = new Function('__api', '__storage', body)(api, window.localStorage);
        engine.api = api;
        this._engineCache = engine;
        return engine;
    },

    _wrap(obj, path, team, player, api) {
        var self = this;
        return new Proxy(obj, {
            get: function(t, k) {
                var v = t[k];
                return (v && typeof v === 'object') ? self._wrap(v, path + '.' + String(k), team, player, api) : v;
            },
            set: function(t, k, v) {
                var old = t[k];
                t[k] = v;
                api.log.push({ i: api.cur, team: team, player: player, key: (path + '.' + String(k)).replace(/^\./, ''), delta: v - (old || 0) });
                return true;
            }
        });
    },

    _replaySet(engine, set) {
        var api = engine.api, self = this;
        var side0 = set.cameraSide || 'home';
        var switchAt = set.cameraSwitchAtPointIndex;
        engine.startSet(set, side0);
        var logs = [];
        (set.points || []).forEach(function(p, pi) {
            engine.setSide((switchAt !== undefined && switchAt !== null && pi >= switchAt) ? (side0 === 'home' ? 'away' : 'home') : side0);
            var raw = engine.getStats(), wrapped = {};
            ['home', 'away'].forEach(function(t) {
                wrapped[t] = {};
                Object.keys(raw[t] || {}).forEach(function(pl) { wrapped[t][pl] = self._wrap(raw[t][pl], '', t, pl, api); });
            });
            engine.putStats(wrapped);
            api.log = []; api.cur = -1;
            try { engine.rally(p.rally || []); } finally { engine.putStats(raw); }
            logs.push(api.log.slice());
        });
        return { logs: logs, final: engine.getStats() };
    },

    // Écarts entre le total rejoué et set.stats stocké (valeurs numériques seulement)
    _diffs(a, b, path, out) {
        var keys = {};
        Object.keys(a || {}).forEach(function(k) { keys[k] = 1; });
        Object.keys(b || {}).forEach(function(k) { keys[k] = 1; });
        var self = this;
        Object.keys(keys).forEach(function(k) {
            var x = a ? a[k] : undefined, y = b ? b[k] : undefined;
            if ((x && typeof x === 'object') || (y && typeof y === 'object')) self._diffs(x, y, path + '.' + k, out);
            else if ((x || 0) !== (y || 0) && (typeof x === 'number' || typeof y === 'number')) out.push(path.slice(1) + '.' + k + ' : rejoué ' + (x || 0) + ', stocké ' + (y || 0));
        });
        return out;
    },

    _grade(entries) {
        var fam = null, g = null, keys = [], LAB = this.LABELS;
        entries.forEach(function(e) {
            var parts = e.key.split('.'), f = parts[0], leaf = parts[parts.length - 1];
            keys.push(e.key + ':' + (e.delta > 0 ? '+' : '') + e.delta);
            if (e.delta > 0 && parts.length === 2 && LAB[f] && LAB[f][leaf]) { fam = f; g = LAB[f][leaf]; }
            if (e.delta > 0 && f === 'service' && parts.length === 2 && leaf === 'tot') { fam = 'service'; g = g || 'S'; }
        });
        return { fam: fam, g: g, keys: keys };
    },

    _paris(ts) {
        try {
            return new Date(ts).toLocaleString('sv-SE', { timeZone: 'Europe/Paris' }).replace(' ', 'T');
        } catch (e) { return new Date(ts).toISOString(); }
    },

    async gradedExport(id, doc) {
        var engine = await this._engine(), self = this, LAB = this.LABELS;
        var verification = [];
        var sets = (doc.sets || []).map(function(s, si) {
            var rep = self._replaySet(engine, s);
            var ecarts = self._diffs(rep.final, s.stats, '', []);
            verification.push({ set: s.setNumber || si + 1, ecarts: ecarts.length, details: ecarts.slice(0, 20) });
            var hs = s.initialHomeScore || 0, as = s.initialAwayScore || 0, prevTs = null;
            var points = (s.points || []).map(function(p, pi) {
                var rally = p.rally || [], log = rep.logs[pi];
                var own = rally.map(function() { return []; }), retro = rally.map(function() { return []; });
                log.forEach(function(e) {
                    var a = rally[e.i];
                    if (!a) return;
                    if (e.player === a.player && e.team === a.team) own[e.i].push(e);
                    else {
                        // note posée après coup sur une action précédente (ex. relance défendue)
                        var fam = e.key.split('.')[0];
                        for (var j = e.i - 1; j >= 0; j--) {
                            if (rally[j].player === e.player && rally[j].type === fam) { retro[j].push(e); break; }
                        }
                    }
                });
                var actions = rally.map(function(a, i) {
                    var gr = self._grade(own[i]), finalG = gr.g;
                    retro[i].forEach(function(e) {
                        var parts = e.key.split('.'), f = parts[0], leaf = parts[parts.length - 1];
                        if (e.delta > 0 && parts.length === 2 && LAB[f] && LAB[f][leaf]) finalG = LAB[f][leaf];
                    });
                    var flags = {};
                    self.FLAG_KEYS.forEach(function(k) { if (k in a) flags[k] = a[k]; });
                    var act = {
                        index: i, team: a.team, player: a.player, role: a.role || null, type: a.type,
                        subtype: a.attackType || a.passType || null, result: a.result || null,
                        grade: finalG, grade_family: gr.fam,
                        grade_before_relance_downgrade: retro[i].length ? gr.g : null,
                        quality: a.quality || null, defenseQuality: a.defenseQuality || null,
                        startPos: a.startPos || null, endPos: a.endPos || null,
                        flags: flags, stats_increments: gr.keys
                    };
                    if (a.type === 'pass') {
                        var c = own[i].map(function(e) { return e.key.split('.'); }).filter(function(x) { return x.length === 4; })[0];
                        if (c) act.pass_context = { playerType: c[1], context: c[2] };
                    }
                    return act;
                });
                var nh = p.homeScore, na = p.awayScore;
                var winner = nh > hs ? 'home' : na > as ? 'away' : null;
                var ts = p.timestamp;
                var pt = {
                    set: s.setNumber, point_index: pi,
                    score_before: { home: hs, away: as }, score_after: { home: nh, away: na },
                    servingTeam: p.servingTeam, server: p.server, pointWinner: winner,
                    timestamp_ms: ts || null, timestamp_paris: ts ? self._paris(ts) : null,
                    seconds_since_previous_point: (ts && prevTs) ? Math.round((ts - prevTs) / 100) / 10 : null,
                    actions: actions
                };
                if (winner === null) pt.warning = 'score inchangé';
                hs = nh; as = na; prevTs = ts || prevTs;
                return pt;
            });
            return { set: s.setNumber, points: points };
        });
        var total = verification.reduce(function(n, v) { return n + v.ecarts; }, 0);
        return {
            source: {
                firestore_project: 'fsgt-stats', document: 'matches/' + id,
                read_at_utc: new Date().toISOString(),
                grades: 'notes calculées en rejouant updateStatsFromRally() de match-live.html action par action',
                verification: total === 0 ? 'total rejoué identique à set.stats sur tous les sets' : total + ' écart(s) avec set.stats (voir verification_par_set)'
            },
            verification_par_set: verification,
            sets: sets
        };
    }
};
