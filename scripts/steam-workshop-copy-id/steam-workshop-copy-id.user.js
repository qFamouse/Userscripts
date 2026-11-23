// ==UserScript==
// @name           Steam Workshop Copy ID
// @namespace      https://github.com/qFamouse/
// @version        2.3
// @description    Copy Steam Workshop item IDs: one-click chip on every card, multi-select with a floating panel (kept between pages), custom separator, collections support (copy IDs of all mods inside a collection), collapsible panel (remembers its state), auto mode that selects every item and flips through pages
// @description:ru Копирование ID предметов Мастерской Steam: чип на каждой карточке, множественный выбор с плавающей панелью (сохраняется между страницами), выбор разделителя, поддержка коллекций (ID всех модов внутри коллекции), сворачиваемая панель (состояние запоминается), авторежим: выбрать все моды и листать страницы
// @author         Famouse
// @license        MIT
// @match          https://steamcommunity.com/app/*/workshop/*
// @match          https://steamcommunity.com/workshop/browse/*
// @match          https://steamcommunity.com/sharedfiles/filedetails/*
// @icon           https://www.google.com/s2/favicons?sz=64&domain=steamcommunity.com
// @grant          none
// @homepageURL    https://github.com/qFamouse/Userscripts/tree/master/scripts/steam-workshop-copy-id
// @supportURL     https://github.com/qFamouse/Userscripts/issues
// @updateURL      https://raw.githubusercontent.com/qFamouse/Userscripts/refs/heads/master/scripts/steam-workshop-copy-id/steam-workshop-copy-id.user.js
// @downloadURL    https://raw.githubusercontent.com/qFamouse/Userscripts/refs/heads/master/scripts/steam-workshop-copy-id/steam-workshop-copy-id.user.js
// ==/UserScript==

