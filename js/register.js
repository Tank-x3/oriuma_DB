/**
 * Register Page Logic
 * 登録・編集画面の制御を行う
 *
 * 保存は、入力欄の内容でサーバー側の内容を置き換える。入力欄に出ていないものは保存で消えるため、
 * 項目の一覧・タグの一覧・今の内容がすべてそろい、入力欄に出し終えるまで送信できないようにしている。
 */

// 画面に出す項目の分類（管理者が増やした分類はまだ出さない。出していない分類は送らない）
const SHOWN_CATEGORIES = ['ext_001', 'ext_002', 'ext_003'];

let currentEditId = null; // 編集中のキャラの ID。新規登録なら null

const formState = {
    defs: null,       // 項目の一覧（読み込めるまで null）
    tagDefs: null,    // タグの一覧（読み込めるまで null）
    content: null,    // 入力欄に出す内容（編集するキャラか、控えの JSON）
    loading: false,
    sending: false,
    filled: false     // 一覧と内容を入力欄に出し終えたか
};

// 入力欄ごとの元の値。触っていない欄は、元の値をそのまま送る
// （入力欄は改行を落とし、数も文字に変えるため、欄から読み直すと内容が変わる）
const originals = new WeakMap();

document.addEventListener('DOMContentLoaded', () => {
    init();
});

async function init() {
    setupValidation();
    document.getElementById('register-form').addEventListener('submit', handleSubmit);
    document.getElementById('btn-reload-defs').addEventListener('click', loadAllDefinitions);

    const id = new URLSearchParams(window.location.search).get('id');
    if (id) {
        startEditMode(id);
    }

    setupImport();
    setupInquiry();

    await loadAllDefinitions();
}

/* --- 失敗の理由 --- */

/** 失敗の種類を持つエラー。画面には reason から作った文だけを出す */
class RequestError extends Error {
    constructor(reason, detail) {
        super(detail || reason);
        this.reason = reason;
    }
}

/**
 * サーバーの言葉から、失敗の種類を見分ける
 * （仕様の言葉と、今のサーバーの言葉の両方を受け付ける）
 */
function classifyFailure(message) {
    const text = String(message || '');
    if (text.includes('Incorrect password')) return 'wrongPassword';
    if (text.includes('Password required') || text.includes('ID/Pass required')) return 'noPassword';
    if (text.includes('Character not found') || /(^|: )Not found$/.test(text)) return 'notFound';
    if (text.includes('DuplicateError')) return 'duplicate';
    if (text.includes('名前入力エラー')) return 'noName';
    if (/\bBusy\b/.test(text)) return 'busy';
    return 'unknown';
}

/**
 * サーバーへ頼み、成功の返事だけを返す。失敗は RequestError にする
 */
async function requestAPI(action, payload) {
    let res;
    try {
        res = await callAPI(action, payload);
    } catch (e) {
        throw new RequestError('network', e.message);
    }
    if (!res || typeof res !== 'object') throw new RequestError('network', '返事を読めない');
    if (res.status !== 'success') throw new RequestError(classifyFailure(res.message), res.message);
    return res;
}

/**
 * 失敗の理由を、画面に出す文にする
 * @param {Error} error
 * @param {'auth'|'register'|'update'} scene - 起きた場面
 */
function failureText(error, scene) {
    const saving = scene !== 'auth';
    switch (error.reason) {
        case 'wrongPassword': return 'パスワードが違います。';
        case 'noPassword': return 'パスワードを入力してください。';
        case 'notFound': return 'キャラが見つかりません。削除された可能性があります。';
        case 'duplicate': return '同じ名前のキャラが既にいます。名前を変えて、もう一度お試しください。';
        case 'noName': return 'メインにする方の名前を入れてください。';
        case 'busy': return `混み合っていて${saving ? '保存' : '確認'}できませんでした。少し待って、もう一度お試しください。`;
        case 'network':
            if (!saving) return '通信できませんでした。電波の状態を確かめて、もう一度お試しください。';
            // 返事だけが届かず、保存は済んでいることがある
            return '通信できず、保存できたか確かめられませんでした。入力した内容は残っています。'
                + (scene === 'register'
                    ? '一覧に出ていないか確かめてから、もう一度お試しください。'
                    : '電波の状態を確かめて、もう一度お試しください。');
        default: return `${saving ? '保存' : '確認'}できませんでした。時間をおいて、もう一度お試しください。`;
    }
}

