/**
 * calendrier.js — Calendrier de Jen et ses Saints (page publique calendrier.html)
 *
 * Réunit sur une seule liste, par mois :
 *   - les matchs de championnat (Standing/data/<CHAMP_SLUG>.json, équipe TEAM_KEY)
 *   - les matchs de Coupe Ginette (Standing/data/ginette.json)
 *   - les semaines de Ginette dont le match n'est pas encore connu (GINETTE_WEEKS)
 *   - les entraînements (TRAININGS)
 * Même visuel que le calendrier déplié du Classement (Standing/app.js buildTeamCalendar).
 */

// ===== À mettre à jour à chaque saison =====
var CHAMP_SLUG = 'ultimate';
var TEAM_KEY = 'jen';
var TEAM_NAME = 'Jen et ses Saints';

// Semaines de Coupe Ginette (lundi de la semaine). `rounds` = noms des tours dans ginette.json :
// si un match de Jen existe déjà pour l'un d'eux, la ligne « semaine » est remplacée par le match.
var GINETTE_WEEKS = [
    { monday: '16/11/2026', label: 'Tour 1', rounds: ['Tour 1'] },
    { monday: '14/12/2026', label: 'Tour 2', rounds: ['Tour 2'] },
    { monday: '01/02/2027', label: '1/8ème de finale', rounds: ['1/8 Principale', '1/8 Consolante'] },
    { monday: '22/03/2027', label: 'Quarts de finale', rounds: ['1/4 Principale', '1/4 Consolante'] },
    { monday: '03/05/2027', label: 'Demi-finales', rounds: ['1/2 Principale', '1/2 Consolante'] },
    { monday: '21/06/2027', label: 'Finales', rounds: ['Finale Principale', 'Finale Consolante'] }
];

// Entraînements : créneaux hebdomadaires (day : 0 = dimanche … 6 = samedi), entre `from` et `to`,
// sauf les jours fériés (automatique) et les périodes `skip` (vacances…). `extra` = séances ponctuelles, `cancel` = séances annulées.
var GYM_CERDAN = { name: 'Gymnase Cerdan', color: 'var(--gym-cerdan)', maps: 'https://www.google.com/maps/place//data=!4m2!3m1!1s0x47e613454af30ed9:0xe97264987dbd9e4f' };
var GYM_PALLUD = { name: 'Gymnase René Pallud', color: 'var(--training-tx)', maps: 'https://www.google.com/maps/place//data=!4m2!3m1!1s0x47e6120c43676183:0x6109b4620025da87' };
var TRAININGS = {
    weekly: [
        { day: 5, time: '20:00', end: '22:00', gym: GYM_CERDAN },                       // vendredi
        { day: 0, time: '18:00', end: '20:00', gym: GYM_CERDAN },                       // dimanche
        { day: 4, time: '20:30', end: '22:30', gym: GYM_PALLUD, from: '11/01/2027' }     // jeudi, à partir du 11/01
    ],
    from: '19/12/2026',
    to: '05/07/2027',      // fin des entraînements : première semaine de juillet
    skip: [
        // { from: '19/12/2026', to: '03/01/2027', label: 'Vacances de Noël' }
    ],
    extra: [
        // { date: '12/01/2027', time: '20:30', end: '22:30', gym: GYM_CERDAN, note: '' }
    ],
    cancel: [
        // '05/01/2027'
    ]
};
// ============================================

var DAYS = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];
var MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août',
    'Septembre', 'Octobre', 'Novembre', 'Décembre'];
var FETCH_FRESH = { cache: 'no-cache' };
var DIV_COLORS = {
    ultimate: '#1a1a2e', elite: '#1a73e8', hard: '#ea4335', medium: '#fbbc04',
    easy: '#34a853', starter: '#9c27b0', or6x6: '#e91e63', argent: '#607d8b'
};

var EVENTS = [];
var FILTER = 'all';

function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}

function parseFrDate(d) {
    if (!d || d === 'N/C') return null;
    var p = String(d).split('/');
    if (p.length !== 3) return null;
    return new Date(+p[2], p[1] - 1, +p[0]);
}

