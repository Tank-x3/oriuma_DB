/**
 * List Page Logic with Modal Details
 * キャラクター一覧画面の制御（モーダル表示版）
 */

let allCharacters = []; // Global store for loaded characters
let definitions = null;  // Global store for definitions
let tagDefinitions = null; // タグの分類の配列（シートの行の順）。読み込めるまで null
let activeFilters = { tags: [] }; // Filter state
let currentModalCharId = null; // 詳細画面に出しているキャラ
let listLoadCount = 0; // 読み込みの番号。後から始めた読み込みだけを使う
let hasLoadedList = false; // 一度でもキャラの一覧を読み込めたか

/**
 * 手元のタグが古くなったキャラ。ID → { state, saved }
 *   state: 'saving' 保存中 / 'loading' 読み直し中 / 'failed' 読み直せなかった
 *   saved: 保存できたと分かっているか
 */
const staleTags = new Map();

const RELOAD_LIMIT = 15000; // 読み直しの返事を待つ上限（ミリ秒）。ふだんは 2〜3 秒で返る

document.addEventListener('DOMContentLoaded', () => {
    setupModalEvents(); // 登録が重ならないよう、ここで 1 回だけ呼ぶ
    setupGuestTagEvents();
    setupProfileImageEvents();
    fetchNews();
    refreshList();
});

/**
 * キャラと、項目・タグの一覧を読み込んで表示する
 * 待つ上限は 1 つずつに付ける。タグの一覧の返事だけが来ないときに、キャラを出せるようにするため
 * @param {number} [limit] - 返事を待つ上限（ミリ秒）。省くと、呼んだ側が全体の上限を決める
 * @returns {Promise<{isLatest: boolean, tagsLoaded?: boolean}>} isLatest が偽なら、後から始まった読み込みに任せて何もしていない
 */
async function loadList(limit) {
    const loadNo = ++listLoadCount;
    const request = action => (limit ? withTimeLimit(callAPI(action), limit) : callAPI(action));
    let results;
    try {
        results = await Promise.all([
            request('getAllData'),
            request('getDefs'),
            request('getTagsDefs').catch(() => null) // タグの一覧だけ読めなくても、キャラは出す
        ]);
    } catch (e) {
        if (loadNo !== listLoadCount) return { isLatest: false };
        throw e;
    }
    if (loadNo !== listLoadCount) return { isLatest: false };
    const [dataRes, defsRes, tagsRes] = results;

    // すべて確かめてから書き換える。読めた一部だけが新しくなると、前の内容と混ざるため
    if (dataRes?.status !== 'success' || !Array.isArray(dataRes.list)) {
        throw new Error(dataRes?.message || 'キャラの一覧を読み込めませんでした。');
    }
    if (defsRes?.status !== 'success' || !Array.isArray(defsRes.defs)) {
        throw new Error(defsRes?.message || '項目の一覧を読み込めませんでした。'); // 項目の無い詳細画面を、黙って出さない
    }
    const newDefinitions = processDefs(defsRes.defs);
    const tagsLoaded = tagsRes?.status === 'success' && Array.isArray(tagsRes.defs);
    const newTagDefinitions = tagsLoaded ? processTagDefs(tagsRes.defs) : tagDefinitions;

    definitions = newDefinitions;
    tagDefinitions = newTagDefinitions;
    renderSearchFilter(tagDefinitions);
    allCharacters = dataRes.list;
    hasLoadedList = true;
    applyFilter(); // Initial render with filter
    return { isLatest: true, tagsLoaded };
}

/** タグの一覧を、シートの行の順の配列にする */
function processTagDefs(rows) {
    return rows.filter(row => row.col_id).map(row => ({
        colId: String(row.col_id),
        name: String(row.category_name || row.col_id),
        isFixed: !!row.is_fixed && String(row.is_fixed).toLowerCase() !== 'false', // サーバーと同じ見分け方
        items: [...new Set((Array.isArray(row.items) ? row.items : []).map(String))]
    }));
}

/* --- 一覧の読み込みと、タグの保存の後の読み直し --- */

function setTagsStale(id, state, saved = false) {
    staleTags.set(id, { state, saved });
    refreshDetailTags();
}

function clearTagsStale(id) {
    staleTags.delete(id);
    refreshDetailTags();
}

