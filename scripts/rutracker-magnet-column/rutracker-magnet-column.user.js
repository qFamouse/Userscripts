// ==UserScript==
// @name         RuTracker Magnet Column
// @namespace    https://github.com/qFamouse/
// @version      2.0
// @description  RuTracker: magnet column in lists + magnet links (list and topic page) carry your passkey so seeding is counted for your account
// @description:ru RuTracker: колонка с magnet в списках и magnet-ссылки (в списке и на странице раздачи) с вашим passkey, чтобы отдача учитывалась на вашем аккаунте
// @author       Famouse
// @license      MIT
// @match        https://rutracker.org/forum/tracker.php*
// @match        https://rutracker.org/forum/viewtopic.php*
// @match        https://rutracker.net/forum/tracker.php*
// @match        https://rutracker.net/forum/viewtopic.php*
// @match        https://rutracker.nl/forum/tracker.php*
// @match        https://rutracker.nl/forum/viewtopic.php*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=rutracker.org
// @grant        none
// @homepageURL  https://github.com/qFamouse/Userscripts/tree/master/scripts/rutracker-magnet-column
// @supportURL   https://github.com/qFamouse/Userscripts/issues
// @updateURL    https://raw.githubusercontent.com/qFamouse/Userscripts/refs/heads/master/scripts/rutracker-magnet-column/rutracker-magnet-column.user.js
// @downloadURL  https://raw.githubusercontent.com/qFamouse/Userscripts/refs/heads/master/scripts/rutracker-magnet-column/rutracker-magnet-column.user.js
// ==/UserScript==

