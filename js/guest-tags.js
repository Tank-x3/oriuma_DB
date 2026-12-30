/**
 * ゲストのタグ編集
 * list.js と一緒に list.html で使う（allCharacters・tagDefinitions・staleTags・refreshList は list.js にある）
 *
 * 保存では、開いたときと比べて足した分・消した分だけを送る（docs/specs/api-spec.md §4）。
 * 全体を送ると、開いた後にほかの人が付けたタグが消えるため。
 */

/**
 * 編集中の内容。タグは名前（前後の空白を除いたもの）で見分ける
 *   owners    : 名前 → 表示する文字。オーナータグ（外せない）
 *   original  : 名前 → 表示する文字。開いたときに付いていたゲストタグ
 *   guests    : 名前 → { label, colId }。今選んでいるゲストタグ
 *   typed     : 名前 → 選択肢の要素。打ち込んで足した、どの分類にも無かったタグ
 */
let guestEdit = null;
let isSavingGuestTags = false;
const SAVE_LIMIT = 45000; // 保存の返事を待つ上限（ミリ秒）。過ぎたら、保存できたか分からないものとして扱う

const GUEST_SAVE_ERRORS = {
    locked: 'オーナーがタグをロックしたため、保存できませんでした。',
    notFound: 'キャラクターが見つからないため、保存できませんでした。削除された可能性があります。',
    busy: 'ほかの人の保存と重なって混み合っているため、保存できませんでした。少し待ってから、もう一度「保存する」を押してください。',
    category: '追加できないタグが含まれているため、保存できませんでした。追加したタグを外して、もう一度お試しください。',
    network: '通信できず、保存できたか確かめられませんでした。選んだ内容は残っています。電波の状態を確かめて、もう一度「保存する」を押してください（同じタグが二重に付くことはありません）。',
    unknown: '保存できませんでした。選んだ内容は残っています。少し待ってから、もう一度お試しください。'
};

const guestTagKey = name => String(name ?? '').trim();
const isGuestModalOpen = () => document.getElementById('guest-tag-modal').style.display === 'flex';

function setupGuestTagEvents() {
    UI.setupModalClosers('guest-tag-modal', closeGuestModal);
    document.getElementById('btn-cancel-guest-tags').onclick = closeGuestModal;
    document.getElementById('btn-save-guest-tags').onclick = submitGuestTags;
}

/* --- 開く・閉じる --- */

function openGuestTagEditor(charId) {
    if (isSavingGuestTags) {
        alert('前に変えたタグを保存しています。終わってから、もう一度お試しください。');
        return;
    }
    const char = allCharacters.find(c => c.id === charId);
    if (!char || staleTags.has(charId)) return;

    guestEdit = { id: charId, owners: new Map(), original: new Map(), guests: new Map(), typed: new Map() };
    Object.entries(char.tags_json || {}).forEach(([colId, list]) => {
        if (!Array.isArray(list)) return;
        list.forEach(tag => {
            const key = guestTagKey(tag?.name);
            if (!key) return;
            if (tag.type === 'owner') {
                guestEdit.owners.set(key, String(tag.name));
            } else {
                guestEdit.original.set(key, String(tag.name));
                guestEdit.guests.set(key, { label: String(tag.name), colId });
            }
        });
    });

    renderGuestTagEditor();
    showGuestNotice('');
    showGuestModal();
    UI.resetScroll('guest-tag-scroll');
}

function showGuestModal() {
    document.getElementById('char-modal').style.display = 'none';
    document.getElementById('guest-tag-modal').style.display = 'flex';
    UI.lockScroll();
}

function closeGuestModal() {
    document.getElementById('guest-tag-modal').style.display = 'none';
    UI.unlockScroll();
}

/** 画面の下に知らせを出す。空の文字で消す */
function showGuestNotice(text) {
    const notice = document.getElementById('guest-tag-notice');
    notice.textContent = text;
    notice.style.display = text ? 'block' : 'none';
}

/* --- 表示 --- */

/** その名前のタグがある分類のうち、シートで一番上のもの */
function findTagCategoryByName(key) {
    return (tagDefinitions || []).find(cat => cat.items.some(item => guestTagKey(item) === key));
}