/**
 * 一覧を読み込む。画面を開いたとき・「読み込み直す」を押したとき・タグの保存の後に使う
 * 読み直しが終わるまで、古くなったキャラのタグは出さない（renderTagsSection）
 */
async function refreshList() {
    const isFirst = !hasLoadedList; // まだ何も出せていない。前の内容が残る読み直しとは、待ち方と文が違う
    showListNotice('');
    if (isFirst) showFirstLoading();
    staleTags.forEach(stale => { if (stale.state === 'failed') stale.state = 'loading'; });
    refreshDetailTags();

    let result = null;
    for (let i = 0; i < 2 && !result; i++) { // 返事が来ないことがあるので、1 回だけ自動でやり直す
        const loading = isFirst ? loadList(RELOAD_LIMIT) : withTimeLimit(loadList(), RELOAD_LIMIT);
        const loadNo = listLoadCount;
        try {
            result = await loading;
        } catch (e) {
            console.error(e);
            if (loadNo !== listLoadCount) return; // 後から始まった読み直しに任せる
        }
    }
    if (isFirst) document.getElementById('loading-view').style.display = 'none';
    if (!result) {
        listLoadCount++; // 伝えた後に遅れて届いた結果は使わない
        if (isFirst) {
            showFilterStatus('一覧を読み込めていないため、絞り込みを使えません。');
            showListNotice('一覧を読み込めませんでした。電波の状態を確かめるか、少し待ってから、読み込み直してください。');
            return;
        }
        staleTags.forEach(stale => { if (stale.state === 'loading') stale.state = 'failed'; });
        const isSaved = [...staleTags.values()].some(stale => stale.saved);
        showListNotice(`${isSaved ? 'タグは保存できましたが、' : ''}最新の内容を読み込めませんでした。一覧とタグでの絞り込みは、前に読み込んだときの内容です。`);
        refreshDetailTags();
        return;
    }
    if (!result.isLatest || isFirst) return; // 初めてのときにタグの一覧だけ読めなければ、絞り込みの欄で伝える（renderSearchFilter）

    staleTags.forEach((stale, id) => { if (stale.state === 'loading') staleTags.delete(id); });
    if (!result.tagsLoaded) showListNotice('タグの一覧の最新の内容を読み込めませんでした。新しく付いたタグが、絞り込みの選択肢に出ないことがあります。');
    refreshDetailTags();
}

function showFirstLoading() {
    document.getElementById('loading-view').style.display = 'block';
    showFilterStatus('ロード中...');
}

/** 絞り込みの選択肢の代わりに、今の状態を出す。選んだ条件も外す（見えない条件が効いたままにならないように） */
function showFilterStatus(text) {
    activeFilters.tags = [];
    document.getElementById('search-tags-container').replaceChildren();
    const status = document.getElementById('search-tags-loading');
    status.textContent = text;
    status.style.display = 'block';
}

/** 一覧の上に、読み込み直すボタンの付いた知らせを出す。空の文字で消す */
function showListNotice(text) {
    const notice = document.getElementById('list-notice');
    notice.replaceChildren();
    notice.style.display = text ? 'block' : 'none';
    if (text) notice.append(createElement('p', '', text), createReloadButton());
}

function createReloadButton() {
    const btn = createElement('button', 'btn btn-secondary btn-sm', '読み込み直す');
    btn.onclick = refreshList;
    return btn;
}

/** 詳細画面を開いていれば、タグの欄だけを今の状態に合わせる */
function refreshDetailTags() {
    if (document.getElementById('char-modal').style.display !== 'flex') return;
    const char = allCharacters.find(c => c.id === currentModalCharId);
    if (char) document.querySelector('#modal-body .detail-tags').replaceWith(renderTagsSection(char));
    else closeModal(); // 読み直したら、いなくなっていた
}

async function fetchNews() {
    const ticker = document.getElementById('news-ticker');
    if (!ticker) return;

    try {
        const res = await callAPI('getNews');
        if (res.status === 'success' && res.news && Array.isArray(res.news) && res.news.length > 0) {

            const newsList = createElement('ul', 'news-list');

            res.news.forEach(item => {
                const row = createElement('li', 'news-item');
                row.append(createElement('span', 'news-date', item.date || '---'), ' ');
                if (item.label) row.append(createElement('span', 'news-label', item.label), ' '); // e.g. [Info]
                row.append(createElement('span', 'news-message', item.message || ''));
                newsList.append(row);
            });

            ticker.replaceChildren(newsList);
            ticker.style.display = 'block';
            ticker.className = 'news-ticker-area';
        }
    } catch (e) {
        console.warn('News fetch failed:', e);
    }
}