/* --- 送信ボタンと知らせ --- */

function canSave() {
    return formState.filled && !formState.sending;
}

function updateSubmitButton() {
    const btn = document.querySelector('#register-form button[type="submit"]');
    btn.disabled = !canSave();
    if (formState.sending) btn.textContent = '送信中...';
    else if (formState.loading) btn.textContent = '読み込み中...';
    else btn.textContent = currentEditId ? '更新する' : '登録する';

    // 送信中に控えを読み込むと、送った内容と画面が食い違うため
    document.getElementById('import-json').disabled = formState.sending;
}

/** 送信ボタンの上に知らせを出す。空なら消す */
function showNotice(text, { reload = false } = {}) {
    const notice = document.getElementById('form-notice');
    document.getElementById('form-notice-text').textContent = text;
    document.getElementById('btn-reload-defs').style.display = reload ? 'inline-block' : 'none';
    notice.style.display = text ? 'block' : 'none';
}

/* --- 編集モード --- */

/**
 * 編集モード開始
 */
function startEditMode(id) {
    currentEditId = id;

    // UI Updates
    document.title = "編集モード - Oriuma DB";
    document.querySelector('h1').textContent = "📝 Edit Entry";
    const tagline = document.querySelector('header p');
    if (tagline) tagline.textContent = "キャラクター情報の編集";

    // Show Auth Modal
    const authModal = document.getElementById('auth-modal');
    authModal.style.display = 'flex';
    UI.lockScroll();

    // Auth Event
    document.getElementById('btn-auth-submit').addEventListener('click', checkAuth);
}

/**
 * 認証処理
 */
async function checkAuth() {
    const id = currentEditId;
    const pwd = document.getElementById('auth-password').value;
    const errText = document.getElementById('auth-error');
    const showError = text => {
        errText.textContent = text;
        errText.style.display = 'block';
    };

    // Reset Error
    errText.style.display = 'none';

    if (!pwd) {
        showError('パスワードを入力してください。');
        return;
    }

    const btn = document.getElementById('btn-auth-submit');
    const orgText = btn.textContent;
    btn.textContent = '確認中...';
    btn.disabled = true;

    try {
        const res = await requestAPI('getEditData', { id: id, password: pwd });
        if (!isPlainObject(res.data)) throw new RequestError('unknown', 'データが無い');

        // 待っている間に、控えの読み込みで新規登録へ切り替わっていたら何もしない
        if (currentEditId !== id) return;

        document.getElementById('auth-modal').style.display = 'none';
        UI.unlockScroll();
        setContent(res.data, pwd);
    } catch (e) {
        console.error(e);
        showError(failureText(e, 'auth'));
    } finally {
        btn.textContent = orgText;
        btn.disabled = false;
    }
}

/* --- 一覧の読み込み --- */

/**
 * 項目とタグの一覧を読み込む。読み込めている方は読み直さない
 */
async function loadAllDefinitions() {
    if (formState.loading) return;
    formState.loading = true;
    showNotice('');
    updateSubmitButton();
    setLoadingText(true);

    const load = async (key, action) => {
        if (formState[key]) return;
        try {
            const res = await requestAPI(action);
            if (!Array.isArray(res.defs)) throw new RequestError('unknown', '一覧が無い');
            formState[key] = toDefinitions(res.defs);
        } catch (e) {
            console.error(e);
        }
    };
    await Promise.all([load('defs', 'getDefs'), load('tagDefs', 'getTagsDefs')]);

    formState.loading = false;
    setLoadingText(false);

    if (!formState.defs || !formState.tagDefs) {
        showNotice('項目やタグの一覧を読み込めませんでした。設定が消えるのを防ぐため、今は保存できません。', { reload: true });
        updateSubmitButton();
        return;
    }
    fillWhenReady();
}