function renderGuestTagEditor() {
    const container = document.getElementById('guest-tag-editor-container');
    const current = createElement('div', 'guest-current-tags');
    current.id = 'guest-current-tags';
    container.replaceChildren(createElement('h4', 'tag-cat-title', '付いているタグ'), current);

    if (!tagDefinitions) {
        container.append(createElement('p', 'form-notice', 'タグの一覧を読み込めなかったため、今はタグを付けられません。付いているゲストタグを外すことはできます。付けるときは、ページを読み込み直してください。'));
        syncGuestTagEditor();
        return;
    }

    tagDefinitions.forEach(cat => {
        const { group, chips } = createGuestTagGroup(cat.name);
        cat.items.forEach(item => { if (guestTagKey(item)) chips.append(createGuestTagOption(item, cat.colId)); });
        if (!cat.isFixed) group.append(createGuestTagInput(cat, chips));
        container.append(group);
    });

    // 一覧に無いタグも、外した後に選び直せるように並べる
    const unlisted = [...new Map([...guestEdit.original, ...guestEdit.owners])].filter(([key]) => !findTagCategoryByName(key));
    if (unlisted.length > 0) {
        const { group, chips } = createGuestTagGroup('一覧に無いタグ');
        unlisted.forEach(([key, label]) => chips.append(createGuestTagOption(label, guestEdit.guests.get(key)?.colId)));
        container.append(group);
    }
    syncGuestTagEditor();
}

function createGuestTagGroup(title) {
    const group = createElement('div', 'tag-category-group guest-tag-group');
    const chips = createElement('div', 'guest-tag-options');
    group.append(createElement('h4', 'tag-cat-title', title), chips);
    return { group, chips };
}

/** 選んで付け外しする選択肢を作る */
function createGuestTagOption(label, colId) {
    const key = guestTagKey(label);
    const option = createElement('label', 'tag-select-chip');
    option.dataset.key = key;
    const chk = createElement('input');
    chk.type = 'checkbox';
    chk.onchange = () => {
        showGuestNotice('');
        if (chk.checked) attachGuestTag(label, colId); else guestEdit.guests.delete(key);
        syncGuestTagEditor();
    };
    option.append(chk, createElement('span', '', guestEdit.owners.has(key) ? `👑 ${label}` : label));
    return option;
}

/** 打ち込む欄を作る */
function createGuestTagInput(cat, chips) {
    const row = createElement('div', 'form-group guest-tag-input-row');
    const input = createElement('input', 'form-control guest-tag-input');
    input.type = 'text';
    input.placeholder = '新しいタグを入力';
    input.setAttribute('aria-label', `${cat.name}に足すタグ`);
    const add = () => addTypedGuestTag(cat, input, chips);
    input.onkeydown = e => {
        // 日本語入力の変換を決める Enter では追加しない（Safari は keyCode が 229 になる）
        if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        add();
    };
    const btn = createElement('button', 'btn btn-secondary btn-sm guest-tag-add', '追加');
    btn.type = 'button';
    btn.onclick = add;
    row.append(input, btn);
    return row;
}

/** 選んでいる内容に合わせて、付いているタグとチェックを出し直す。同じ名前の選択肢は、すべて同じ状態になる */
function syncGuestTagEditor() {
    const chips = [...guestEdit.owners.values()].map(name => createTagChip({ name, type: 'owner' }));
    guestEdit.guests.forEach(({ label }, key) => {
        const chip = createTagChip({ name: label, type: 'guest' });
        const del = createElement('button', 'tag-del-btn', '×');
        del.type = 'button';
        del.setAttribute('aria-label', `${label}を外す`);
        del.onclick = () => {
            showGuestNotice('');
            guestEdit.guests.delete(key);
            syncGuestTagEditor();
        };
        chip.append(del);
        chips.push(chip);
    });
    document.getElementById('guest-current-tags').replaceChildren(
        ...(chips.length > 0 ? chips : [createElement('p', 'guest-tags-empty', 'タグはありません')]));

    document.querySelectorAll('#guest-tag-editor-container .tag-select-chip').forEach(option => {
        const isOwner = guestEdit.owners.has(option.dataset.key);
        const isOn = isOwner || guestEdit.guests.has(option.dataset.key);
        const chk = option.querySelector('input');
        chk.checked = isOn;
        chk.disabled = isOwner;
        option.classList.toggle('selected', isOn);
        option.classList.toggle('owner', isOwner);
    });
}

/* --- 付ける --- */

function attachGuestTag(label, colId) {
    const key = guestTagKey(label);
    guestEdit.guests.set(key, {
        label: guestEdit.original.get(key) ?? label,
        colId: findTagCategoryByName(key)?.colId ?? colId
    });
}