/**
 * Convert API defs array to usable object map (Copied/Adapted from register.js logic)
 */
function processDefs(defsArray) {
    const defs = {};
    defsArray.forEach(row => {
        if (row.col_id && row.items) {
            defs[row.col_id] = {
                title: row.category_name || row.col_id,
                items: row.items.map(itemStr => ({
                    key: itemStr,
                    label: itemStr
                }))
            };
        }
    });
    return defs;
}

/**
 * リスト描画
 */
function renderList(container, list) {
    container.innerHTML = '';

    if (list.length === 0) {
        container.innerHTML = '<p class="text-center" style="grid-column: 1 / -1;">登録データがまだありません。</p>';
        return;
    }

    list.forEach((item, index) => {
        const card = document.createElement('div');
        card.className = 'char-card fade-in';
        // Pass character ID to openModal
        card.onclick = () => openModal(item.id);

        const imgArea = createElement('div', 'card-img');
        imgArea.append(createCharImage(item, 'card', { lazy: true, showBroken: true }));

        const info = createElement('div', 'card-info');
        info.append(
            createElement('h3', '', item.name),
            createElement('p', 'sub-text', `更新: ${formatDate(item.updated_at)}`)
        );

        card.append(imgArea, info);
        container.appendChild(card);
    });
}



/* --- Search Logic --- */

/**
 * 絞り込みの選択欄を作る。読み直しで作り直すときも、選んだ条件の印を残す
 * @param {Array|null} defs タグの分類。null は読み込めなかったとき
 */
function renderSearchFilter(defs) {
    const container = document.getElementById('search-tags-container');
    const loading = document.getElementById('search-tags-loading');
    if (loading) loading.style.display = 'none';
    if (!container) return;

    const keyOf = (catId, name) => JSON.stringify([catId, name]);
    const selected = new Map(); // 選んでいた条件
    container.querySelectorAll('input[type="checkbox"]:checked').forEach(c => {
        selected.set(keyOf(c.dataset.catId, c.value), { catId: c.dataset.catId, name: c.value });
    });

    container.innerHTML = '';
    if (!defs) {
        container.append(createElement('p', 'form-notice', 'タグの一覧を読み込めなかったため、絞り込みを使えません。ページを読み込み直してください。'));
    }

    const addGroup = (titleText, chips) => {
        const group = document.createElement('div');
        group.className = 'search-tag-group';
        group.style.marginBottom = '10px';

        const title = document.createElement('h5');
        title.textContent = titleText;
        title.style.margin = '0 0 5px 0';
        title.style.fontSize = '0.9rem';

        const chipsArea = document.createElement('div');
        chipsArea.style.display = 'flex';
        chipsArea.style.flexWrap = 'wrap';
        chipsArea.style.gap = '5px';
        chips.forEach(({ catId, name }) => {
            const key = keyOf(catId, name);
            chipsArea.append(createSearchChip(catId, name, selected.has(key)));
            selected.delete(key);
        });

        group.append(title, chipsArea);
        container.append(group);
    };

    (defs || []).forEach(cat => addGroup(cat.name, cat.items.map(name => ({ catId: cat.colId, name }))));
    // 選んだ後に一覧から外れたタグ。効いている条件が見えなくならないように残す
    if (selected.size > 0) addGroup('一覧に無いタグ', [...selected.values()]);

    // Clear Button
    const btnClear = document.getElementById('btn-clear-search');
    if (btnClear) {
        btnClear.onclick = () => {
            container.querySelectorAll('input[type="checkbox"]').forEach(c => {
                c.checked = false;
                paintSearchChip(c);
            });
            updateFilters();
        };
    }
}

function createSearchChip(catId, name, isChecked) {
    const label = document.createElement('label');
    label.className = 'search-tag-chip';
    // Inline basic style, move to CSS later
    label.style.border = '1px solid #ccc';
    label.style.borderRadius = '12px';
    label.style.padding = '2px 8px';
    label.style.fontSize = '0.85rem';
    label.style.cursor = 'pointer';

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.value = name;
    chk.dataset.catId = catId;
    chk.checked = isChecked;
    chk.style.display = 'none'; // Hide native checkbox
    chk.onchange = () => {
        paintSearchChip(chk);
        updateFilters();
    };

    label.append(chk, name);
    if (isChecked) paintSearchChip(chk);
    return label;
}