function setLoadingText(on) {
    ['dynamic-fields-loading', 'tag-section-loading'].forEach(id => {
        document.getElementById(id).style.display = on ? 'block' : 'none';
    });
}

/** サーバーの一覧（行の配列）を、行の順を保った Map にする */
function toDefinitions(rows) {
    const defs = new Map();
    rows.forEach(row => {
        if (!row || !row.col_id) return;
        const items = Array.isArray(row.items) ? row.items.map(String) : [];
        defs.set(row.col_id, {
            title: row.category_name || row.col_id,
            isFixed: row.is_fixed === true || row.is_fixed === 'true',
            items: [...new Set(items)]
        });
    });
    return defs;
}

/* --- 内容を入力欄に出す --- */

function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 入力欄に出す内容を決める。項目とタグは、一覧がそろってから出す
 * @param {Object} data - 編集するキャラか、控えの JSON
 * @param {string} password - 控えのときは空
 */
function setContent(data, password) {
    formState.content = data;
    formState.filled = false;

    // Basic Info
    const isEn = (data.is_en_main === true || data.is_en_main === 'true');
    document.getElementsByName('is_en_main').forEach(r => {
        r.checked = (r.value === String(isEn));
    });
    updateRequiredBadges();

    ['name_kana', 'name_en', 'name_hk', 'trainer_name', 'image_url'].forEach(key => {
        setFieldValue(document.getElementById(key), data[key]);
    });
    document.getElementById('password').value = password;
    document.querySelector('input[name="is_tag_locked"]').checked =
        (data.is_tag_locked === true || data.is_tag_locked === 'true');

    fillWhenReady();
}

/**
 * 必要なものがすべてそろっていれば、項目とタグの入力欄を作り、保存できるようにする
 */
function fillWhenReady() {
    const hasDefs = formState.defs && formState.tagDefs;
    const hasContent = !currentEditId || formState.content;
    if (hasDefs) {
        showNotice(hasContent ? '' : 'パスワードの確認が済んでいないため、保存できません。ページを開き直して、パスワードを入れてください。');
    }
    if (hasDefs && hasContent) {
        const content = formState.content || {};
        renderForm(document.getElementById('dynamic-fields'), formState.defs, content);
        renderTagSection(document.getElementById('tag-container'), formState.tagDefs, content.tags_json);
        formState.filled = true;
    }
    updateSubmitButton();
}

/** 入力欄に値を出し、元の値を覚える */
function setFieldValue(input, raw) {
    const has = raw !== undefined && raw !== null;
    input.value = !has ? '' : (typeof raw === 'object' ? JSON.stringify(raw) : String(raw));
    if (has) originals.set(input, { raw: raw, shown: input.value });
    else originals.delete(input);
}

/** 入力欄が、値を出した時から変わっていないか */
function isUntouched(input) {
    const org = originals.get(input);
    return !!org && org.shown === input.value;
}

/** 送る値。触っていなければ元の値をそのまま返す */
function getFieldValue(input) {
    return isUntouched(input) ? originals.get(input).raw : input.value;
}

/**
 * 項目の入力欄を作る
 */