(function () {
    'use strict';

    const HOVER_DELAY = 250; // мс до предзагрузки magnet при наведении
    const STORE_PREFIX = 'rt-magnet-column:key2:';
    const OLD_STORE_PREFIX = 'rt-magnet-column:key:'; // кэш старой версии с неверным ключом
    const FORUM_BASE = location.origin + '/forum/';
    const DL_SELECTOR = 'a.tr-dl, a.f-dl, a[href*="dl.php?t="]';
    const TITLE = 'Скачать по magnet-ссылке (с вашим passkey)';
    const ANON_TRACKER = /t-ru\.org\/ann\?magnet$/; // анонимный анонс RuTracker в magnet
    const cache = new Map(); // topicId -> Promise<string> (magnet со страницы раздачи)

    try {
        Object.keys(localStorage)
            .filter(k => k.startsWith(OLD_STORE_PREFIX))
            .forEach(k => localStorage.removeItem(k));
    } catch (e) { /* ignore */ }

    // ── авторизация и passkey ────────────────────────────────────────────────
    function currentUser() {
        const el = document.querySelector('#logged-in-username');
        if (el) return el.textContent.trim() || 'user';
        if (document.querySelector('a[href*="login.php?logout"]')) return 'user';
        return null; // не залогинен
    }
    const USER = currentUser();

    function loadKey() {
        if (!USER) return null;
        try { return JSON.parse(localStorage.getItem(STORE_PREFIX + USER)); } catch (e) { return null; }
    }

    function saveKey(key) {
        try { localStorage.setItem(STORE_PREFIX + USER, JSON.stringify(key)); } catch (e) { /* ignore */ }
    }

    // В .torrent: 8:announce59:http://bt4.t-ru.org/ann?pk=<passkey>13:announce-list...
    // Длина строки анонса указана перед ней, берём ровно столько символов.
    function parseAnnounce(buf) {
        const bytes = new Uint8Array(buf);
        if (bytes[0] !== 0x64) return null; // не bencode (например, страница Cloudflare или логина)
        const text = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
        const m = text.match(/8:announce(\d+):/);
        if (!m) return null;
        const url = text.substr(m.index + m[0].length, Number(m[1]));
        const u = url.match(/^(https?:\/\/[^\/\s]+)\/ann\?pk=([A-Za-z0-9]+)$/);
        return u ? { base: u[1], pk: u[2] } : null;
    }

    async function fetchKey(topicId) {
        document.cookie = 'bb_dl=' + topicId + '; path=/forum/; max-age=60';
        const r = await fetch(new URL('dl.php?t=' + topicId, FORUM_BASE).href, { credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const key = parseAnnounce(await r.arrayBuffer());
        if (!key) throw new Error('не удалось получить passkey из .torrent (проверка Cloudflare?)');
        return key;
    }

    // Passkey один на аккаунт: берём из .torrent один раз и кэшируем
    let keyPromise = null;
    function getKey(topicId) {
        const stored = loadKey();
        if (stored) return Promise.resolve(stored);
        if (!USER) return Promise.resolve(null);
        if (!keyPromise) {
            keyPromise = fetchKey(topicId).then(k => { saveKey(k); return k; });
            keyPromise.catch(() => { keyPromise = null; });
        }
        return keyPromise;
    }

    // Заменяет анонимный tr=…/ann?magnet на tr=…/ann?pk=<passkey>
    function personalize(magnet, key) {
        if (!key) return magnet;
        return magnet.replace(/tr=([^&]+)/g, (full, enc) => {
            let url;
            try { url = decodeURIComponent(enc); } catch (e) { return full; }
            return ANON_TRACKER.test(url)
                ? 'tr=' + encodeURIComponent(url.replace(/\?magnet$/, '?pk=' + key.pk))
                : full;
        });
    }

    // magnet с ключом; без входа или при ошибке — исходный magnet и текст причины
    async function resolveMagnet(magnet, topicId) {
        if (!USER) return { magnet: magnet, note: '' };
        try {
            const key = await getKey(topicId);
            return { magnet: personalize(magnet, key), note: '' };
        } catch (err) {
            console.warn('[RuTracker Magnet]', err);
            return { magnet: magnet, note: err.message };
        }
    }

    // ── magnet со страницы раздачи ───────────────────────────────────────────
    function findMagnet(root) {
        const a = root.querySelector('a.magnet-link') || root.querySelector('a[href^="magnet:"]');
        return a ? a.getAttribute('href') : null;
    }

    function fetchMagnet(topicId) {
        if (!cache.has(topicId)) {
            const p = fetch(new URL('viewtopic.php?t=' + topicId, FORUM_BASE).href, { credentials: 'include' })
                .then(r => {
                    if (!r.ok) throw new Error('HTTP ' + r.status);
                    return r.arrayBuffer();
                })
                .then(buf => {
                    const html = new TextDecoder('windows-1251').decode(buf);
                    if (/_cf_chl_opt|<title>Just a moment/i.test(html)) throw new Error('Cloudflare просит проверку: обновите страницу и повторите');
                    const magnet = findMagnet(new DOMParser().parseFromString(html, 'text/html'));
                    if (!magnet) throw new Error(USER ? 'magnet не найден на странице раздачи' : 'magnet недоступен: войдите на сайт');
                    return magnet;
                });
            p.catch(() => cache.delete(topicId));
            cache.set(topicId, p);
        }
        return cache.get(topicId);
    }

    // ── список раздач: колонка MG ────────────────────────────────────────────
    function setLabel(a, text, ms) {
        a.querySelector('b').textContent = text;
        if (ms) setTimeout(() => { setLabel(a, 'MG'); a.title = TITLE; }, ms);
    }

    function topicIdOf(row) {
        const a = row.querySelector('a[data-topic_id]');
        if (a) return a.getAttribute('data-topic_id');
        const l = row.querySelector('a[href*="viewtopic.php?t="], a[href*="dl.php?t="]');
        const m = l && l.href.match(/[?&]t=(\d+)/);
        return m ? m[1] : null;
    }

    function createCell(row) {
        const td = document.createElement('td');
        td.className = 'row1';
        td.align = 'center';
        td.noWrap = true;

        const id = topicIdOf(row);
        if (!id) return td;

        const a = document.createElement('a');
        a.className = 'small';
        a.rel = 'nofollow';
        a.title = TITLE;
        a.href = FORUM_BASE + 'viewtopic.php?t=' + id;
        a.innerHTML = '[ <b>MG</b> ]';
        td.appendChild(a);

        // Предзагрузка magnet при наведении (.torrent здесь не скачиваем)
        let timer;
        a.addEventListener('mouseenter', () => {
            timer = setTimeout(() => fetchMagnet(id).then(m => { a.href = personalize(m, loadKey()); }).catch(() => {}), HOVER_DELAY);
        });
        a.addEventListener('mouseleave', () => clearTimeout(timer));

        a.addEventListener('click', async e => {
            e.preventDefault();
            setLabel(a, '…');
            try {
                const pub = await fetchMagnet(id);
                const res = await resolveMagnet(pub, id);
                a.href = res.magnet;
                location.href = res.magnet; // открыть в торрент-клиенте
                if (res.note) {
                    a.title = 'Открыт magnet без вашего passkey, отдача не будет учтена: ' + res.note;
                    setLabel(a, '⚠', 4000);
                } else {
                    setLabel(a, 'MG');
                }
            } catch (err) {
                console.error('[RuTracker Magnet]', err);
                a.title = 'Ошибка: ' + err.message;
                setLabel(a, '!', 3000);
            }
        });

        return td;
    }

    function processTable(table) {
        if (table.dataset.magnetColumn) return;
        const rows = [...table.rows];
        const dataRows = rows.filter(r => !r.querySelector('th') && r.querySelector(DL_SELECTOR) && topicIdOf(r));
        const headRow = rows.find(r => r.querySelector('th'));
        if (!dataRows.length || !headRow) return;
        table.dataset.magnetColumn = '1';

        // колонка с DL (на RuTracker это «Размер»); если шапка не сходится со строками — добавляем в конец
        const idx = headRow.cells.length === dataRows[0].cells.length
            ? dataRows[0].querySelector(DL_SELECTOR).closest('td').cellIndex
            : -1;

        const th = document.createElement('th');
        th.className = 'sorter-false';
        th.setAttribute('data-sorter', 'false'); // tablesorter на трекере
        th.align = 'center';
        th.noWrap = true;
        th.title = 'Magnet-ссылка';
        th.textContent = ' MG ';
        if (idx >= 0) headRow.cells[idx].after(th); else headRow.appendChild(th);

        dataRows.forEach(row => {
            const td = createCell(row);
            if (idx >= 0) row.querySelector(DL_SELECTOR).closest('td').after(td); else row.appendChild(td);
        });
    }

    function initTracker() {
        document.querySelectorAll('#tor-tbl, table.forumline').forEach(processTable);
    }

    // ── страница раздачи: кнопка «Скачать по magnet-ссылке» ──────────────────
    function topicIdOfPage(a) {
        return a.getAttribute('data-topic_id') || (location.search.match(/[?&]t=(\d+)/) || [])[1] || null;
    }

    function isRutrackerMagnet(href) {
        return /^magnet:/i.test(href) && /t-ru\.org/i.test(decodeURIComponentSafe(href));
    }

    function decodeURIComponentSafe(s) {
        try { return decodeURIComponent(s); } catch (e) { return s; }
    }

    function initTopicPage() {
        if (!USER) return; // не вошли — оставляем как на сайте

        const key = loadKey();
        if (key) {
            document.querySelectorAll('a[href^="magnet:"]').forEach(a => {
                const href = a.getAttribute('href');
                if (isRutrackerMagnet(href)) a.setAttribute('href', personalize(href, key));
            });
        }

        const handler = async e => {
            if (e.type === 'auxclick' && e.button !== 1) return;
            const a = e.target.closest && e.target.closest('a[href^="magnet:"]');
            if (!a) return;
            const href = a.getAttribute('href');
            if (!isRutrackerMagnet(href)) return; // чужой magnet из сообщения — не трогаем

            const id = topicIdOfPage(a);
            e.preventDefault();
            e.stopImmediatePropagation(); // не даём сработать собственному обработчику сайта

            let target = href;
            if (id) {
                const res = await resolveMagnet(href, id);
                target = res.magnet;
                if (res.note) console.warn('[RuTracker Magnet] открыт magnet без вашего passkey:', res.note);
            }
            a.setAttribute('href', target);
            location.href = target; // открыть в торрент-клиенте
        };
        document.addEventListener('click', handler, true);
        document.addEventListener('auxclick', handler, true);
    }

    if (/\/tracker\.php$/.test(location.pathname)) initTracker();
    if (/\/viewtopic\.php$/.test(location.pathname)) initTopicPage();
})();