/** 打ち込まれたタグを足す。どれかの分類に既にある名前なら、そのタグを選んだのと同じにする（FR-063） */
function addTypedGuestTag(cat, input, chips) {
    const name = guestTagKey(input.value);
    input.value = '';
    showGuestNotice('');
    if (!name) return;
    if (guestEdit.owners.has(name) || guestEdit.guests.has(name)) {
        showGuestNotice(`「${name}」は、もう付いています。`);
        return;
    }

    const existing = findTagCategoryByName(name);
    if (existing && existing.colId !== cat.colId) {
        showGuestNotice(`「${name}」は「${existing.name}」にあるタグなので、そちらを選びました。`);
    } else if (!existing && !guestEdit.original.has(name)) {
        guestEdit.typed.get(name)?.remove(); // 別の分類に打ち込んで外した後なら、今の分類に移す
        const option = createGuestTagOption(name, cat.colId);
        guestEdit.typed.set(name, option);
        chips.append(option);
    }
    attachGuestTag(name, cat.colId);
    syncGuestTagEditor();
}

/* --- 保存 --- */

/** 開いたときと比べて、足した分・消した分 */
function collectGuestTagChanges() {
    const { original, guests } = guestEdit;
    return {
        add: [...guests].filter(([key]) => !original.has(key)).map(([key, tag]) => ({ col_id: tag.colId, name: key })),
        remove: [...original.keys()].filter(key => !guests.has(key)).map(key => ({ name: key }))
    };
}

/** サーバーから返った失敗の理由を見分ける（api-spec.md §1） */
function guestSaveErrorKind(message) {
    if (message.includes('Tags are locked by owner')) return 'locked';
    if (message.includes('Character not found')) return 'notFound';
    if (message.includes('Invalid tag category')) return 'category';
    if (/\bBusy\b/.test(message)) return 'busy';
    return 'unknown';
}

function guestSaveErrorText(kind, message) {
    // サーバーが日本語の文で断ったときは、その文を伝える。英語の内部の言葉が混じるものは出さない
    const text = message.replace(/^(Error:\s*)+/, '');
    if (kind === 'unknown' && /[ぁ-ん]/.test(text) && !/[A-Za-z]{2,}/.test(text)) return text;
    return GUEST_SAVE_ERRORS[kind];
}

function setGuestSaving(on) {
    isSavingGuestTags = on;
    const btn = document.getElementById('btn-save-guest-tags');
    btn.textContent = on ? '保存中...' : '保存する';
    btn.disabled = on;
    document.getElementById('guest-tag-editor-container').disabled = on;
}

async function submitGuestTags() {
    if (isSavingGuestTags) return;

    const pending = [...document.querySelectorAll('.guest-tag-input')].find(input => guestTagKey(input.value));
    if (pending) {
        showGuestNotice(`「${guestTagKey(pending.value)}」が、まだ追加されていません。付けるときは「追加」を押し、付けないときは文字を消してから保存してください。`);
        pending.focus();
        return;
    }
    const changes = collectGuestTagChanges();
    if (changes.add.length === 0 && changes.remove.length === 0) {
        showGuestNotice('タグは変わっていないため、保存していません。');
        return;
    }

    const id = guestEdit.id;
    showGuestNotice('');
    setGuestSaving(true);
    setTagsStale(id, 'saving');

    let kind = null;
    let message = '';
    try {
        const res = await withTimeLimit(callAPI('updateGuestTags', { id, tag_changes: changes }), SAVE_LIMIT);
        if (res?.status !== 'success') {
            message = String(res?.message ?? '');
            kind = guestSaveErrorKind(message);
        }
    } catch (e) {
        kind = 'network'; // 届いたかどうかは分からない
    }
    setGuestSaving(false);

    if (!kind) {
        if (isGuestModalOpen()) closeGuestModal();
        setTagsStale(id, 'loading', true);
        refreshList();
        alert('タグを更新しました！');
        return;
    }

    if (!isGuestModalOpen()) showGuestModal(); // 保存中に閉じられていても、選んだ内容でやり直せるようにする
    showGuestNotice(guestSaveErrorText(kind, message));
    if (['locked', 'notFound', 'network'].includes(kind)) {
        // 手元の内容が今と違うと分かったか、分からなくなったので、読み直す
        setTagsStale(id, 'loading');
        refreshList();
    } else {
        clearTagsStale(id);
    }
}
