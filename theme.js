/**
 * Mode clair / sombre. Chargé dans le <head>, avant l'affichage : la page n'apparaît jamais dans la mauvaise couleur.
 * Le choix reste dans ce navigateur (localStorage, rien n'est envoyé). Sans choix : réglage clair/sombre de l'appareil.
 * Couleurs : base.css. Bouton : <div class="theme-toggle"> dans l'en-tête de chaque page.
 */
const Theme = {
    KEY: 'theme',
    VERSION: new URL(document.currentScript.src).searchParams.get('v'), // celle du ?v= de la page : rien d'autre à changer à chaque version
    _system: window.matchMedia('(prefers-color-scheme: dark)'),

    get isDark() { return document.documentElement.dataset.theme === 'dark'; },

    _saved() {
        try { return localStorage.getItem(this.KEY); } catch (e) { return null; }
    },

    /** Applique le choix enregistré, sinon le réglage de l'appareil */
    apply(theme = this._saved() || (this._system.matches ? 'dark' : 'light')) {
        const changed = document.documentElement.dataset.theme !== theme;
        document.documentElement.dataset.theme = theme;
        this._syncButtons();
        if (changed) window.dispatchEvent(new Event('themechange')); // les graphiques dessinés se refont
    },

    choose(theme) {
        try { localStorage.setItem(this.KEY, theme); } catch (e) { /* navigation privée : valable pour cette page */ }
        this.apply(theme);
    },

    _syncButtons() {
        document.querySelectorAll('.theme-toggle button').forEach(b => {
            b.setAttribute('aria-pressed', String((b.dataset.theme === 'dark') === this.isDark));
        });
    },

    /** Valeur actuelle d'une couleur de base.css, pour les dessins sur <canvas> */
    css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); },

    /** Couleur d'une équipe ou d'un joueur (#rrggbb), éclaircie en mode sombre si elle se perd dans le fond */
    color(hex) {
        if (!this.isDark || !/^#[0-9a-f]{6}$/i.test(hex)) return hex;
        const light = rgb => rgb.map(v => v / 255).map(v => v <= 0.04 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        let rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
        if (Math.max(...rgb) < 48) return '#f1f1f1'; // le noir devient blanc : ne se confond pas avec un gris
        while (light(rgb) < 0.26) rgb = rgb.map(v => Math.ceil(v + (255 - v) * 0.08)); // contraste de 5,5, comme YouTube Studio
        return '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('');
    }
};

Theme.apply();
Theme._system.addEventListener?.('change', () => Theme.apply());
window.addEventListener('storage', e => { if (e.key === Theme.KEY) Theme.apply(); }); // autre onglet
document.addEventListener('DOMContentLoaded', () => {
    Theme._syncButtons();
    document.querySelectorAll('.app-version').forEach(el => { el.textContent = ' - v' + Theme.VERSION; }); // pied de page
    document.addEventListener('click', e => {
        const button = e.target.closest('.theme-toggle button');
        if (!button) return;
        if (e.detail) button.blur(); // clic à la souris : pas de contour de sélection qui reste
        if ((button.dataset.theme === 'dark') !== Theme.isDark) Theme.choose(button.dataset.theme);
    });
});