function paintSearchChip(chk) {
    const style = chk.parentElement.style;
    style.backgroundColor = chk.checked ? 'var(--primary-color, #eebf00)' : 'transparent';
    style.color = chk.checked ? '#fff' : 'inherit';
    style.borderColor = chk.checked ? 'transparent' : '#ccc';
}

function updateFilters() {
    // Collect checked tags
    const checked = [];
    document.querySelectorAll('#search-tags-container input[type="checkbox"]:checked').forEach(c => {
        checked.push(c.value);
    });
    activeFilters.tags = checked;
    applyFilter();
}

function applyFilter() {
    if (!hasLoadedList) return; // 読み込めていないのに「登録データがまだありません」と出さない
    const grid = document.getElementById('character-grid');

    let filtered = allCharacters;

    // Tag Filter (AND Logic)
    if (activeFilters.tags.length > 0) {
        filtered = filtered.filter(char => {
            if (!char.tags_json) return false;
            // Flatten char tags
            const charTagNames = new Set();
            Object.values(char.tags_json).forEach(list => {
                if (Array.isArray(list)) list.forEach(t => charTagNames.add(String(t.name)));
            });

            // Check if ALL selected tags are present
            return activeFilters.tags.every(filterTag => charTagNames.has(filterTag));
        });
    }

    renderList(grid, filtered);
}


/* --- Modal Logic --- */

function setupModalEvents() {
    const editBtn = document.getElementById('btn-modal-edit');

    // Use UI Helper for Main Modal
    UI.setupModalClosers('char-modal', closeModal);

    // Edit Button Action
    if (editBtn) {
        editBtn.addEventListener('click', () => {
            // ... existing edit logic
            if (currentModalCharId) {
                window.location.href = `register.html?id=${encodeURIComponent(currentModalCharId)}`;
            }
        });
    }

    const guestModal = document.getElementById('guest-tag-modal');
    // Esc で、いちばん手前の画面だけを閉じる
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        // 日本語入力の変換を取り消す Esc では閉じない（Safari は isComposing だけでは見分けられず、keyCode が 229 になる）
        if (e.isComposing || e.keyCode === 229) return;

        if (profileImageDialog().open) {
            closeProfileImage();
        } else if (guestModal.style.display === 'flex') {
            closeGuestModal();
        } else if (document.getElementById('char-modal').style.display === 'flex') {
            closeModal();
        }
    });
}

function openModal(id) {
    const charData = allCharacters.find(c => c.id === id);
    if (!charData) return;

    currentModalCharId = charData.id; // Store ID

    const modal = document.getElementById('char-modal');
    const body = document.getElementById('modal-body');

    // Build Content
    body.replaceChildren(...renderModalContent(charData));

    // Show
    modal.style.display = 'flex'; // Flex for centering
    UI.lockScroll(); // Lock Body Scroll
    UI.resetScroll('modal-body'); // Reset Scroll Position
}

function closeModal() {
    closeProfileImage(); // 読み直しでキャラがいなくなったときに、画像の画面だけが残らないようにする
    const modal = document.getElementById('char-modal');
    modal.style.display = 'none';
    UI.unlockScroll(); // Unlock Body Scroll
}

/**
 * プロフィールの内容を、出す順に並べる。詳細画面と、画像での保存（profile-image.js）の両方で使う
 * @returns {{name: string, subNames: string[], trainer: string, sections: {title: string, rows: {label: string, value: *}[]}[], tags: Object[]}}
 *   sections には、値のある項目が 1 つも無い分類も入る
 */
