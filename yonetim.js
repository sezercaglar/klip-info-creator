// Veri yönetimi: tabloları listeler, kayıt ekler/düzenler/siler, değişiklik geçmişini gösterir ve geri alır.
// Yetki sunucuda denetlenir (server/app.py, Cloudflare Access kimliği); buradaki gizleme yalnızca kolaylık içindir.
// Tüm metinler textContent ile basılır (innerHTML yok).

const LIST_LIMIT = 300;
const HISTORY_TAB = 'gecmis';

const state = {
    schema: [],          // [{ad, baslik, aciklama, alanlar:[{ad, etiket, uzunluk, cok_satir, zorunlu}]}]
    canEdit: false,
    email: null,
    tab: null,
    rows: {},            // tablo adı -> satırlar
    editing: null,       // { table, row|null }
};

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

function icon(name) {
    const i = el('i', `fa-solid ${name}`);
    i.setAttribute('aria-hidden', 'true');
    return i;
}

function setMsg(text, kind) {
    const m = $('msg');
    m.textContent = text || '';
    m.className = 'ym-msg' + (kind ? ' ' + kind : '');
}

async function api(method, path, body) {
    const opts = { method, headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (method !== 'GET') opts.headers['X-Klip'] = '1';
    if (body !== undefined) {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
    }
    let res;
    try {
        res = await fetch('api/' + path, opts);
    } catch {
        throw new Error('Sunucuya ulaşılamadı. Oturumun süresi dolmuş olabilir; sayfayı yenileyin.');
    }
    let data = null;
    try { data = await res.json(); } catch { /* boş yanıt */ }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
}

// --- Tema (ana sayfayla aynı) ---
function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    const i = document.querySelector('#themeToggle i');
    if (i) {
        i.classList.toggle('fa-moon', next === 'light');
        i.classList.toggle('fa-sun', next === 'dark');
    }
}
$('themeToggle').addEventListener('click', () =>
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
applyTheme(localStorage.getItem('theme') || 'light');

// --- Yardımcılar ---
const tableOf = (name) => state.schema.find((t) => t.ad === name);
const primaryField = (t) => t.alanlar.find((f) => f.zorunlu) || t.alanlar[0];
const norm = (s) => String(s || '').toLocaleLowerCase('tr');

function fmtTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('tr-TR', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    });
}

function short(v, n = 140) {
    const s = String(v ?? '').replace(/\n/g, ' ⏎ ');
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// --- Sekmeler ---
function renderTabs() {
    const nav = $('tabs');
    const tabs = state.schema.map((t) => ({ ad: t.ad, baslik: t.baslik, sayi: state.rows[t.ad]?.length }));
    if (state.canEdit) tabs.push({ ad: HISTORY_TAB, baslik: 'Geçmiş' });
    nav.replaceChildren(...tabs.map((t) => {
        const b = el('button');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(t.ad === state.tab));
        b.append(t.ad === HISTORY_TAB ? icon('fa-clock-rotate-left') : document.createTextNode(''),
            document.createTextNode(t.baslik));
        if (t.sayi != null) b.append(el('span', 'ym-badge', String(t.sayi)));
        b.addEventListener('click', () => { location.hash = t.ad; });
        return b;
    }));
}

async function showTab(name) {
    const valid = state.schema.some((t) => t.ad === name) || (name === HISTORY_TAB && state.canEdit);
    state.tab = valid ? name : state.schema[0]?.ad;
    if (!valid && state.tab) history.replaceState(null, '', '#' + state.tab);
    $('search').value = '';
    setMsg('');
    renderTabs();
    const isHistory = state.tab === HISTORY_TAB;
    $('addBtn').hidden = isHistory || !state.canEdit;
    $('search').closest('label').hidden = isHistory;
    $('count').textContent = '';
    if (isHistory) {
        $('tableDesc').textContent = 'Arayüzden yapılan son değişiklikler. Bir değişikliği geri almak yeni bir değişiklik olarak kaydedilir.';
        await loadHistory();
    } else {
        $('tableDesc').textContent = tableOf(state.tab)?.aciklama || '';
        await loadRows(state.tab);
    }
}

// --- Satırlar ---
async function loadRows(name, quiet) {
    if (!quiet) $('list').replaceChildren(el('div', 'ym-empty', 'yükleniyor…'));
    try {
        const d = await api('GET', 'tablo/' + encodeURIComponent(name));
        state.rows[name] = d.satirlar;
        renderTabs();
        renderRows();
    } catch (e) {
        $('list').replaceChildren(el('div', 'ym-empty', 'Liste alınamadı: ' + e.message));
    }
}