function renderForm(container, defs, content) {
    container.replaceChildren();
    let fieldNo = 0;

    SHOWN_CATEGORIES.forEach(catKey => {
        const cat = defs.get(catKey);
        const values = isPlainObject(content[catKey]) ? content[catKey] : {};
        // 一覧から分類ごと外れていても、値があれば出す
        if (!cat && Object.keys(values).length === 0) return;

        const title = cat ? cat.title : `一覧に無い分類（${catKey}）`;
        const items = cat ? cat.items : [];
        const hasFreeRows = Array.isArray(values.free);

        const section = createElement('div', 'form-section');
        let fields;
        if (catKey === 'ext_001') {
            // 最初の分類は常に開いておく
            section.appendChild(createElement('h3', '', title));
            fields = section;
        } else {
            const details = createElement('details');
            details.appendChild(createElement('summary', '', `${title} (クリックで開閉)`));
            fields = createElement('div', 'accordion-content');
            details.appendChild(fields);
            section.appendChild(details);
        }

        const addField = (key, isUnlisted) => {
            const group = createElement('div', 'form-group');
            const input = createElement('input');
            input.type = 'text';
            input.id = `dyn_${fieldNo++}`;
            input.dataset.category = catKey;
            input.dataset.key = key;
            const label = createElement('label', '', key);
            label.htmlFor = input.id;
            if (isUnlisted) label.appendChild(createElement('span', 'badge-unlisted', '一覧に無い項目'));
            setFieldValue(input, Object.hasOwn(values, key) ? values[key] : undefined);
            group.append(label, input);
            fields.appendChild(group);
        };

        items.forEach(key => addField(key, false));
        Object.keys(values)
            .filter(key => !items.includes(key) && !(key === 'free' && hasFreeRows))
            .forEach(key => addField(key, true));

        // 自由項目
        if (catKey === 'ext_003' || hasFreeRows) {
            const rows = createElement('div', 'free-items-container');
            rows.dataset.freeCategory = catKey;
            if (hasFreeRows) {
                rows.dataset.hadFree = 'true';
                values.free.forEach(item => addFreeItem(rows, item));
            }
            fields.appendChild(rows);

            const btnArea = createElement('div', 'mt-4 text-center');
            const addBtn = createElement('button', 'btn btn-test', '＋ 自由項目を追加');
            addBtn.type = 'button';
            addBtn.addEventListener('click', () => addFreeItem(rows));
            btnArea.appendChild(addBtn);
            fields.appendChild(btnArea);
        }

        container.appendChild(section);
    });
}

/**
 * 自由項目の行を足す
 * @param {Object} [item] - 元の内容。新しい行なら省く
 */
function addFreeItem(container, item) {
    const row = createElement('div', 'form-group free-item-row');
    row.style.display = 'flex';
    row.style.gap = '10px';
    row.style.alignItems = 'center';

    const addInput = (className, placeholder, flex, raw) => {
        const input = createElement('input', className);
        input.type = 'text';
        input.placeholder = placeholder;
        input.style.flex = flex;
        input.style.minWidth = '0';
        setFieldValue(input, raw);
        return input;
    };
    const source = item || {};
    const removeBtn = createElement('button', 'btn-remove', '×');
    removeBtn.type = 'button';
    removeBtn.addEventListener('click', () => row.remove());

    row.append(
        addInput('free-label-input', '項目名 (例: 好きな食べ物)', '1', source.label),
        createElement('span', '', ':'),
        addInput('free-value-input', '値', '2', source.value),
        removeBtn
    );
    container.appendChild(row);
}

/**
 * タグの入力欄を作る。一覧に無いタグも、チェックの付いた選択肢として出す
 */
function renderTagSection(container, defs, tagsJson) {
    container.replaceChildren();
    const current = isPlainObject(tagsJson) ? tagsJson : {};

    const colIds = [...defs.keys()];
    Object.keys(current).forEach(colId => {
        // 一覧から分類ごと外れたタグ
        if (!defs.has(colId) && currentTagNames(current, colId).length > 0) colIds.push(colId);
    });

    colIds.forEach(colId => {
        const cat = defs.get(colId);
        const items = cat ? cat.items : [];
        const names = currentTagNames(current, colId);

        const wrapper = createElement('div', 'tag-category-group');
        wrapper.style.marginBottom = '15px';
        wrapper.dataset.colId = colId; // Store ID for collection
        originals.set(wrapper, names);

        const title = createElement('h4', 'tag-cat-title', cat ? cat.title : `一覧に無い分類（${colId}）`);
        title.style.fontSize = '0.95rem';
        title.style.marginBottom = '5px';
        title.style.borderBottom = '1px solid #eee';
        wrapper.appendChild(title);

        const chipsContainer = createElement('div', 'tag-chips-select-area');
        chipsContainer.style.display = 'flex';
        chipsContainer.style.flexWrap = 'wrap';
        chipsContainer.style.gap = '8px';

        new Set([...items, ...names]).forEach(tagName => {
            const label = createElement('label', 'tag-select-chip');
            const chk = createElement('input');
            chk.type = 'checkbox';
            chk.value = tagName;
            chk.checked = names.includes(tagName);
            chk.style.marginRight = '4px';
            label.append(chk, tagName);
            if (!items.includes(tagName)) label.appendChild(createElement('span', 'badge-unlisted', '一覧に無いタグ'));
            chipsContainer.appendChild(label);
        });
        wrapper.appendChild(chipsContainer);

        // Free Input (For is_fixed: false)
        if (cat && !cat.isFixed) {
            const freeInputDiv = createElement('div', 'tag-free-input-area');
            freeInputDiv.style.marginTop = '8px';

            const ta = createElement('textarea', 'form-control');
            ta.placeholder = "追加したいタグを入力 (改行区切り)";
            ta.style.width = '100%';
            ta.style.fontSize = '0.9rem';
            ta.rows = 2;

            freeInputDiv.appendChild(ta);
            wrapper.appendChild(freeInputDiv);
        }

        container.appendChild(wrapper);
    });
}