function mondayOf(d) { var m = new Date(d); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m; }
function dayKey(d) { return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate(); }
function ddmm(d) { return String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0'); }
function timeMin(t) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(t || '');
    return m ? (+m[1]) * 60 + (+m[2]) : 0;
}

function initials(name) {
    var w = String(name).replace(/[^A-Za-zÀ-ÿ0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
    if (!w.length) return '?';
    if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
    return (w[0][0] + w[1][0]).toUpperCase();
}

async function fetchJson(path) {
    var r = await fetch(path, FETCH_FRESH);
    if (!r.ok) throw new Error(path + ' : HTTP ' + r.status);
    return r.json();
}

// ---------- Construction des événements ----------

function champEvents(data) {
    var out = [];
    function add(m, played) {
        if (m.home !== TEAM_KEY && m.away !== TEAM_KEY) return;
        var isHome = m.home === TEAM_KEY;
        var oppKey = isHome ? m.away : m.home;
        var opp = data.teams[oppKey] || { name: oppKey, short: '?', color: '#999' };
        var ev = {
            type: 'match', comp: 'champ', date: parseFrDate(m.date), time: m.time, isHome: isHome,
            opp: { name: opp.name, short: opp.short, color: opp.color }, status: m.status || ''
        };
        if (played) {
            ev.played = true;
            ev.own = isHome ? m.scoreHome : m.scoreAway;
            ev.other = isHome ? m.scoreAway : m.scoreHome;
            ev.won = isHome ? !!m.homeWin : !m.homeWin;
            ev.forfeit = m.forfeit != null ? !!m.forfeit : (Array.isArray(m.total) && Math.min(m.total[0], m.total[1]) === 0 && Math.max(m.total[0], m.total[1]) > 0);
            if (Array.isArray(m.sets)) ev.sets = m.sets.map(function(s) { return isHome ? s : [s[1], s[0]]; });
        } else if (String(m.status).indexOf('Report') !== -1) {
            ev.postponed = true;
        }
        out.push(ev);
    }
    data.matchesPlayed.forEach(function(m) { add(m, true); });
    data.matchesUpcoming.forEach(function(m) { add(m, false); });
    return out;
}

function ginetteEvents(g, teamInfo) {
    var out = [];
    var roundsWithMatch = {};
    (g.matches || []).forEach(function(m) {
        if (m.home !== TEAM_NAME && m.away !== TEAM_NAME) return;
        roundsWithMatch[m.round] = true;
        var isHome = m.home === TEAM_NAME;
        var oppName = isHome ? m.away : m.home;
        var oppDiv = isHome ? m.awayDivision : m.homeDivision;
        var info = teamInfo[oppName] || {};
        var played = m.winner != null && m.homeSets != null && m.awaySets != null && m.upcoming !== true;
        var ev = {
            type: 'match', comp: 'ginette', date: parseFrDate(m.date), time: m.time, isHome: isHome,
            opp: { name: oppName, short: info.short || initials(oppName), color: info.color || DIV_COLORS[oppDiv] || '#999', division: oppDiv },
            status: String(m.round || '').replace(/^1\/8\b/, '1/8ème'), place: m.venue
        };
        if (played) {
            ev.played = true;
            ev.own = isHome ? m.homeSets : m.awaySets;
            ev.other = isHome ? m.awaySets : m.homeSets;
            ev.won = m.winner === TEAM_NAME;
            ev.forfeit = !!m.forfeit;
            if (!m.forfeit && m.homeScores) {
                ev.sets = m.homeScores.map(function(h, i) {
                    var a = m.awayScores[i];
                    return isHome ? [h, a] : [a, h];
                });
            }
        }
        out.push(ev);
    });
    GINETTE_WEEKS.forEach(function(w) {
        if (w.rounds.some(function(r) { return roundsWithMatch[r]; })) return;
        out.push({ type: 'ginette-week', comp: 'ginette', date: parseFrDate(w.monday), label: w.label });
    });
    return out;
}

// Jours fériés en France (fixes + liés à Pâques), calculés pour toute année
function easterSunday(y) {
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4,
        f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30,
        i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
        month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(y, month - 1, day);
}
var HOLIDAY_CACHE = {};
function isHoliday(d) {
    var y = d.getFullYear();
    if (!HOLIDAY_CACHE[y]) {
        var set = {};
        [[1, 1], [5, 1], [5, 8], [7, 14], [8, 15], [11, 1], [11, 11], [12, 25]].forEach(function(md) {
            set[dayKey(new Date(y, md[0] - 1, md[1]))] = true;
        });
        var easter = easterSunday(y);
        // Dimanche + lundi de Pâques, Ascension (+39), dimanche + lundi de Pentecôte (+49, +50)
        [0, 1, 39, 49, 50].forEach(function(n) {
            var x = new Date(easter); x.setDate(x.getDate() + n); set[dayKey(x)] = true;
        });
        HOLIDAY_CACHE[y] = set;
    }
    return !!HOLIDAY_CACHE[y][dayKey(d)];
}

function inSkip(d) {
    return TRAININGS.skip.some(function(s) {
        var a = parseFrDate(s.from), b = parseFrDate(s.to);
        return a && b && d >= a && d <= b;
    });
}

function trainingEvents() {
    var out = [];
    var from = parseFrDate(TRAININGS.from), to = parseFrDate(TRAININGS.to);
    var cancelled = {};
    TRAININGS.cancel.forEach(function(c) { var d = parseFrDate(c); if (d) cancelled[dayKey(d)] = true; });
    if (from && to) {
        TRAININGS.weekly.forEach(function(slot) {
            var d = parseFrDate(slot.from) || from;
            if (d < from) d = from;
            d = new Date(d);
            d.setDate(d.getDate() + ((slot.day - d.getDay() + 7) % 7));
            for (; d <= to; d.setDate(d.getDate() + 7)) {
                if (inSkip(d) || isHoliday(d) || cancelled[dayKey(d)]) continue;
                out.push({ type: 'training', date: new Date(d), time: slot.time, end: slot.end, gym: slot.gym });
            }
        });
    }
    TRAININGS.extra.forEach(function(x) {
        var d = parseFrDate(x.date);
        if (d) out.push({ type: 'training', date: d, time: x.time, end: x.end, gym: x.gym, note: x.note });
    });
    return out;
}

// Logos des adversaires de Ginette : pris dans les JSON de leur championnat
async function loadTeamInfo(g) {
    var slugs = {};
    (g.matches || []).forEach(function(m) {
        if (m.home === TEAM_NAME) slugs[m.awayDivision] = true;
        if (m.away === TEAM_NAME) slugs[m.homeDivision] = true;
    });
    var info = {};
    await Promise.all(Object.keys(slugs).filter(Boolean).map(async function(slug) {
        try {
            var d = await fetchJson('Standing/data/' + slug + '.json');
            Object.keys(d.teams || {}).forEach(function(k) {
                var t = d.teams[k];
                if (t && t.name && !info[t.name]) info[t.name] = { short: t.short, color: t.color };
            });
        } catch (e) { /* initiales + couleur de division */ }
    }));
    return info;
}

// ---------- Rendu ----------

function isMatchType(e) { return e.type === 'match'; }
function passesFilter(e) {
    if (FILTER === 'all') return true;
    if (FILTER === 'champ') return e.type === 'match' && e.comp === 'champ';
    if (FILTER === 'ginette') return e.comp === 'ginette';
    if (FILTER === 'training') return e.type === 'training';
    return true;
}

function logo(short, color) {
    return '<span class="team-logo" style="background:' + esc(color) + '">' + esc(short) + '</span>';
}

function rowHtml(e, isNext, today) {
    var cls = 'cal-row cal-' + e.type + (e.comp === 'ginette' ? ' cal-ginette' : '');
    var dateHtml = e.date
        ? '<span class="cal-day">' + DAYS[e.date.getDay()] + '</span> ' + ddmm(e.date)
        : 'N/C';
    var venue = '', opp = '', result = '<span class="cal-vs">–</span>', sets = '', status = '';

    if (e.type === 'match') {
        venue = '<span class="cal-venue' + (e.isHome ? ' home' : '') + '" title="' + (e.isHome ? 'Domicile' : 'Extérieur') + '">' + (e.isHome ? 'D' : 'E') + '</span>';
        opp = logo(e.opp.short, e.opp.color) + '<span class="team-name">' + esc(e.opp.name) + '</span>';
        if (e.played) {
            var f = e.forfeit ? (e.won ? 'form-forfeit-win' : 'form-forfeit-loss')
                : (e.won ? 'form-win' : (e.other - e.own <= 1 ? 'form-close' : 'form-loss'));
            result = '<span class="form-item form-item-sm ' + f + '"></span>' + (e.forfeit
                ? '<span class="cal-score cal-forfeit ' + (e.won ? 'winner' : 'forfeit-loser') + '">Forfait</span>'
                : '<span class="cal-score ' + (e.won ? 'winner' : 'loser') + '">' + e.own + '<span class="separator">-</span>' + e.other + '</span>');
            if (e.sets) {
                sets = e.sets.map(function(s) {
                    return '<span class="cal-set' + (s[0] > s[1] ? ' cal-set-won' : '') + '">' + s[0] + '-' + s[1] + '</span>';
                }).join('');
            }
            cls += ' cal-played';
            status = '<span class="status-played">' + esc(e.comp === 'ginette' ? e.status : (e.status || 'Terminé')) + '</span>';
        } else if (e.postponed) {
            cls += ' cal-postponed';
            status = '<span class="status-postponed">' + esc(e.status) + '</span>';
        } else {
            status = '<span class="status-upcoming">' + esc(e.status) + '</span>';
        }
    } else if (e.type === 'ginette-week') {
        dateHtml = '<span class="cal-day">Sem.</span> ' + ddmm(e.date);
        venue = '<span class="cal-venue cal-venue-cup" title="Coupe Ginette">🏆</span>';
        var end = new Date(e.date); end.setDate(end.getDate() + 6);
        opp = '<span class="team-name">Coupe Ginette · ' + esc(e.label) + '</span>' +
            (end < today ? '' : '<span class="cal-note">tirage à venir</span>');
        status = '<span class="status-ginette">Ginette</span>';
    } else {
        venue = '<span class="cal-venue cal-venue-training" title="Entraînement">🏐</span>';
        var gymColor = e.gym && e.gym.color ? ' style="color:' + esc(e.gym.color) + '"' : '';
        opp = '<span class="team-name"' + gymColor + '>Entraînement</span>' +
            (e.gym ? (e.gym.maps
                ? '<a class="cal-place" href="' + esc(e.gym.maps) + '" target="_blank" rel="noopener" title="' + esc(e.gym.name) + ' : ouvrir dans Google Maps">📍 <span class="cal-place-name">' + esc(e.gym.name) + '</span></a>'
                : '<span class="cal-place">📍 <span class="cal-place-name">' + esc(e.gym.name) + '</span></span>') : '');
        if (e.note) opp += '<span class="cal-note">' + esc(e.note) + '</span>';
        status = '<span class="status-training"' + gymColor + '>Entraînement</span>';
    }
    if (e.date && e.date < today && !e.played) cls += ' cal-past';
    if (isNext) cls += ' cal-next';

    return '<div class="' + cls + '"' + (isNext ? ' id="cal-next"' : '') + '>' +
        '<span class="cal-date">' + dateHtml + (e.time ? '<span class="cal-time">' + esc(e.time) + (e.end ? '–' + esc(e.end) : '') + '</span>' : '') + '</span>' +
        venue +
        '<span class="cal-opp">' + opp + '</span>' +
        '<span class="cal-result">' + result + '</span>' +
        '<span class="cal-sets">' + sets + '</span>' +
        '<span class="cal-status">' + status + '</span>' +
    '</div>';
}

function render() {
    var root = document.getElementById('calendar');
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var list = EVENTS.filter(passesFilter);

    // Prochain événement : premier non joué, non reporté, à partir d'aujourd'hui
    var nextIdx = -1;
    for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (!e.date || e.played || e.postponed) continue;
        var end = new Date(e.date);
        if (e.type === 'ginette-week') end.setDate(end.getDate() + 6);
        if (end >= today) { nextIdx = i; break; }
    }

    var matches = EVENTS.filter(isMatchType);
    var nPlayed = matches.filter(function(e) { return e.played; }).length;
    var nTrain = EVENTS.filter(function(e) { return e.type === 'training'; }).length;
    document.getElementById('cal-counts').textContent =
        matches.length + ' matchs · ' + nPlayed + ' joués · ' + (matches.length - nPlayed) + ' à venir' +
        (nTrain ? ' · ' + nTrain + ' entraînements' : '');

    if (!list.length) {
        root.innerHTML = '<div class="cal-empty">' + (FILTER === 'training'
            ? 'Les créneaux d\'entraînement ne sont pas encore renseignés.'
            : 'Rien au calendrier.') + '</div>';
        return;
    }

    // Groupes par mois, puis par semaine (lundi → dimanche). Une semaine à cheval sur deux mois
    // reste entière, dans le mois de son premier événement.
    var groups = [];
    var cur = null, week = null;
    list.forEach(function(e, idx) {
        var wk = e.date ? dayKey(mondayOf(e.date)) : Infinity;
        if (!week || week.k !== wk) {
            var mk = e.date ? e.date.getFullYear() * 12 + e.date.getMonth() : Infinity;
            if (!cur || cur.k !== mk) {
                cur = { k: mk, title: e.date ? MONTHS[e.date.getMonth()] + ' ' + e.date.getFullYear() : 'Date à fixer', weeks: [], n: 0 };
                groups.push(cur);
            }
            week = { k: wk, rows: [] };
            cur.weeks.push(week);
        }
        week.rows.push(rowHtml(e, idx === nextIdx, today));
        cur.n++;
    });

    // Deux colonnes sur grand écran : coupure au mois le plus proche de la moitié
    var total = list.length + groups.length;
    var acc = 0, cut = groups.length;
    for (var gi = 0; gi < groups.length; gi++) {
        acc += groups[gi].n + 1;
        if (acc >= total / 2) { cut = gi + 1; break; }
    }
    function col(gs) {
        return '<div class="cal-col">' + gs.map(function(g) {
            return '<div class="cal-month">' + esc(g.title) + '</div>' + g.weeks.map(function(w) {
                return '<div class="cal-week">' + w.rows.join('') + '</div>';
            }).join('');
        }).join('') + '</div>';
    }
    root.innerHTML = '<div class="cal-grid">' + col(groups.slice(0, cut)) + col(groups.slice(cut)) + '</div>';
}

function setFilter(f, btn) {
    FILTER = f;
    document.querySelectorAll('.cal-filter').forEach(function(b) { b.classList.toggle('active', b === btn); });
    render();
}

function scrollToNext() {
    var el = document.getElementById('cal-next');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' });
}

document.addEventListener('DOMContentLoaded', async function() {
    var root = document.getElementById('calendar');
    try {
        var res = await Promise.all([
            fetchJson('Standing/data/' + CHAMP_SLUG + '.json'),
            fetchJson('Standing/data/ginette.json').catch(function() { return { matches: [] }; })
        ]);
        var champ = res[0], ginette = res[1];
        var teamInfo = await loadTeamInfo(ginette);
        var matchEvents = champEvents(champ).concat(ginetteEvents(ginette, teamInfo));
        // Pas d'entraînement affiché un jour de match (non reporté)
        var matchDays = {};
        matchEvents.forEach(function(e) { if (e.type === 'match' && e.date && !e.postponed) matchDays[dayKey(e.date)] = true; });
        var trainings = trainingEvents().filter(function(e) { return !matchDays[dayKey(e.date)]; });
        EVENTS = matchEvents.concat(trainings);
        EVENTS.forEach(function(e, i) { e.order = i; });
        EVENTS.sort(function(a, b) {
            if (!a.date && !b.date) return a.order - b.order;
            if (!a.date) return 1;
            if (!b.date) return -1;
            // Semaine de Ginette avant les événements de son lundi
            return (a.date - b.date) || ((a.type === 'ginette-week' ? -1 : 0) - (b.type === 'ginette-week' ? -1 : 0)) ||
                (timeMin(a.time) - timeMin(b.time)) || (a.order - b.order);
        });
        if (!TRAININGS.weekly.length && !TRAININGS.extra.length) {
            var b = document.querySelector('.cal-filter[data-filter="training"]');
            if (b) b.style.display = 'none';
        }
        render();
        scrollToNext();
    } catch (err) {
        root.innerHTML = '<div class="cal-empty">Calendrier indisponible (' + esc(err.message) + ').</div>';
    }
});