(function () {
    'use strict';

    const STORE_KEY = 'swci:selection';
    const FORMAT_KEY = 'swci:format';
    const OPEN_KEY = 'swci:open';             // развёрнута ли панель
    const AUTO_KEY = 'swci:auto';             // состояние автосбора (sessionStorage — живёт в пределах вкладки)
    const AUTO_LIMIT_KEY = 'swci:autoLimit';  // сколько страниц обходит автосбор (0 — до последней)
    const COLLECTIONS_KEY = 'swci:collections'; // кэш: id коллекции -> { t, ids }
    const COLLECTIONS_TTL = 6 * 60 * 60 * 1000;  // 6 часов
    const COLLECTIONS_MAX = 80;                  // сколько коллекций держим в кэше
    const FETCH_CONCURRENCY = 3;
    const AUTO_DELAY = 1200;                  // пауза перед переходом на следующую страницу, мс
    const AUTO_DEFAULT_LIMIT = 0;
    const LAUNCHER_SIDE = 'right';            // с какого края экрана кружок свёрнутой панели: 'left' или 'right'
    const AUTO_STALE = 2 * 60 * 1000;         // «забытый» авторежим (например, восстановленная вкладка) не возобновляем
    const ID_RE = /[?&]id=(\d+)/;

    const FORMATS = {
        lines: { label: 'Строки',  sep: '\n' },
        comma: { label: 'Запятая', sep: ', ' },
        space: { label: 'Пробел',  sep: ' ' },
    };

    const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="5.5" y="5.5" width="8" height="8" rx="1.2"/><path d="M10.5 3.5v-.3A1.2 1.2 0 0 0 9.3 2H3.7A1.2 1.2 0 0 0 2.5 3.2v5.6A1.2 1.2 0 0 0 3.7 10h.3"/></svg>';
    const ICON_CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.2 8.6l3.1 3.1 6.5-7"/></svg>';
    const ICON_LIST = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.5 4h.01M2.5 8h.01M2.5 12h.01"/></svg>';
    const ICON_CHEVRON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6l4.5 4.5L12.5 6"/></svg>';
    const ICON_AUTO = '<svg viewBox="0 0 16 16" fill="currentColor"><path d="M2.5 3.2v9.6L8 8zM8 3.2v9.6L13.5 8z"/></svg>';
    const ICON_STOP = '<svg viewBox="0 0 16 16" fill="currentColor"><rect x="3.5" y="3.5" width="9" height="9" rx="1.5"/></svg>';

    // ─── Состояние (хранится в localStorage, синхронизируется между вкладками) ─
    // В выборе лежат токены: "123" — обычный предмет, "c123" — коллекция.
    // Коллекция разворачивается в ID её модов только при копировании/подсчёте,
    // поэтому пересечения между коллекциями дедуплицируются автоматически.

    function loadSelection() {
        try {
            const arr = JSON.parse(localStorage.getItem(STORE_KEY));
            return Array.isArray(arr) ? arr.filter(x => /^c?\d+$/.test(x)) : [];
        } catch { return []; }
    }

    function loadFormat() {
        try {
            const f = localStorage.getItem(FORMAT_KEY);
            return FORMATS[f] ? f : 'lines';
        } catch { return 'lines'; }
    }

    function loadOpen() {
        try { return localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
    }

    function loadAutoLimit() {
        try {
            const n = parseInt(localStorage.getItem(AUTO_LIMIT_KEY), 10);
            return Number.isFinite(n) && n >= 0 ? n : AUTO_DEFAULT_LIMIT;
        } catch { return AUTO_DEFAULT_LIMIT; }
    }

    // Автосбор хранится в sessionStorage: привязан к вкладке и переживает переходы между страницами
    function loadAuto() {
        try {
            const a = JSON.parse(sessionStorage.getItem(AUTO_KEY));
            if (!a || typeof a.pages !== 'number' || Date.now() - a.ts > AUTO_STALE) return null;
            return a;
        } catch { return null; }
    }

    function saveAuto() {
        try {
            if (auto) {
                auto.ts = Date.now();
                sessionStorage.setItem(AUTO_KEY, JSON.stringify(auto));
            } else {
                sessionStorage.removeItem(AUTO_KEY);
            }
        } catch { /* не критично */ }
    }

    function loadCollectionsCache() {
        try {
            const raw = JSON.parse(localStorage.getItem(COLLECTIONS_KEY)) || {};
            const now = Date.now();
            const fresh = {};
            for (const [id, v] of Object.entries(raw)) {
                if (/^\d+$/.test(id) && v && Array.isArray(v.ids) && now - v.t < COLLECTIONS_TTL) fresh[id] = v;
            }
            return fresh;
        } catch { return {}; }
    }

    let selected = new Set(loadSelection());
    let format = loadFormat();
    let panelOpen = loadOpen();          // панель развёрнута? по умолчанию свёрнута
    let autoLimit = loadAutoLimit();     // сколько страниц обходит автосбор (0 — до последней)
    let auto = loadAuto();               // состояние автосбора: { pages, sig, ts } или null
    let autoNote = null;                 // итог последнего прогона: { text, fail }
    let autoRunning = false;
    let lastIndex = -1; // для выбора диапазона по Shift
    let colCache = loadCollectionsCache();
    const inflight = new Map(); // id коллекции -> Promise
    const failed = new Set();   // коллекции, которые не удалось загрузить

    function persist() {
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify([...selected]));
            localStorage.setItem(FORMAT_KEY, format);
            localStorage.setItem(OPEN_KEY, panelOpen ? '1' : '0');
        } catch { /* хранилище недоступно — работаем без сохранения */ }
    }

    function persistCollections() {
        try {
            const entries = Object.entries(colCache).sort((a, b) => b[1].t - a[1].t).slice(0, COLLECTIONS_MAX);
            colCache = Object.fromEntries(entries);
            localStorage.setItem(COLLECTIONS_KEY, JSON.stringify(colCache));
        } catch { /* не критично — кэш останется в памяти */ }
    }

    // ─── Стили ────────────────────────────────────────────────────────────────
    // Классы карточек в новом интерфейсе Steam хешированные и меняются между
    // билдами, поэтому карточка определяется по структуре: ближайший предок,
    // в котором есть и ссылка-картинка, и ссылка-заголовок на один и тот же ID.

    const style = document.createElement('style');
    style.textContent = `
        .swci-card { position: relative; }
        .swci-card.swci-selected { outline: 2px solid #67c1f5; outline-offset: -2px; }

        .swci-check {
            position: absolute; top: 8px; left: 8px; z-index: 5;
            display: flex; align-items: center; justify-content: center;
            width: 24px; height: 24px; padding: 0;
            border: 1px solid rgba(255,255,255,.45); border-radius: 4px;
            background: rgba(23,26,33,.72); color: transparent; cursor: pointer;
            opacity: 0; user-select: none;
            transition: opacity .12s, background .12s, border-color .12s;
        }
        .swci-check svg { width: 14px; height: 14px; }
        body.swci-has-selection .swci-check { opacity: .75; }
        .swci-card:hover .swci-check, body .swci-check.swci-on, .swci-check:focus-visible { opacity: 1; }
        .swci-check:hover { border-color: #67c1f5; }
        .swci-check.swci-on {
            color: #fff; border-color: #67c1f5;
            background: linear-gradient(to right, #47bfff 5%, #1a44c2 60%);
        }

        .swci-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 6px 0 2px; }

        .swci-id, .swci-btn {
            display: inline-flex; align-items: center; gap: 6px;
            padding: 0 10px; border: 0; border-radius: 2px; cursor: pointer;
            font: 12px "Motiva Sans", Arial, Helvetica, sans-serif;
            font-variant-numeric: tabular-nums; white-space: nowrap;
            color: #67c1f5; background: rgba(103,193,245,.18);
            transition: color .15s, background .15s;
        }
        .swci-id { margin: 0; line-height: 22px; }
        .swci-btn { line-height: 28px; }
        .swci-id svg { width: 11px; height: 11px; opacity: .85; }
        .swci-id:hover:not([data-flash]), .swci-btn:hover:not(:disabled):not([data-flash]) {
            color: #fff; background: linear-gradient(to right, #47bfff 5%, #1a44c2 60%);
        }
        .swci-btn:disabled { opacity: .4; cursor: default; }
        .swci-id[data-flash="done"], .swci-btn[data-flash="done"] { color: #fff; background: #5ba32b; }
        .swci-id[data-flash="fail"], .swci-btn[data-flash="fail"] { color: #fff; background: #c33c3c; }
        .swci-id[data-flash="busy"], .swci-btn[data-flash="busy"] { color: #fff; background: rgba(103,193,245,.35); cursor: progress; }

        .swci-panel {
            position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
            z-index: 2147483000; box-sizing: border-box; max-width: calc(100vw - 24px);
            display: flex; flex-wrap: nowrap; align-items: center; justify-content: center; gap: 8px; white-space: nowrap;
            padding: 8px 10px; border: 1px solid rgba(103,193,245,.28); border-radius: 6px;
            background: rgba(23,26,33,.96); backdrop-filter: blur(6px);
            box-shadow: 0 6px 24px rgba(0,0,0,.55);
            color: #c6d4df; font: 13px "Motiva Sans", Arial, Helvetica, sans-serif;
        }
        .swci-panel [hidden] { display: none !important; }
        .swci-panel > * { flex: 0 0 auto; }
        .swci-auto > .swci-extra {
            position: absolute; left: 0; bottom: calc(100% + 16px); z-index: 1;
            margin: 0; padding: 4px 8px; border-radius: 4px;
            border: 1px solid rgba(103,193,245,.28); background: rgba(23,26,33,.98);
            box-shadow: 0 6px 24px rgba(0,0,0,.55);
        }
        .swci-auto > .swci-extra.swci-warn { border-color: rgba(224,136,79,.55); }
        @media (max-width: 1100px) { .swci-panel { flex-wrap: wrap; } }
        .swci-count { min-width: 84px; padding: 0 4px; white-space: nowrap; }
        .swci-count b { color: #67c1f5; font-size: 15px; }
        .swci-extra { margin-left: 4px; font-size: 12px; color: #8ba4b6; }
        .swci-extra.swci-warn { color: #e0884f; }
        .swci-div { width: 1px; align-self: stretch; background: rgba(255,255,255,.1); }
        .swci-ctx { display: flex; align-items: center; gap: 8px; }
        .swci-ctx .swci-id { line-height: 28px; }

        .swci-seg { display: inline-flex; overflow: hidden; border-radius: 2px; background: rgba(103,193,245,.12); }
        .swci-seg button {
            padding: 0 10px; border: 0; line-height: 28px; cursor: pointer;
            font: 12px "Motiva Sans", Arial, Helvetica, sans-serif;
            color: #8ba4b6; background: transparent; transition: color .15s, background .15s;
        }
        .swci-seg button:hover { color: #fff; }
        .swci-seg button.swci-active { color: #fff; background: rgba(103,193,245,.35); }

        .swci-primary { color: #fff; background: linear-gradient(to right, #47bfff 5%, #1a44c2 60%); }
        .swci-primary:hover:not(:disabled):not([data-flash]) { filter: brightness(1.15); }

        .swci-btn svg { width: 11px; height: 11px; }

        .swci-toggle {
            display: inline-flex; align-items: center; gap: 6px;
            padding: 0 8px; border: 0; border-radius: 2px; cursor: pointer;
            line-height: 28px; white-space: nowrap;
            font: 12px "Motiva Sans", Arial, Helvetica, sans-serif;
            color: #8ba4b6; background: transparent; transition: color .15s, background .15s;
        }
        .swci-toggle:hover { color: #fff; }
        .swci-toggle svg { width: 12px; height: 12px; transition: transform .15s; }
        .swci-badge {
            min-width: 18px; padding: 0 5px; box-sizing: border-box;
            font-size: 11px; font-weight: bold; line-height: 18px; text-align: center;
            border-radius: 9px; color: #171a21; background: #67c1f5;
        }
        .swci-panel.swci-collapsed {
            ${LAUNCHER_SIDE === 'left' ? 'left: 16px; right: auto;' : 'left: auto; right: 16px;'}
            bottom: 20px; transform: none;
            width: 44px; height: 44px; padding: 0; gap: 0;
            border-radius: 50%; opacity: .8; transition: opacity .15s;
        }
        .swci-panel.swci-collapsed:hover { opacity: 1; }
        .swci-panel.swci-collapsed .swci-toggle {
            position: relative; width: 100%; height: 100%; padding: 0; gap: 0;
            justify-content: center; border-radius: 50%;
        }
        .swci-panel.swci-collapsed > :not(.swci-toggle) { display: none !important; }
        .swci-panel.swci-collapsed .swci-toggle { color: #67c1f5; background: rgba(103,193,245,.18); }
        .swci-panel.swci-collapsed .swci-toggle:hover { color: #fff; background: linear-gradient(to right, #47bfff 5%, #1a44c2 60%); }
        .swci-panel.swci-collapsed .swci-toggle svg { width: 18px; height: 18px; }
        .swci-ico { display: inline-flex; }
        .swci-toggle .swci-ico-open { display: none; }
        .swci-panel.swci-collapsed .swci-toggle .swci-ico-open { display: inline-flex; }
        .swci-panel.swci-collapsed .swci-toggle .swci-ico-close,
        .swci-panel.swci-collapsed .swci-toggle .swci-label { display: none; }
        .swci-panel.swci-collapsed .swci-badge {
            position: absolute; top: -6px; right: -6px;
            box-shadow: 0 0 0 2px #171a21;
        }
        .swci-panel.swci-collapsed.swci-auto-on .swci-toggle::after {
            position: absolute; right: 6px; bottom: 6px;
        }
        .swci-panel.swci-auto-on .swci-toggle::after {
            content: ""; width: 7px; height: 7px; border-radius: 50%;
            background: #5ba32b; animation: swci-pulse 1.2s ease-in-out infinite;
        }
        @keyframes swci-pulse { 50% { opacity: .25; } }

        .swci-auto { position: relative; display: flex; align-items: center; gap: 8px; }
        .swci-i { display: inline-flex; }
        .swci-btn:not(.swci-stop) .swci-i-stop, .swci-btn.swci-stop .swci-i-play { display: none; }

        .swci-pop {
            position: absolute; left: 0; bottom: 100%; z-index: 2; padding-bottom: 12px;
            opacity: 0; visibility: hidden; transition: opacity .12s, visibility .12s;
        }
        .swci-auto > .swci-btn:hover + .swci-pop, .swci-auto > .swci-btn:focus-visible + .swci-pop,
        .swci-pop:hover, .swci-pop:focus-within { opacity: 1; visibility: visible; }
        .swci-pop-box {
            box-sizing: border-box; width: 240px; padding: 10px 12px;
            display: flex; flex-direction: column; gap: 8px;
            border: 1px solid rgba(103,193,245,.28); border-radius: 6px;
            background: rgba(23,26,33,.98); box-shadow: 0 6px 24px rgba(0,0,0,.55);
            white-space: normal;
        }
        .swci-pop-title { font-size: 13px; color: #fff; }
        .swci-pop-text { font-size: 12px; line-height: 1.4; color: #8ba4b6; }
        .swci-pop .swci-limit { gap: 6px; color: #c6d4df; }
        .swci-btn.swci-stop { color: #fff; background: #c33c3c; }
        .swci-btn.swci-stop:hover:not(:disabled) { color: #fff; background: #d95050; }
        .swci-limit { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: #8ba4b6; }
        .swci-limit input {
            width: 48px; box-sizing: border-box; padding: 0 4px;
            border: 1px solid rgba(103,193,245,.28); border-radius: 2px;
            font: 12px "Motiva Sans", Arial, Helvetica, sans-serif; line-height: 24px; text-align: center;
            color: #c6d4df; background: rgba(0,0,0,.35);
        }
        .swci-limit input:disabled { opacity: .4; }
    `;
    document.head.appendChild(style);

    // ─── Утилиты ──────────────────────────────────────────────────────────────

    const idOf = href => href.match(ID_RE)?.[1] ?? null;

    const onDetailsPage = () => location.pathname.includes('/sharedfiles/filedetails');
    const currentItemId = () => (onDetailsPage() ? idOf(location.search) : null);

    // Раздел «Коллекции» в браузере Мастерской: карточки — это коллекции, а не моды
    const onCollectionsList = () =>
        !onDetailsPage() && new URLSearchParams(location.search).get('section') === 'collections';

    async function copyToClipboard(text) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.cssText = 'position:fixed;left:-9999px;top:0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            if (!ok) throw new Error('copy failed');
        }
    }

    // Текст меняем только если он реально отличается — иначе MutationObserver зациклится
    function setLabel(btn, text) {
        if (btn.dataset.flash) return;
        const el = btn.querySelector('.swci-label');
        if (el && el.textContent !== text) el.textContent = text;
    }

    // ms = 0 — состояние «busy» без таймера, снимается следующим flash()
    function flash(btn, text, kind, ms = 1500) {
        const el = btn.querySelector('.swci-label');
        clearTimeout(btn._swciTimer);
        btn.dataset.flash = kind;
        el.textContent = text;
        if (ms > 0) {
            btn._swciTimer = setTimeout(() => {
                delete btn.dataset.flash;
                render();
            }, ms);
        }
    }

    async function copyWithFlash(btn, text, okText) {
        try {
            await copyToClipboard(text);
            flash(btn, okText, 'done');
        } catch (err) {
            flash(btn, 'Ошибка', 'fail');
            console.error('[SteamWorkshopCopyId]', err);
        }
    }

    // ─── Коллекции ────────────────────────────────────────────────────────────

    // Моды внутри коллекции: на странице коллекции каждый — блок .collectionItem
    // с id="sharedfile_<ID>" (запасной вариант — первая ссылка на предмет внутри)
    function parseCollectionItems(root) {
        const ids = [];
        root.querySelectorAll('.collectionItem').forEach(el => {
            const id = el.id?.match(/^sharedfile_(\d+)$/)?.[1]
                ?? idOf(el.querySelector('a[href*="filedetails/?id="]')?.getAttribute('href') ?? '');
            if (id) ids.push(id);
        });
        return [...new Set(ids)];
    }

    async function fetchCollectionMods(id) {
        const res = await fetch(new URL(`/sharedfiles/filedetails/?id=${id}`, location.href).href, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
        const ids = parseCollectionItems(doc);
        if (!ids.length) throw new Error('в коллекции не найдено ни одного предмета');
        return ids;
    }

    function getCollectionMods(id) {
        if (colCache[id]) return Promise.resolve(colCache[id].ids);
        if (!inflight.has(id)) {
            inflight.set(id, fetchCollectionMods(id)
                .then(ids => {
                    colCache[id] = { t: Date.now(), ids };
                    failed.delete(id);
                    persistCollections();
                    return ids;
                })
                .catch(err => {
                    failed.add(id);
                    console.error('[SteamWorkshopCopyId] коллекция', id, err);
                    throw err;
                })
                .finally(() => {
                    inflight.delete(id);
                    render();
                }));
        }
        return inflight.get(id);
    }

    // Загружает коллекции с ограничением параллелизма, возвращает число ошибок
    async function resolveCollections(ids) {
        const queue = [...ids];
        let errors = 0;
        const worker = async () => {
            while (queue.length) {
                try { await getCollectionMods(queue.shift()); } catch { errors++; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, queue.length) }, worker));
        return errors;
    }

    const collectionIdsInSelection = () =>
        [...selected].filter(t => t[0] === 'c').map(t => t.slice(1));

    // Фоново подгружаем выбранные коллекции, чтобы счётчик показывал реальное число модов
    function prefetchCollections() {
        const todo = collectionIdsInSelection().filter(id => !colCache[id] && !failed.has(id) && !inflight.has(id));
        if (todo.length) resolveCollections(todo);
    }

    // Выбор -> плоский список ID модов (порядок сохраняется, дубли убираются)
    function expandSelection() {
        const ids = new Set();
        let collections = 0, pending = 0, errors = 0;
        for (const token of selected) {
            if (token[0] !== 'c') { ids.add(token); continue; }
            collections++;
            const id = token.slice(1);
            if (colCache[id]) colCache[id].ids.forEach(m => ids.add(m));
            else if (failed.has(id)) errors++;
            else pending++;
        }
        return { ids: [...ids], collections, pending, errors };
    }

    // ─── Карточки ─────────────────────────────────────────────────────────────

    const titleLinkOf = (el, id) =>
        [...el.querySelectorAll('a[href*="filedetails/?id="]')]
            .find(a => !a.querySelector('img') && idOf(a.href) === id) ?? null;

    function findCard(thumb, id) {
        let el = thumb.parentElement;
        for (let depth = 0; el && el !== document.body && depth < 6; depth++, el = el.parentElement) {
            if (titleLinkOf(el, id)) return el;
        }
        return null;
    }

    const tokenOf = card => (card.dataset.swciKind === 'collection' ? 'c' : '') + card.dataset.swciId;

    function createCheck() {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'swci-check';
        btn.setAttribute('role', 'checkbox');
        btn.innerHTML = ICON_CHECK;
        btn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onCheckClick(btn.closest('.swci-card'), e.shiftKey);
        });
        return btn;
    }

    function createChips() {
        const wrap = document.createElement('div');
        wrap.className = 'swci-chips';

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'swci-id swci-copy-id';
        chip.innerHTML = ICON_COPY + '<span class="swci-label"></span>';
        chip.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            copyWithFlash(chip, chip.dataset.id, 'Скопировано');
        });
        wrap.append(chip);
        return wrap;
    }

    function createModsChip() {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'swci-id swci-mods';
        chip.title = 'Скопировать ID всех модов этой коллекции';
        chip.innerHTML = ICON_LIST + '<span class="swci-label">Моды</span>';
        chip.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            copyCollectionMods(chip, chip.dataset.id);
        });
        return chip;
    }

    async function copyCollectionMods(btn, id) {
        if (btn.dataset.flash === 'busy') return;
        flash(btn, 'Загрузка…', 'busy', 0);
        try {
            const ids = await getCollectionMods(id);
            await copyToClipboard(ids.join(FORMATS[format].sep));
            flash(btn, `Скопировано: ${ids.length}`, 'done');
        } catch (err) {
            flash(btn, 'Ошибка', 'fail');
            console.error('[SteamWorkshopCopyId]', err);
        }
    }

    // Чипы карточки зависят от её типа: у коллекции дополнительно есть кнопка «Моды»
    function syncChips(chips, kind, id) {
        const idChip = chips.querySelector('.swci-copy-id');
        idChip.dataset.id = id;
        idChip.title = kind === 'collection' ? 'Скопировать ID коллекции' : 'Скопировать ID предмета';

        let mods = chips.querySelector('.swci-mods');
        if (kind === 'collection') {
            if (!mods) chips.append(mods = createModsChip());
            mods.dataset.id = id;
        } else {
            mods?.remove();
        }
    }

    function prepareCard(card, id, kind) {
        card.classList.add('swci-card');
        card.dataset.swciId = id; // React может переиспользовать узел для другого предмета
        card.dataset.swciKind = kind;

        let check = card.querySelector(':scope > .swci-check');
        if (!check) card.append(check = createCheck());
        check.title = kind === 'collection'
            ? 'Выбрать коллекцию — в список попадут все её моды (Shift — диапазон)'
            : 'Выбрать (Shift — выбрать диапазон)';
        check.setAttribute('aria-label', kind === 'collection' ? 'Выбрать коллекцию' : 'Выбрать предмет');
        return check;
    }

    function inject() {
        if (onDetailsPage()) return injectCollectionPage();

        const kind = onCollectionsList() ? 'collection' : 'mod';

        document.querySelectorAll('a[href*="/sharedfiles/filedetails/?id="]').forEach(thumb => {
            if (!thumb.querySelector('img')) return; // карточку находим по ссылке-картинке
            const id = idOf(thumb.href);
            const card = id && findCard(thumb, id);
            if (!card) return; // например, баннер без превью

            prepareCard(card, id, kind);

            let chips = card.querySelector('.swci-chips');
            if (!chips) {
                chips = createChips();
                const titleBlock = titleLinkOf(card, id)?.parentElement;
                const anchor = titleBlock?.nextElementSibling || titleBlock; // под строкой автора
                if (anchor) anchor.after(chips);
                else card.append(chips);
            }
            syncChips(chips, kind, id);
        });
    }

    // Страница коллекции (старая вёрстка): моды лежат в блоках .collectionItem
    function injectCollectionPage() {
        document.querySelectorAll('.collectionItem').forEach(card => {
            const id = card.id?.match(/^sharedfile_(\d+)$/)?.[1]
                ?? idOf(card.querySelector('a[href*="filedetails/?id="]')?.getAttribute('href') ?? '');
            if (!id) return;

            prepareCard(card, id, 'mod');

            let chips = card.querySelector('.swci-chips');
            if (!chips) {
                chips = createChips();
                (card.querySelector('.collectionItemDetails') ?? card).append(chips);
            }
            syncChips(chips, 'mod', id);
        });
    }

    // ─── Выбор ────────────────────────────────────────────────────────────────

    const allCards = () => [...document.querySelectorAll('.swci-card')];

    function setSelected(token, on) {
        if (on) selected.add(token); else selected.delete(token);
    }

    function onCheckClick(card, shift) {
        const cards = allCards();
        const index = cards.indexOf(card);
        const on = !selected.has(tokenOf(card));

        if (shift && lastIndex >= 0 && lastIndex < cards.length) {
            const [from, to] = index < lastIndex ? [index, lastIndex] : [lastIndex, index];
            for (let i = from; i <= to; i++) setSelected(tokenOf(cards[i]), on);
        } else {
            setSelected(tokenOf(card), on);
        }
        lastIndex = index;
        commit();
    }

    function commit() {
        persist();
        prefetchCollections();
        render();
    }

    // ─── Свёртывание панели ───────────────────────────────────────────────────

    function setPanelOpen(on) {
        panelOpen = on;
        persist();
        render();
    }

    // ─── Автосбор ─────────────────────────────────────────────────────────────
    // Выбирает все карточки на странице и переходит на следующую, пока страницы не кончатся
    // или не будет достигнут лимит. Каждый шаг заканчивается обычным переходом по ссылке
    // (страница перезагружается), после чего скрипт стартует заново и продолжает по состоянию
    // из sessionStorage — так это работает независимо от того, как устроена вёрстка Мастерской.

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const pageNumber = () => parseInt(new URLSearchParams(location.search).get('p'), 10) || 1;
    const cardsSignature = () => allCards().map(tokenOf).join(',');

    // Карточки подгружаются динамически — ждём, пока их набор перестанет меняться
    async function waitForCards(timeout = 20000) {
        const started = Date.now();
        let prev = '';
        let since = Date.now();
        while (auto && Date.now() - started < timeout) {
            inject();
            const sig = cardsSignature();
            if (sig !== prev) {
                prev = sig;
                since = Date.now();
            } else if (sig && Date.now() - since >= 600) {
                break;
            }
            await sleep(150);
        }
        return allCards();
    }

    // Ссылка на следующую страницу: rel="next" или любая ссылка с p = текущая + 1 (так устроена пагинация)
    function findNextPageUrl() {
        const rel = document.querySelector('a[rel="next"][href]');
        if (rel) return rel.href;

        const want = String(pageNumber() + 1);
        for (const a of document.querySelectorAll('a[href*="p="]')) {
            if (a.closest('.swci-panel')) continue;
            let url;
            try { url = new URL(a.href, location.href); } catch { continue; }
            if (url.origin === location.origin && url.pathname === location.pathname && url.searchParams.get('p') === want) {
                return url.href;
            }
        }
        return null;
    }

    // Новый интерфейс Steam: пагинация — не ссылки, а ряд [‹] 1 2 3 … N [›] из <button> и div[role=button].
    // Ряд находим по числовым кнопкам, «следующая» — последняя кнопка ряда (на последней странице disabled).
    // Классы хешированные, поэтому опираемся только на структуру.
    function findNextTarget() {
        for (const el of document.querySelectorAll('[role="button"]')) {
            if (el.closest('.swci-panel') || !/^\s*\d[\d\s]*$/.test(el.textContent)) continue;
            let row = el.parentElement;
            for (let i = 0; row && i < 5; i++, row = row.parentElement) {
                const btns = row.querySelectorAll(':scope > button');
                if (btns.length >= 2) {
                    const next = btns[btns.length - 1];
                    return next.disabled ? null : { button: next };
                }
            }
        }
        const url = findNextPageUrl(); // старая вёрстка: обычные ссылки
        return url ? { url } : null;
    }

    // После клика страница меняется без перезагрузки — ждём, пока наберётся другой набор карточек
    async function waitForPageChange(prevSig, timeout = 20000) {
        const started = Date.now();
        while (auto && Date.now() - started < timeout) {
            await sleep(200);
            inject();
            const sig = cardsSignature();
            if (sig && sig !== prevSig) return true;
        }
        return false;
    }

    function autoStart() {
        auto = { pages: 0, sig: '', ts: Date.now() };
        autoNote = null;
        saveAuto();
        render();
        autoRun();
    }

    function autoStop(text, fail = false) {
        auto = null;
        autoNote = text ? { text, fail } : null;
        clearTimeout(autoStop._t);
        if (autoNote) autoStop._t = setTimeout(() => { autoNote = null; render(); }, 10000);
        saveAuto();
        render();
    }

    async function autoRun() {
        if (!auto || autoRunning || onDetailsPage()) return;
        autoRunning = true;
        try {
            const cards = await waitForCards();
            if (!auto) return;

            const sig = cardsSignature();
            if (!cards.length) return autoStop('На странице нет карточек', true);
            if (sig === auto.sig) return autoStop(`Страница не сменилась · страниц: ${auto.pages}`, true);

            cards.forEach(card => selected.add(tokenOf(card)));
            auto.pages++;
            auto.sig = sig;
            saveAuto();
            commit();

            const summary = `страниц: ${auto.pages}`;
            if (autoLimit > 0 && auto.pages >= autoLimit) return autoStop(`Достигнут лимит · ${summary}`);

            const next = findNextTarget();
            if (!next) return autoStop(`Последняя страница · ${summary}`);

            await sleep(AUTO_DELAY);
            if (!auto) return;
            saveAuto();
            if (next.url) { location.assign(next.url); return; }

            // Кнопка пагинации: страница сменится без перезагрузки
            const prevSig = auto.sig;
            next.button.click();
            const changed = await waitForPageChange(prevSig);
            if (!auto) return;
            if (!changed) return autoStop(`Страница не сменилась · ${summary}`, true);
            setTimeout(autoRun, 0); // следующий шаг (к этому моменту autoRunning уже сброшен)
        } finally {
            autoRunning = false;
        }
    }

    async function copySelection(btn) {
        if (btn.dataset.flash === 'busy') return;

        const missing = collectionIdsInSelection().filter(id => !colCache[id]);
        let loadErrors = 0;
        if (missing.length) {
            flash(btn, `Загрузка коллекций: ${missing.length}…`, 'busy', 0);
            loadErrors = await resolveCollections(missing);
        }

        const { ids } = expandSelection();
        if (!ids.length) {
            flash(btn, 'Ошибка', 'fail');
            return;
        }
        try {
            await copyToClipboard(ids.join(FORMATS[format].sep));
            flash(btn, loadErrors ? `Скопировано: ${ids.length}, ошибок: ${loadErrors}` : `Скопировано: ${ids.length}`,
                loadErrors ? 'fail' : 'done');
        } catch (err) {
            flash(btn, 'Ошибка', 'fail');
            console.error('[SteamWorkshopCopyId]', err);
        }
    }

    // ─── Панель ───────────────────────────────────────────────────────────────

    const panel = document.createElement('div');
    panel.className = 'swci-panel';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Копирование ID мастерской');
    panel.innerHTML = `
        <button type="button" class="swci-toggle" data-act="toggle-panel" aria-expanded="false"><span class="swci-ico swci-ico-open">${ICON_COPY}</span><span class="swci-ico swci-ico-close">${ICON_CHEVRON}</span><span class="swci-label"></span><span class="swci-badge" data-ref="badge" hidden></span></button>
        <div class="swci-ctx" data-ref="ctx" hidden>
            <button type="button" class="swci-id" data-act="copy-this">${ICON_COPY}<span class="swci-label"></span></button>
            <button type="button" class="swci-btn" data-act="toggle-this"><span class="swci-label"></span></button>
            <button type="button" class="swci-btn" data-act="copy-mods" title="Скопировать ID всех модов коллекции"><span class="swci-label"></span></button>
        </div>
        <div class="swci-div" data-ref="ctx-div" hidden></div>
        <div class="swci-count">Выбрано: <b data-ref="count">0</b><span class="swci-extra" data-ref="extra" hidden></span></div>
        <button type="button" class="swci-btn" data-act="page"><span class="swci-label"></span></button>
        <button type="button" class="swci-btn" data-act="clear"><span class="swci-label">Сбросить</span></button>
        <div class="swci-auto" data-ref="auto-group">
            <button type="button" class="swci-btn" data-act="auto"><span class="swci-i swci-i-play">${ICON_AUTO}</span><span class="swci-i swci-i-stop">${ICON_STOP}</span><span class="swci-label"></span></button>
            <div class="swci-pop"><div class="swci-pop-box">
                <div class="swci-pop-title">Автосбор</div>
                <div class="swci-pop-text">Выбирает все карточки и листает страницы, пока они не кончатся. Остановить можно в любой момент.</div>
                <label class="swci-limit">Остановить после<input type="number" min="0" max="9999" step="1" data-ref="limit">стр.</label>
                <div class="swci-pop-text">0 — без ограничения</div>
            </div></div>
            <span class="swci-extra" data-ref="auto-note" hidden></span>
        </div>
        <div class="swci-div"></div>
        <div class="swci-seg" role="group" aria-label="Разделитель">
            ${Object.entries(FORMATS).map(([key, f]) => `<button type="button" data-fmt="${key}">${f.label}</button>`).join('')}
        </div>
        <button type="button" class="swci-btn swci-primary" data-act="copy"><span class="swci-label"></span></button>
    `;

    const ref = name => panel.querySelector(`[data-ref="${name}"]`);
    const act = name => panel.querySelector(`[data-act="${name}"]`);

    panel.addEventListener('click', e => {
        const fmtBtn = e.target.closest('[data-fmt]');
        if (fmtBtn) {
            format = fmtBtn.dataset.fmt;
            commit();
            return;
        }

        const btn = e.target.closest('[data-act]');
        if (!btn || btn.disabled) return;

        switch (btn.dataset.act) {
            case 'copy':
                copySelection(btn);
                break;
            case 'clear':
                selected.clear();
                lastIndex = -1;
                commit();
                break;
            case 'page': {
                const tokens = allCards().map(tokenOf);
                const everySelected = tokens.every(t => selected.has(t));
                tokens.forEach(t => setSelected(t, !everySelected));
                commit();
                break;
            }
            case 'toggle-panel':
                setPanelOpen(!panelOpen);
                break;
            case 'auto':
                if (auto) autoStop(`Остановлено · страниц: ${auto.pages}`);
                else autoStart();
                break;
            case 'copy-this':
                copyWithFlash(btn, currentItemId(), 'Скопировано');
                break;
            case 'copy-mods': {
                const ids = allCards().map(c => c.dataset.swciId);
                copyWithFlash(btn, ids.join(FORMATS[format].sep), `Скопировано: ${ids.length}`);
                break;
            }
            case 'toggle-this': {
                const id = currentItemId();
                setSelected(id, !selected.has(id));
                commit();
                break;
            }
        }
    });

    ref('limit').addEventListener('change', e => {
        const n = parseInt(e.target.value, 10);
        autoLimit = Number.isFinite(n) && n >= 0 ? n : AUTO_DEFAULT_LIMIT;
        try { localStorage.setItem(AUTO_LIMIT_KEY, String(autoLimit)); } catch { /* не критично */ }
        render();
    });

    function render() {
        document.body.classList.toggle('swci-has-selection', selected.size > 0);

        const cards = allCards();
        cards.forEach(card => {
            const id = card.dataset.swciId;
            const on = selected.has(tokenOf(card));
            card.classList.toggle('swci-selected', on);

            const check = card.querySelector(':scope > .swci-check');
            if (check) {
                check.classList.toggle('swci-on', on);
                check.setAttribute('aria-checked', String(on));
            }
            const chip = card.querySelector('.swci-copy-id');
            if (chip) setLabel(chip, 'ID ' + id);

            const mods = card.querySelector('.swci-mods');
            if (mods) setLabel(mods, colCache[id] ? `Моды (${colCache[id].ids.length})` : 'Моды');
        });

        // Контекст страницы предмета / коллекции
        const current = currentItemId();
        const inCollection = !!current && cards.length > 0;
        ref('ctx').hidden = !current;
        ref('ctx-div').hidden = !current;
        if (current) {
            const copyThis = act('copy-this');
            copyThis.title = inCollection ? 'Скопировать ID коллекции' : 'Скопировать ID этого предмета';
            setLabel(copyThis, (inCollection ? 'Коллекция ' : 'ID ') + current);

            const toggle = act('toggle-this');
            toggle.hidden = inCollection;
            if (!inCollection) setLabel(toggle, selected.has(current) ? 'Убрать из списка' : 'В список');

            const mods = act('copy-mods');
            mods.hidden = !inCollection;
            if (inCollection) setLabel(mods, `Моды коллекции (${cards.length})`);
        }

        // Счётчик: уникальные моды + сводка по выбранным коллекциям
        const { ids, collections, pending, errors } = expandSelection();
        ref('count').textContent = ids.length;
        const extra = ref('extra');
        extra.hidden = collections === 0;
        if (collections) {
            const parts = [`коллекций: ${collections}`];
            if (pending) parts.push('загрузка…');
            if (errors) parts.push(`ошибок: ${errors}`);
            const text = `(${parts.join(', ')})`;
            if (extra.textContent !== text) extra.textContent = text;
            extra.classList.toggle('swci-warn', errors > 0);
        }

        const pageBtn = act('page');
        const everySelected = cards.length > 0 && cards.every(c => selected.has(tokenOf(c)));
        pageBtn.hidden = !!current && !inCollection;
        pageBtn.disabled = cards.length === 0;
        setLabel(pageBtn, everySelected ? 'Снять со страницы' : 'Все на странице');

        act('clear').disabled = selected.size === 0;

        const copyBtn = act('copy');
        copyBtn.disabled = selected.size === 0;
        setLabel(copyBtn, ids.length ? `Копировать ID (${ids.length})` : 'Копировать ID');

        panel.querySelectorAll('[data-fmt]').forEach(b =>
            b.classList.toggle('swci-active', b.dataset.fmt === format));

        // Сворачиваемая панель: по умолчанию свёрнута, состояние запоминается между страницами
        panel.classList.toggle('swci-collapsed', !panelOpen);
        panel.classList.toggle('swci-auto-on', !!auto);
        const panelToggle = act('toggle-panel');
        panelToggle.setAttribute('aria-expanded', String(panelOpen));
        panelToggle.title = panelOpen ? 'Свернуть панель' : 'Развернуть панель';
        panelToggle.setAttribute('aria-label', panelToggle.title);
        setLabel(panelToggle, panelOpen ? 'Свернуть' : 'ID');
        const badge = ref('badge');
        badge.hidden = panelOpen || ids.length === 0;
        if (badge.textContent !== String(ids.length)) badge.textContent = String(ids.length);

        // Автосбор: выбрать всё на странице и перейти на следующую
        const canPage = !current && !!findNextTarget();
        ref('auto-group').hidden = !!current || !(auto || canPage || autoNote);
        const autoBtn = act('auto');
        autoBtn.hidden = !(auto || canPage);
        autoBtn.classList.toggle('swci-stop', !!auto);
        setLabel(autoBtn, auto
            ? `Стоп · ${auto.pages}${autoLimit ? ' из ' + autoLimit : ''} стр.`
            : autoLimit ? `Авто · ${autoLimit} стр.` : 'Авто');
        const limitInput = ref('limit');
        autoBtn.setAttribute('aria-label', auto ? 'Остановить автосбор' : 'Автосбор: выбрать все карточки и листать страницы');
        if (document.activeElement !== limitInput) limitInput.value = String(autoLimit);
        const autoNoteEl = ref('auto-note');
        autoNoteEl.hidden = !autoNote || !!auto;
        if (autoNote) {
            if (autoNoteEl.textContent !== autoNote.text) autoNoteEl.textContent = autoNote.text;
            autoNoteEl.classList.toggle('swci-warn', autoNote.fail);
        }
    }

    // ─── Динамическая подгрузка карточек ──────────────────────────────────────

    let scheduled = false;
    new MutationObserver(mutations => {
        // Собственные изменения (подписи кнопок, вставка контролов) игнорируем
        const external = mutations.some(m => {
            const el = m.target.nodeType === 1 ? m.target : m.target.parentElement;
            return !el?.closest('.swci-panel, .swci-chips, .swci-id, .swci-check');
        });
        if (!external || scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => { scheduled = false; inject(); render(); });
    }).observe(document.body, { childList: true, subtree: true });

    // Выбор в соседней вкладке
    window.addEventListener('storage', e => {
        if (![STORE_KEY, FORMAT_KEY, OPEN_KEY, AUTO_LIMIT_KEY].includes(e.key)) return;
        selected = new Set(loadSelection());
        format = loadFormat();
        panelOpen = loadOpen();
        autoLimit = loadAutoLimit();
        prefetchCollections();
        render();
    });

    document.body.appendChild(panel);
    inject();
    prefetchCollections();
    render();
    if (auto && onDetailsPage()) autoStop(); else autoRun();
})();