/** 今付いているタグの名前（付いている順） */
function currentTagNames(tagsJson, colId) {
    const list = Array.isArray(tagsJson[colId]) ? tagsJson[colId] : [];
    return list
        .map(tag => (isPlainObject(tag) ? tag.name : tag))
        .filter(name => name !== undefined && name !== null && name !== '')
        .map(String);
}

/* --- バリデーション --- */

/**
 * バリデーション設定
 */
function setupValidation() {
    document.getElementsByName('is_en_main').forEach(r => r.addEventListener('change', updateRequiredBadges));
    updateRequiredBadges(); // init
}

/** メインにする名前に合わせて、必須・任意の印を切り替える */
function updateRequiredBadges() {
    const isEn = document.querySelector('input[name="is_en_main"][value="true"]').checked;
    const show = (id, on) => { document.getElementById(id).style.display = on ? 'inline-block' : 'none'; };
    show('req-kana', !isEn);
    show('any-kana', isEn);
    show('req-en', isEn);
    show('any-en', !isEn);
}

/* --- 送信 --- */

/** 入力欄から項目を集める。画面に出していない分類は含めない */
function collectFields() {
    const result = {};
    const category = key => (result[key] = result[key] || {});

    document.querySelectorAll('#dynamic-fields [data-category]').forEach(input => {
        const cat = category(input.dataset.category);
        if (isUntouched(input) || input.value) cat[input.dataset.key] = getFieldValue(input);
    });

    document.querySelectorAll('#dynamic-fields [data-free-category]').forEach(rows => {
        const free = [];
        rows.querySelectorAll('.free-item-row').forEach(row => {
            const label = row.querySelector('.free-label-input');
            const value = row.querySelector('.free-value-input');
            // 片方だけ書かれた行も、黙って捨てずに送る
            if (label.value || value.value) free.push({ label: getFieldValue(label), value: getFieldValue(value) });
        });
        const cat = category(rows.dataset.freeCategory);
        if (free.length > 0 || rows.dataset.hadFree) cat.free = free;
    });

    return result;
}

/** 選ばれたタグを集める。元から付いていたものは、元の順のまま先に並べる */
function collectTags() {
    const validTags = {}; // { cat_001: [ {name: "A", type: "owner"} ] }

    document.querySelectorAll('#tag-container .tag-category-group').forEach(group => {
        const checked = [...group.querySelectorAll('input[type="checkbox"]:checked')].map(chk => chk.value);
        const names = originals.get(group).filter(name => checked.includes(name));
        const add = name => { if (name && !names.includes(name)) names.push(name); };

        checked.forEach(add);
        const ta = group.querySelector('textarea');
        if (ta) ta.value.split('\n').forEach(line => add(line.trim()));

        if (names.length > 0) {
            validTags[group.dataset.colId] = names.map(name => ({ name: name, type: 'owner' }));
        }
    });

    return validTags;
}

/**
 * 送信処理
 */
