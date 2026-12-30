/**
 * 登録・編集画面のタグの欄
 * register.js と一緒に register.html で使う（isPlainObject は register.js にある）
 *
 * 編集では、開いたときと比べて足した分・消した分・承認した分だけを送る（docs/specs/api-spec.md §4）。
 * 全体を送ると、開いた後にほかの人が付け外ししたタグが元に戻るため。
 */

/**
 * タグの欄の今の状態
 *   isLinked : 同じ名前のタグを、分類をまたいで 1 つとして扱うか。
 *              編集と、ゲストタグのある控えで真。ふつうの新規登録では、今までどおり分類ごとに別に扱う
 *   tags     : 見分ける文字 → { name, colId, saved, hasOwner, hasGuest, choice }
 *                saved  : 元から付いていたもの [{ colId, name, isGuest }]。同じ名前が重複していれば 2 つ以上
 *                choice : 'keep' 元のまま / 'owner' オーナータグにする / 'off' 外す
 *   doubtful : 送ったが、届いたか分からない変更のあるタグ。見分ける文字 → { name, colId }
 */
let tagEdit = null;

const GUEST_CHOICES = [['keep', 'そのまま'], ['owner', '承認'], ['off', '削除']];

const trimTagName = name => String(name ?? '').trim();
const tagKeyOf = (colId, name) => (tagEdit.isLinked ? trimTagName(name) : JSON.stringify([colId, name]));

/** その状態で保存すると、オーナータグとして付いているか */
const isOwnerTagOn = tag => tag.choice === 'owner' || (tag.choice === 'keep' && tag.hasOwner);

/** 付いているタグを { colId, name, isGuest } の並びにする */
function readSavedTags(tagsJson, isEditing) {
    return Object.entries(isPlainObject(tagsJson) ? tagsJson : {}).flatMap(([colId, list]) =>
        (Array.isArray(list) ? list : []).map(tag => {
            const isObject = isPlainObject(tag);
            const name = isObject ? tag.name : tag;
            // 控えでは、種類の書かれていないタグを、今までどおりオーナータグとして扱う
            const isGuest = isObject && (isEditing ? tag.type !== 'owner' : tag.type === 'guest');
            return { colId, name: String(name ?? ''), isGuest };
        }).filter(tag => tag.name !== ''));
}

/* --- 表示 --- */

/**
 * タグの欄を作る
 * @param {HTMLElement} container
 * @param {Map} defs - タグの一覧
 * @param {Object} tagsJson - 編集するキャラか、控えの JSON のタグ
 * @param {boolean} isEditing - 登録済みのキャラの編集か
 */
function renderTagSection(container, defs, tagsJson, isEditing) {
    const saved = readSavedTags(tagsJson, isEditing);
    const hasGuests = saved.some(tag => tag.isGuest);
    tagEdit = { container, defs, isLinked: isEditing || hasGuests, tags: new Map(), doubtful: new Map() };

    saved.forEach(tag => {
        const key = tagKeyOf(tag.colId, tag.name);
        if (!key) return;
        const entry = getTagEntry(key, tag.name, tag.colId);
        entry.saved.push(tag);
        if (tag.isGuest) entry.hasGuest = true; else entry.hasOwner = true;
    });

    container.replaceChildren();
    if (hasGuests) {
        container.append(createGuestTagBox(), createElement('h4', 'owner-tags-title', '👑 オーナータグ'));
    }

    const colIds = new Set(defs.keys());
    saved.forEach(tag => { if (!tag.isGuest) colIds.add(tag.colId); }); // 一覧から分類ごと外れたタグ
    colIds.forEach(colId => container.append(createOwnerTagGroup(colId, saved)));
    syncTagSection();
}

/** 見分ける文字のタグを取り出す。まだ無ければ作る */
function getTagEntry(key, name, colId) {
    if (!tagEdit.tags.has(key)) {
        tagEdit.tags.set(key, { name, colId, saved: [], hasOwner: false, hasGuest: false, choice: 'keep' });
    }
    return tagEdit.tags.get(key);
}

const tagCategoryTitle = colId => tagEdit.defs.get(colId)?.title ?? `一覧に無い分類（${colId}）`;