function renderRows() {
    const t = tableOf(state.tab);
    const rows = state.rows[state.tab] || [];
    const q = norm($('search').value.trim());
    const match = q ? rows.filter((r) => t.alanlar.some((f) => norm(r.degerler[f.ad]).includes(q))) : rows;
    $('count').textContent = q ? `${match.length} / ${rows.length} kayıt` : `${rows.length} kayıt`;
    const list = $('list');
    if (!match.length) {
        list.replaceChildren(el('div', 'ym-empty', q ? 'Eşleşen kayıt yok.' : 'Bu tabloda kayıt yok.'));
        return;
    }
    const pf = primaryField(t);
    const others = t.alanlar.filter((f) => f !== pf);
    const items = match.slice(0, LIST_LIMIT).map((r) => {
        const b = el('button', 'ym-row');
        b.type = 'button';
        const info = el('div');
        const main = el('div', 'ym-main');
        const value = r.degerler[pf.ad];
        main.append(document.createTextNode(value || '(boş)'));
        if (value !== value.trim()) {
            main.append(document.createTextNode(' '));
            main.append(el('span', 'ym-tag', 'başında/sonunda boşluk'));
        }
        info.append(main);
        const sub = others.map((f) => r.degerler[f.ad] ? `${f.etiket}: ${short(r.degerler[f.ad], 80)}` : '')
            .filter(Boolean).join('  ·  ');
        if (sub) info.append(el('div', 'ym-sub', sub));
        b.append(info, el('span', 'ym-id', '#' + r.id));
        b.addEventListener('click', () => openEditor(t, r));
        return b;
    });
    if (match.length > LIST_LIMIT) {
        items.push(el('div', 'ym-more', `İlk ${LIST_LIMIT} kayıt gösteriliyor; aramayı daraltın.`));
    }
    list.replaceChildren(...items);
}

// --- Düzenleyici ---
function openEditor(t, row) {
    state.editing = { table: t.ad, row };
    const ro = !state.canEdit;
    $('editorTitle').textContent = (row ? (ro ? 'Kayıt' : 'Kaydı düzenle') : 'Yeni kayıt') + ' · ' + t.baslik;
    $('editorMsg').textContent = '';
    $('editorFields').replaceChildren(...t.alanlar.map((f) => {
        const wrap = el('div', 'ym-field');
        const id = 'f-' + f.ad;
        const label = el('label', null, f.etiket + (f.zorunlu ? ' *' : ''));
        label.htmlFor = id;
        const counter = el('span', null, '');
        label.append(counter);
        const input = f.cok_satir ? el('textarea') : el('input');
        if (!f.cok_satir) input.type = 'text';
        input.id = id;
        input.name = f.ad;
        input.maxLength = f.uzunluk;
        input.value = row ? row.degerler[f.ad] : '';
        input.readOnly = ro;
        if (f.cok_satir) input.rows = Math.min(8, Math.max(3, Math.ceil(input.value.length / 90)));
        const upd = () => { counter.textContent = `${input.value.length}/${f.uzunluk}`; };
        input.addEventListener('input', upd);
        upd();
        wrap.append(label, input);
        return wrap;
    }));
    $('deleteBtn').hidden = ro || !row;
    $('saveBtn').hidden = ro;
    $('cancelBtn').textContent = ro ? 'Kapat' : 'Vazgeç';
    $('editor').showModal();
    $('editorFields').querySelector('input, textarea')?.focus();
}

function closeEditor() {
    $('editor').close();
    state.editing = null;
}

function setBusy(busy) {
    for (const id of ['saveBtn', 'deleteBtn', 'cancelBtn']) $(id).disabled = busy;
}

$('cancelBtn').addEventListener('click', closeEditor);

$('editorForm').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const { table, row } = state.editing || {};
    if (!table || !state.canEdit) return;
    const t = tableOf(table);
    const values = {};
    for (const f of t.alanlar) values[f.ad] = $('f-' + f.ad).value;
    const missing = t.alanlar.find((f) => f.zorunlu && !values[f.ad].trim());
    if (missing) {
        $('editorMsg').textContent = `${missing.etiket} boş olamaz.`;
        return;
    }
    setBusy(true);
    try {
        const saved = row
            ? await api('PUT', `tablo/${table}/${row.id}`, { degerler: values, onceki: row.degerler })
            : await api('POST', `tablo/${table}`, { degerler: values });
        const list = state.rows[table] || [];
        const i = list.findIndex((r) => r.id === saved.id);
        if (i >= 0) list[i] = saved; else list.push(saved);
        closeEditor();
        renderTabs();
        renderRows();
        setMsg(row ? `#${saved.id} kaydedildi.` : `Yeni kayıt eklendi (#${saved.id}).`, 'ok');
    } catch (e) {
        $('editorMsg').textContent = e.message;
    } finally {
        setBusy(false);
    }
});

$('deleteBtn').addEventListener('click', async () => {
    const { table, row } = state.editing || {};
    if (!row) return;
    const t = tableOf(table);
    const name = row.degerler[primaryField(t).ad];
    if (!confirm(`"${short(name, 60)}" silinsin mi?\n\nGerekirse Geçmiş sekmesinden geri alabilirsiniz.`)) return;
    setBusy(true);
    try {
        await api('DELETE', `tablo/${table}/${row.id}`, { onceki: row.degerler });
        state.rows[table] = (state.rows[table] || []).filter((r) => r.id !== row.id);
        closeEditor();
        renderTabs();
        renderRows();
        setMsg(`#${row.id} silindi.`, 'ok');
    } catch (e) {
        $('editorMsg').textContent = e.message;
    } finally {
        setBusy(false);
    }
});

