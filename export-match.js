/**
 * V30.19 : export-match.html?id=<id> — télécharge le JSON complet d'un match (admin en local).
 * Lecture seule : relit le document dans Firestore (serveur), ajoute la vraie date et les notes par
 * action (match-export.js), puis télécharge le fichier. Rien n'est écrit, ni dans Firestore ni ailleurs.
 */
(function() {
    'use strict';
    var etat = document.getElementById('etat');
    function dire(txt, cls) { etat.textContent = txt; etat.className = cls || ''; }

    if (!EXPORT_LOCAL) return;
    var id = new URLSearchParams(location.search).get('id');
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) { dire('Identifiant de match manquant ou invalide.', 'ko'); return; }
    if (typeof firebaseSdkLoaded === 'undefined' || !firebaseSdkLoaded) { dire('Firebase injoignable (hors connexion ?).', 'ko'); return; }

    function chargerScript(src) {
        return new Promise(function(resolve, reject) {
            var el = document.createElement('script');
            el.src = src;
            el.onload = resolve;
            el.onerror = function() { reject(new Error(src + ' introuvable')); };
            document.head.appendChild(el);
        });
    }

    function telecharger(out, opponent) {
        var slug = (opponent || 'adversaire').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
        var nom = 'match_' + (out.date || 'sans-date') + '_' + slug + '_' + id + '.json';
        var url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }));
        var a = document.createElement('a');
        a.href = url;
        a.download = nom;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
        return nom;
    }

    dire('Vérification de la connexion admin…');
    var fini = false;
    auth.onAuthStateChanged(async function(user) {
        if (fini) return;
        fini = true;
        if (typeof ADMIN_UID === 'undefined' || !user || user.uid !== ADMIN_UID) {
            dire('Réservé à l\'admin : connecte-toi sur la page Historique, puis relance le téléchargement.', 'ko');
            return;
        }
        try {
            dire('Lecture du match dans Firestore…');
            var doc = await db.collection('matches').doc(id).get({ source: 'server' });
            if (!doc.exists) { dire('Match introuvable dans Firestore : ' + id, 'ko'); return; }
            var data = doc.data();
            if (data.syncedAt && data.syncedAt.toMillis) data.syncedAt = data.syncedAt.toMillis();

            dire('Calcul de la date réelle et des notes par action…');
            await chargerScript('match-export.js?v=30.19');
            var out = await MatchExport.build(id, data);
            var nom = telecharger(out, data.opponent);

            var ev = out.exportVideo || {};
            var lignes = ['Téléchargé : ' + nom, 'Date : ' + out.date + ' (' + out.dateSource + ')'];
            if (ev.erreur) lignes.push('Notes par action : ' + ev.erreur);
            else if (ev.source) lignes.push('Vérification : ' + ev.source.verification);
            dire(lignes.join('\n'), ev.erreur ? 'ko' : 'ok');
        } catch (err) {
            console.error('[Export]', err);
            dire('Export impossible : ' + err.message, 'ko');
        }
    });
})();