/** ゲストが付けたタグの欄。1 つずつ、そのまま・承認・削除を選ぶ */
function createGuestTagBox() {
    const box = createElement('div', 'tag-category-group guest-review');
    box.append(
        createElement('h4', 'tag-cat-title', 'ゲストが付けたタグ'),
        createElement('p', 'guest-review-help', '「承認」を選ぶと、オーナータグ（👑）になります。「そのまま」なら、ゲストタグのまま残ります。')
    );
    let rowNo = 0;
    tagEdit.tags.forEach((tag, key) => {
        if (!tag.hasGuest) return;
        const row = createElement('fieldset', 'guest-review-row');
        row.dataset.key = key;
        const legend = createElement('legend', 'guest-review-name');
        const guestColId = tag.saved.find(t => t.isGuest).colId;
        legend.append(
            createElement('span', 'guest-review-tag', tag.name),
            createElement('span', 'guest-review-category', tagCategoryTitle(guestColId))
        );
        const choices = createElement('div', 'guest-review-choices');
        GUEST_CHOICES.forEach(([value, text]) => {
            const label = createElement('label', `guest-review-choice ${value}`);
            const radio = createElement('input');
            radio.type = 'radio';
            radio.name = `guest_choice_${rowNo}`;
            radio.value = value;
            radio.addEventListener('change', () => {
                tag.choice = value;
                syncTagSection();
            });
            label.append(radio, createElement('span', '', text));
            choices.append(label);
        });
        rowNo++;
        row.append(legend, choices);
        if (tag.hasOwner) {
            row.append(createElement('p', 'guest-review-note', '同じ名前のオーナータグも付いています。「削除」を選ぶと、両方が外れます。'));
        }
        box.append(row);
    });
    return box;
}

/** 分類ごとの、オーナータグを選ぶ欄。一覧に無いタグも、選択肢として出す */
function createOwnerTagGroup(colId, saved) {
    const cat = tagEdit.defs.get(colId);
    const items = cat ? cat.items : [];
    const names = saved.filter(tag => tag.colId === colId && !tag.isGuest).map(tag => tag.name);

    const group = createElement('div', 'tag-category-group');
    group.style.marginBottom = '15px';
    group.dataset.colId = colId;

    const title = createElement('h4', 'tag-cat-title', tagCategoryTitle(colId));
    title.style.fontSize = '0.95rem';
    title.style.marginBottom = '5px';
    title.style.borderBottom = '1px solid #eee';

    const chips = createElement('div', 'tag-chips-select-area');
    chips.style.display = 'flex';
    chips.style.flexWrap = 'wrap';
    chips.style.gap = '8px';
    new Set([...items, ...names]).forEach(name => {
        if (tagKeyOf(colId, name)) chips.append(createOwnerTagOption(colId, name, !items.includes(name)));
    });
    group.append(title, chips);

    // Free Input (For is_fixed: false)
    if (cat && !cat.isFixed) {
        const area = createElement('div', 'tag-free-input-area');
        area.style.marginTop = '8px';
        const ta = createElement('textarea', 'form-control');
        ta.placeholder = "追加したいタグを入力 (改行区切り)";
        ta.style.width = '100%';
        ta.style.fontSize = '0.9rem';
        ta.rows = 2;
        const note = createElement('p', 'tag-typed-note');
        note.setAttribute('role', 'status');
        ta.addEventListener('change', () => approveTypedGuestTags(ta, note));
        area.append(ta, note);
        group.append(area);
    }
    return group;
}

function createOwnerTagOption(colId, name, isUnlisted) {
    const key = tagKeyOf(colId, name);
    const label = createElement('label', 'tag-select-chip');
    label.dataset.key = key;
    const chk = createElement('input');
    chk.type = 'checkbox';
    chk.value = name;
    chk.style.marginRight = '4px';
    chk.addEventListener('change', () => {
        setOwnerTag(getTagEntry(key, name, colId), chk.checked);
        syncTagSection();
    });
    label.append(chk, name);
    if (isUnlisted) label.append(createElement('span', 'badge-unlisted', '一覧に無いタグ'));
    return label;
}

/** オーナータグの欄での付け外し。外したときに元がゲストタグだけなら、ゲストタグのまま残す */
function setOwnerTag(tag, isOn) {
    if (isOn) tag.choice = tag.hasOwner ? 'keep' : 'owner';
    else tag.choice = tag.hasOwner ? 'off' : 'keep';
}

/** 選んでいる内容に合わせて、チェックと印を出し直す。同じ名前のものは、すべて同じ状態になる */
function syncTagSection() {
    tagEdit.container.querySelectorAll('.tag-select-chip').forEach(label => {
        const tag = tagEdit.tags.get(label.dataset.key);
        label.querySelector('input').checked = !!tag && isOwnerTagOn(tag);
    });
    tagEdit.container.querySelectorAll('.guest-review-row').forEach(row => {
        const { choice } = tagEdit.tags.get(row.dataset.key);
        row.dataset.choice = choice;
        row.querySelectorAll('input').forEach(radio => { radio.checked = radio.value === choice; });
    });
}

/* --- 打ち込んだタグ --- */

const typedLines = ta => ta.value.split('\n').map(line => line.trim()).filter(Boolean);