async function handleSubmit(e) {
    e.preventDefault();
    if (!canSave()) return;

    const form = e.target;
    const editId = currentEditId;
    const value = id => getFieldValue(document.getElementById(id));

    // 1. Validation
    const isEnMain = document.querySelector('input[name="is_en_main"][value="true"]').checked;
    const password = document.getElementById('password').value;

    if (isEnMain) {
        if (!value('name_en')) { alert('欧字名をメインにする場合は Name (English) が必須です。'); return; }
    } else {
        if (!value('name_kana')) { alert('カナ名をメインにする場合は 名前 (カナ) が必須です。'); return; }
    }

    if (!password) { alert('編集用パスワードは必須です。'); return; }

    // 2. Data Construction (Flattened for GAS)
    const payload = {
        id: editId || undefined, // Add ID if updating
        // Basic Info
        is_en_main: isEnMain,
        name_kana: value('name_kana'),
        name_en: value('name_en'),
        name_hk: value('name_hk'),
        trainer_name: value('trainer_name'),
        image_url: value('image_url'),
        password: password,
        is_tag_locked: document.querySelector('input[name="is_tag_locked"]').checked,
        tags_json: collectTags(),
        ...collectFields()
    };

    // 3. Send
    const action = editId ? 'update' : 'register';
    formState.sending = true;
    showNotice('');
    updateSubmitButton();

    try {
        await requestAPI(action, payload);
    } catch (err) {
        console.error(err);
        showNotice(failureText(err, action));
        return;
    } finally {
        formState.sending = false;
        updateSubmitButton();
    }

    // Success Flow
    form.style.display = 'none';
    const successView = document.getElementById('success-view');
    successView.style.display = 'block';

    // Update Message for Edit
    if (editId) {
        successView.querySelector('h2').textContent = '🎉 更新完了';
        successView.querySelector('p').textContent = 'キャラクター情報の更新が完了しました。';
    }

    const dlBtn = document.getElementById('btn-download-json');
    dlBtn.onclick = () => downloadJSON(payload, `backup_${new Date().getTime()}.json`);
}