function getProfileContent(data) {
    const isEnMain = (data.is_en_main === true || data.is_en_main === 'true');
    const sections = [];

    if (definitions) {
        // Order: ext_001, ext_002, ext_003
        ['ext_001', 'ext_002', 'ext_003'].forEach(catKey => {
            const catDef = definitions[catKey];
            const catData = data[catKey]; // Expecting object { height: "...", ... }
            if (!catDef || !catData) return;

            const rows = catDef.items.filter(item => catData[item.key]).map(item => ({ label: item.label, value: catData[item.key] }));

            // 自由項目。項目名だけのものも保存されているので、値のあるものだけを出す
            if (catKey === 'ext_003' && Array.isArray(catData.free)) {
                catData.free.forEach(({ label, value }) => {
                    if (String(value ?? '').trim()) rows.push({ label, value });
                });
            }
            sections.push({ title: catDef.title, rows });
        });
    }

    return {
        name: data.name,
        subNames: [isEnMain ? data.name_kana : data.name_en, data.name_hk].filter(Boolean),
        trainer: `Trainer: ${data.trainer_name || '未設定'}`,
        sections,
        tags: getProfileTags(data)
    };
}

function getProfileTags(data) {
    return Object.values(data.tags_json || {}).filter(Array.isArray).flat();
}

/**
 * モーダル内コンテンツ生成
 * @returns {HTMLElement[]} - 上から順に並べる要素
 */
function renderModalContent(data) {
    const content = getProfileContent(data);

    // --- Header ---
    const header = createElement('div', 'modal-header-area');

    const thumb = createElement('div', 'modal-thumb');
    thumb.append(createCharImage(data, 'thumb', { showBroken: true }));

    const titleBlock = createElement('div', 'modal-title-block');
    titleBlock.append(
        createElement('h2', '', content.name),
        ...content.subNames.map(subName => createElement('p', 'text-sub', subName)),
        createElement('p', 'trainer-badge', content.trainer));

    header.append(thumb, titleBlock);

    // --- Details ---
    const details = createElement('div', 'modal-details');
    content.sections.forEach(({ title, rows }) => {
        const body = createElement('tbody');
        rows.forEach(({ label, value }) => {
            const tr = createElement('tr');
            tr.append(createElement('th', '', label), createElement('td', '', value));
            body.append(tr);
        });
        const table = createElement('table', 'detail-table');
        table.append(body);
        const section = createElement('div', 'detail-section');
        section.append(createElement('h3', '', title), table);
        details.append(section);
    });

    details.append(renderTagsSection(data));

    return [header, createElement('hr'), details];
}

/**
 * 詳細画面のタグの欄を作る
 */
function renderTagsSection(data) {
    const section = createElement('div', 'detail-section detail-tags');
    section.style.marginTop = '20px';
    section.append(createElement('h3', '', '🏷️ タグ'));

    // 手元のタグが古いと分かっている間は、タグも編集のボタンも出さない
    const stale = staleTags.get(data.id);
    if (stale) {
        section.append(createElement('p', 'detail-tags-status', {
            saving: 'タグを保存しています...',
            loading: '最新のタグを読み込んでいます...',
            failed: `${stale.saved ? 'タグは保存できましたが、' : ''}最新のタグを読み込めませんでした。`
        }[stale.state]));
        if (stale.state === 'failed') section.append(createReloadButton());
        return section;
    }

    const tagArea = createElement('div', 'tag-display-area');
    tagArea.style.marginBottom = '10px';
    tagArea.append(...getProfileTags(data).map(createTagChip));
    if (!tagArea.hasChildNodes()) {
        const empty = createElement('span', '', 'タグは設定されていません');
        empty.style.color = '#999';
        empty.style.fontSize = '0.9rem';
        tagArea.append(empty);
    }
    section.append(tagArea);

    // Guest Edit Button
    if (data.is_tag_locked === true || data.is_tag_locked === 'true') {
        const locked = createElement('p', '', '🔒 このキャラクターのタグ編集はロックされています');
        locked.style.fontSize = '0.8rem';
        locked.style.color = '#888';
        section.append(locked);
    } else {
        const editBtn = createElement('button', 'btn btn-secondary btn-sm', '🏷️ タグを編集 (閲覧者用)');
        editBtn.onclick = () => openGuestTagEditor(data.id);
        section.append(editBtn);
    }

    return section;
}

/** タグに出す文字。オーナータグには印を付ける */
function tagText(tag) {
    return `${tag.type === 'owner' ? '👑 ' : ''}${tag.name}`;
}

/** タグ 1 つ分の表示を作る */
function createTagChip(tag) {
    return createElement('span', tag.type === 'owner' ? 'tag-chip owner' : 'tag-chip guest', tagText(tag));
}