$('addBtn').addEventListener('click', () => {
    const t = tableOf(state.tab);
    if (t) openEditor(t, null);
});

$('search').addEventListener('input', () => renderRows());

$('refreshBtn').addEventListener('click', () => {
    if (state.tab === HISTORY_TAB) loadHistory();
    else loadRows(state.tab);
});

// --- Geçmiş ---
const ACTIONS = { ekle: 'Eklendi', degistir: 'Değiştirildi', sil: 'Silindi', 'ice-aktar': 'Toplu içe aktarma' };

function diffList(entry) {
    const t = tableOf(entry.tablo);
    const ul = el('ul', 'ym-diff');
    if (!t) {  // toplu içe aktarma: tablo başına satır sayısı
        const s = entry.sonra || {};
        const parts = state.schema.filter((x) => s[x.ad] != null).map((x) => `${x.baslik}: ${s[x.ad]}`);
        ul.append(el('li', null, parts.join(' · ') + (s.kaynak ? ` (kaynak: ${s.kaynak})` : '')));
        return ul;
    }
    for (const f of t.alanlar) {
        const before = entry.once?.degerler?.[f.ad];
        const after = entry.sonra?.degerler?.[f.ad];
        if (entry.islem === 'degistir' && before === after) continue;
        if (entry.islem !== 'degistir' && !(before || after)) continue;
        const li = el('li');
        li.append(el('strong', null, f.etiket + ': '));
        if (entry.islem !== 'ekle') li.append(el('span', entry.islem === 'degistir' ? 'ym-old' : null, short(before)));
        if (entry.islem === 'degistir') li.append(document.createTextNode(' → '));
        if (entry.islem !== 'sil') li.append(el('span', entry.islem === 'degistir' ? 'ym-new' : null, short(after)));
        ul.append(li);
    }
    return ul;
}

async function loadHistory() {
    $('list').replaceChildren(el('div', 'ym-empty', 'yükleniyor…'));
    try {
        const d = await api('GET', 'gecmis?limit=200');
        $('count').textContent = `son ${d.kayitlar.length} değişiklik`;
        if (!d.kayitlar.length) {
            $('list').replaceChildren(el('div', 'ym-empty', 'Henüz arayüzden değişiklik yapılmadı.'));
            return;
        }
        $('list').replaceChildren(...d.kayitlar.map((h) => {
            const item = el('div', 'ym-hist');
            const head = el('div', 'ym-hist-head');
            const t = tableOf(h.tablo);
            head.append(el('span', 'ym-action', ACTIONS[h.islem] || h.islem),
                el('span', 'ym-tag', t ? t.baslik : 'tümü'),
                h.kayit_id != null ? el('span', 'ym-muted', '#' + h.kayit_id) : document.createTextNode(''),
                el('span', 'ym-muted', `${fmtTime(h.zaman)} · ${h.kim}`),
                el('span', 'ym-spacer'));
            if (h.geri_alan) {
                head.append(el('span', 'ym-tag', 'geri alındı'));
            } else if (t && ['ekle', 'degistir', 'sil'].includes(h.islem)) {
                const b = el('button', 'command-button');
                b.type = 'button';
                b.append(icon('fa-rotate-left'), document.createTextNode('Geri al'));
                b.addEventListener('click', async () => {
                    if (!confirm('Bu değişiklik geri alınsın mı?')) return;
                    b.disabled = true;
                    try {
                        await api('POST', `gecmis/${h.id}/geri-al`);
                        delete state.rows[h.tablo];
                        setMsg('Değişiklik geri alındı.', 'ok');
                        await loadHistory();
                    } catch (e) {
                        setMsg(e.message, 'err');
                        b.disabled = false;
                    }
                });
                head.append(b);
            }
            item.append(head, diffList(h));
            return item;
        }));
    } catch (e) {
        $('list').replaceChildren(el('div', 'ym-empty', 'Geçmiş alınamadı: ' + e.message));
    }
}

// --- Başlat ---
window.addEventListener('hashchange', () => showTab(location.hash.slice(1)));

(async () => {
    try {
        const [me, schema] = await Promise.all([api('GET', 'ben'), api('GET', 'sema')]);
        state.email = me.email;
        state.canEdit = !!me.duzenleyebilir;
        state.schema = schema.tablolar;
        $('whoami').textContent = me.email
            ? `${me.email} · ${state.canEdit ? 'düzenleme yetkisi var' : 'yalnızca görüntüleme'}`
            : 'oturum bilgisi yok';
        await showTab(location.hash.slice(1));
    } catch (e) {
        $('whoami').textContent = 'bağlantı yok';
        setMsg(e.message, 'err');
    }
})();