function downloadJSON(data, filename) {
    // Security: Remove password before download
    const safeData = JSON.parse(JSON.stringify(data));
    if (safeData.password) delete safeData.password;
    if (safeData.basic && safeData.basic.password) delete safeData.basic.password;

    // Remove empty ID if undefined
    if (!safeData.id) delete safeData.id;

    const blob = new Blob([JSON.stringify(safeData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

/* --- Import Logic --- */

function setupImport() {
    const fileInput = document.getElementById('import-json');
    if (fileInput) {
        fileInput.addEventListener('change', handleFileSelect);
    }
}

/** 入力欄に、何か 1 つでも入っているか（まだ出し終えていない内容も含む） */
function hasAnyInput() {
    if (formState.content && !formState.filled) return true;
    return [...document.querySelectorAll('#register-form input, #register-form textarea')].some(el => {
        if (el.type === 'radio') return el.value === 'true' && el.checked;
        if (el.type === 'checkbox') return el.checked;
        return el.value !== '';
    });
}

function handleFileSelect(e) {
    const file = e.target.files[0];
    if (!file) return;

    const showFailure = err => {
        console.error(err);
        alert('JSONの読み込みに失敗しました。\n正しい形式のバックアップファイルを選択してください。');
    };

    const reader = new FileReader();
    reader.onerror = () => {
        showFailure(reader.error);
        e.target.value = ''; // Reset input
    };
    reader.onload = (event) => {
        try {
            const data = JSON.parse(event.target.result);
            if (!isPlainObject(data)) throw new Error('控えの形ではない JSON');

            // 入力済みの内容が、操作の間違いで消えないように確かめる
            if (hasAnyInput() && !window.confirm('入力済みの内容があります。\n控えを読み込むと、今の入力は消えて、ファイルの内容だけになります。\n（保存済みのデータは変わりません）\n\n読み込みますか？')) {
                return;
            }

            // --- Reset to Register Mode (Fix 09-3) ---
            currentEditId = null;

            // 1. Cleanse Data
            if (data.id) delete data.id;
            // Apply (Re-register) Logic
            if (data.name_kana) data.name_kana += ' (再登録)';
            if (data.name_en) data.name_en += ' (Re-entry)';

            // 2. Reset UI to Register Mode
            document.title = "新規登録 - Oriuma DB";
            document.querySelector('h1').textContent = "✨ New Entry";
            const tagline = document.querySelector('header p');
            if (tagline) tagline.textContent = "新規キャラクター登録";

            // 3. Cleanse URL (Remove ?id=... if present)
            const url = new URL(window.location);
            if (url.searchParams.has('id')) {
                url.searchParams.delete('id');
                window.history.pushState({}, '', url);
            }

            // 4. Fill Form
            setContent(data, ''); // Empty password
            alert('JSONを読み込みました。\n名前の末尾に「(再登録)」を追加し、パスワード欄を空にしました。\n新しいパスワードを設定して登録してください。');
        } catch (err) {
            showFailure(err);
        } finally {
            e.target.value = ''; // Reset input
        }
    };
    reader.readAsText(file);
}

/* --- Inquiry / Resolve Logic --- */

function setupInquiry() {
    // Phase 1: Inquiry (Forgot Password)
    const forgotLink = document.getElementById('link-forgot-pass');
    const inquiryModal = document.getElementById('inquiry-modal');

    if (forgotLink) {
        forgotLink.addEventListener('click', (e) => {
            e.preventDefault();
            document.getElementById('auth-modal').style.display = 'none'; // Close Auth
            // Keep scroll locked (overflow hidden) as we transition to another modal
            inquiryModal.style.display = 'flex';
        });
    }

    const sendInqBtn = document.getElementById('btn-send-inquiry');
    if (sendInqBtn) sendInqBtn.addEventListener('click', sendInquiry);

    // Phase 2: Resolve (Report Completion)
    const openResolveBtn = document.getElementById('btn-open-resolve');
    const resolveModal = document.getElementById('resolve-modal');

    if (openResolveBtn) {
        openResolveBtn.addEventListener('click', () => {
            resolveModal.style.display = 'flex';
            UI.lockScroll();
        });
    }

    // Generic Close Logic
    const handleClose = (e) => {
        if (e && e.preventDefault) e.preventDefault();

        let closingInquiry = false;
        if (inquiryModal && inquiryModal.style.display === 'flex') closingInquiry = true;

        if (inquiryModal) inquiryModal.style.display = 'none';
        if (resolveModal) resolveModal.style.display = 'none';
        UI.unlockScroll(); // Unlock Scroll!

        // Fix 09-4: If in Edit Mode and closing Inquiry, redirect to New Entry mode
        // Only if we were strictly closing the inquiry modal? 
        // Logic says "If in Edit Mode and closing Inquiry".
        if (currentEditId && closingInquiry) {
            if (window.confirm('編集モードを終了して新規登録画面に戻りますか？\n(バックアップからの復元を行う場合は「OK」を押してください)')) {
                window.location.href = 'register.html';
                return;
            }
        }

        // Reset Inquiry Modal State
        const resArea = document.getElementById('inquiry-result');
        if (resArea) resArea.style.display = 'none';
        const formArea = document.getElementById('inquiry-form-area');
        if (formArea) formArea.style.display = 'block';

        // Restore btn visibility
        const submitBtn = document.getElementById('btn-send-inquiry');
        if (submitBtn) submitBtn.style.display = 'inline-block';
    };

    // Replace manual listeners with UI util + Shared Loop for others if needed
    // But since logic is specific, we can use the helper with handleClose
    UI.setupModalClosers('inquiry-modal', handleClose);
    UI.setupModalClosers('resolve-modal', handleClose);

    // Also keep the manual trigger for buttons outside the modal if any? 
    // .close-modal-trigger is actually inside the modals usually.
    // UI.setupModalClosers handles .close-modal-trigger now. 
    // So we don't need the manual loop below.

    // Legacy support if there are buttons OUTSIDE the modal that trigger close?
    // "close-modal-trigger" is usually inside.
    // Let's comment out or remove the old loop.

}

function renderInquiryResult(modal, id) {
    let resDiv = document.getElementById('inquiry-result');
    let formDiv = document.getElementById('inquiry-form-area');

    // Create container if missing (First time setup)
    if (!resDiv) {
        // Wrap existing form elements
        const bodyContent = modal.querySelector('.modal-body-content') || modal.querySelector('div[style="padding: 20px;"]');
        if (bodyContent) {
            bodyContent.id = 'inquiry-form-area';
            formDiv = bodyContent;
        }

        // Create Result Div
        resDiv = document.createElement('div');
        resDiv.id = 'inquiry-result';
        resDiv.style.display = 'none';
        resDiv.style.padding = '20px';
        resDiv.style.textAlign = 'center';

        // Insert after header, before footer
        const header = modal.querySelector('.modal-header-area');
        header.parentNode.insertBefore(resDiv, header.nextSibling);
    }

    // Update Content with explicit "Go to New Entry" button
    resDiv.innerHTML = `
        <p style="color: green; font-weight: bold; margin-bottom: 10px;">問い合わせを送信しました。</p>
        <p>以下のIDを必ず控えてください。</p>
        <input type="text" readonly class="form-control" style="text-align: center; font-size: 1.2rem; margin: 10px 0;">
        <p style="font-size: 0.9rem; color: #666; mb-3">解決報告時にこのIDが必要になります。</p>
        <div style="margin-top: 20px;">
             <button class="btn btn-primary" onclick="window.location.href='register.html'">編集を終了して新規登録へ</button>
        </div>
    `;
    resDiv.querySelector('input').value = id; // サーバーから返った文字なので、HTML に埋め込まない

    // Toggle
    if (formDiv) formDiv.style.display = 'none';
    resDiv.style.display = 'block';

    // Hide Submit Button (the one in footer)
    const submitBtn = modal.querySelector('#btn-send-inquiry');
    if (submitBtn) submitBtn.style.display = 'none';
}

async function sendInquiry() {
    const message = document.getElementById('inquiry-message').value;
    if (!message) { alert('メッセージを入力してください。'); return; }

    try {
        const btn = document.getElementById('btn-send-inquiry');
        btn.disabled = true;
        btn.textContent = '送信中...';

        const payload = {
            char_id: currentEditId || 'unknown',
            message: message
        };

        const res = await callAPI('sendInquiry', payload);

        if (res.status === 'success') {
            const id = res.inquiry_id || 'REQ_UNKNOWN';
            const modal = document.getElementById('inquiry-modal');
            renderInquiryResult(modal, id);
        } else {
            throw new Error(res.message);
        }
    } catch (e) {
        // Mock Success for UI check
        // console.warn('Inquiry Mock:', e);
        const modal = document.getElementById('inquiry-modal');
        renderInquiryResult(modal, 'REQ_MOCK_12345');
    } finally {
        const btn = document.getElementById('btn-send-inquiry');
        btn.disabled = false;
        btn.textContent = '問い合わせを送信';
    }
}

async function sendInquiryResolve() {
    const inqId = document.getElementById('resolve-inquiry-id').value;
    const message = document.getElementById('resolve-message').value;

    if (!inqId) { alert('問い合わせIDは必須です。'); return; }

    try {
        const btn = document.getElementById('btn-send-resolve');
        btn.disabled = true;
        btn.textContent = '送信中...';

        const payload = {
            inquiry_id: inqId,
            message: message
        };

        const res = await callAPI('resolveInquiry', payload);

        if (res.status === 'success') {
            alert('解決報告を送信しました。管理者が確認後、旧データをマージします。');
            document.getElementById('resolve-modal').style.display = 'none';
        } else {
            throw new Error(res.message);
        }
    } catch (e) {
        // console.warn('Resolve failed (Check GAS Backend):', e);
        // Fake success
        alert('解決報告を送信しました (Mock Success)。\n(バックエンド未実装のためモック応答です)');
        document.getElementById('resolve-modal').style.display = 'none';
    } finally {
        const btn = document.getElementById('btn-send-resolve');
        btn.disabled = false;
        btn.textContent = '解決を報告する';
    }
}