/** ゲストタグと同じ名前が打ち込まれたら、そのゲストタグの承認に置き換える（FR-063） */
function approveTypedGuestTags(ta, note) {
    note.textContent = '';
    if (!tagEdit.isLinked) return;
    const isGuestName = line => !!tagEdit.tags.get(line.trim())?.hasGuest;
    const names = [...new Set(typedLines(ta).filter(isGuestName))];
    if (names.length === 0) return;

    names.forEach(name => { tagEdit.tags.get(name).choice = 'owner'; });
    ta.value = ta.value.split('\n').filter(line => !isGuestName(line)).join('\n');
    note.textContent = `${names.map(name => `「${name}」`).join('')}はゲストが付けたタグなので、上の欄で「承認」を選びました。`;
    syncTagSection();
}

/* --- 送る内容 --- */

/**
 * 画面の内容から、送る内容と控えに入れる内容を作る
 * @returns {{ tagsJson: Object, changes: Object|null }}
 *   tagsJson: 保存した後のタグの全体（種類の区別つき） / changes: 開いたときから変わった分。無ければ null
 */
function collectTags() {
    // 離れる前に保存されて、まだ承認に置き換えていない分
    tagEdit.container.querySelectorAll('.tag-free-input-area').forEach(area => {
        approveTypedGuestTags(area.querySelector('textarea'), area.querySelector('.tag-typed-note'));
    });

    // オーナータグとして付ける、元は付いていなかったタグ。画面に並んでいる順にする
    const added = new Map();
    const typed = new Set();
    tagEdit.container.querySelectorAll('.tag-category-group[data-col-id]').forEach(group => {
        const colId = group.dataset.colId;
        const add = (key, name) => {
            if (!tagEdit.tags.get(key)?.saved.length && !added.has(key)) added.set(key, { colId: findTagColumn(name, colId), name });
        };
        group.querySelectorAll('input[type="checkbox"]:checked').forEach(chk => add(tagKeyOf(colId, chk.value), chk.value));
        const ta = group.querySelector('textarea');
        if (ta) typedLines(ta).forEach(name => {
            typed.add(tagKeyOf(colId, name));
            add(tagKeyOf(colId, name), name);
        });
    });

    const tagsJson = {};
    const put = (colId, name, type) => (tagsJson[colId] = tagsJson[colId] || []).push({ name, type });
    const changes = { add: [], remove: [], approve: [] };

    tagEdit.tags.forEach((tag, key) => {
        if (tag.saved.length === 0) return;
        const isOwner = typed.has(key) || isOwnerTagOn(tag);
        const isDoubtful = tagEdit.doubtful.has(key);
        if (tag.choice === 'off' && !isOwner) {
            changes.remove.push({ name: trimTagName(tag.name) });
            return;
        }
        tag.saved.forEach(t => put(t.colId, t.name, t.isGuest && tag.choice !== 'owner' ? 'guest' : 'owner'));
        // 前に送った「外す」が届いていたかもしれないオーナータグも、承認の形で送る。
        // 消えていても、元の分類にオーナータグとして付け直されるため
        if (tag.choice === 'owner' || (isDoubtful && isOwner)) {
            const source = tag.saved.find(t => t.isGuest) || tag.saved[0];
            changes.approve.push({ col_id: source.colId, name: trimTagName(tag.name) });
        }
    });
    added.forEach(({ colId, name }) => {
        put(colId, name, 'owner');
        changes.add.push({ col_id: colId, name: trimTagName(name) });
    });
    // 前に送った「足す」が届いていたかもしれないのに、今は選んでいないタグ
    tagEdit.doubtful.forEach(({ name }, key) => {
        if (!tagEdit.tags.get(key)?.saved.length && !added.has(key)) changes.remove.push({ name });
    });

    Object.keys(changes).forEach(kind => { if (changes[kind].length === 0) delete changes[kind]; });
    return { tagsJson, changes: Object.keys(changes).length > 0 ? changes : null };
}

/** タグを付ける分類。編集では、サーバーと同じく、その名前がある一番上の分類にする（FR-063） */
function findTagColumn(name, colId) {
    if (!tagEdit.isLinked) return colId;
    for (const [id, cat] of tagEdit.defs) {
        if (cat.items.some(item => trimTagName(item) === trimTagName(name))) return id;
    }
    return colId;
}

/**
 * 届いたか分からない変更を覚える。次に保存するとき、最後に選んだ状態になるように送るため
 * @returns {boolean} 届いていると元に戻せない変更（ゲストタグの承認・削除）があったか
 */
function rememberDoubtfulTags(changes) {
    if (!changes) return false;
    const sent = Object.values(changes).flat();
    sent.forEach(({ name }) => tagEdit.doubtful.set(trimTagName(name), { name }));
    return sent.some(({ name }) => tagEdit.tags.get(trimTagName(name))?.hasGuest);
}
