/**
 * Register Page Logic
 * 登録・編集画面の制御を行う
 *
 * 保存は、入力欄の内容でサーバー側の内容を置き換える。入力欄に出ていないものは保存で消えるため、
 * 項目の一覧・タグの一覧・今の内容がすべてそろい、入力欄に出し終えるまで送信できないようにしている。
 */

// 画面に出す項目の分類（管理者が増やした分類はまだ出さない。出していない分類は送らない）
const SHOWN_CATEGORIES = ['ext_001', 'ext_002', 'ext_003'];

// 返事を待つ上限（ミリ秒）。過ぎたら待つのをやめて伝える。遅れて届いた返事は使わない
const LOAD_TIME_LIMIT = 15000;
const SAVE_TIME_LIMIT = 45000;

let currentEditId = null; // 編集中のキャラの ID。新規登録なら null

const formState = {
    defs: null,       // 項目の一覧（読み込めるまで null）
    tagDefs: null,    // タグの一覧（読み込めるまで null）
    content: null,    // 入力欄に出す内容（編集するキャラか、控えの JSON）
    loading: false,
    sending: false,   // 保存か削除を送っている間は真
    filled: false,    // 一覧と内容を入力欄に出し終えたか
    finished: false,  // 保存か削除が済んだか。済んだ画面からは、もう送らない
    fromBackup: false,    // 控えを読み込んだか。読み込むと必ず新規登録になる
    tempPassword: '',     // 仮のパスワードで入ったときの、その仮のパスワード
    passwordDoubt: false, // パスワードを変える保存の返事が届かず、変わったか分からない
    doubtfulNames: []     // 返事が届かず、登録できたか分からない送信の名前。[{ name_kana, name_en }]
};

// 入力欄ごとの元の値。触っていない欄は、元の値をそのまま送る
// （入力欄は改行を落とし、数も文字に変えるため、欄から読み直すと内容が変わる）
const originals = new WeakMap();

document.addEventListener('DOMContentLoaded', () => {
    init();
});

async function init() {
    setupValidation();
    setupImageCheck();
    document.getElementById('register-form').addEventListener('submit', handleSubmit);
    document.getElementById('btn-reload-defs').addEventListener('click', loadAllDefinitions);

    const id = new URLSearchParams(window.location.search).get('id');
    if (id) {
        startEditMode(id);
    }

    setupImport();
    setupDelete();
    document.getElementById('btn-go-new-password').addEventListener('click', () => {
        document.getElementById('new-password').focus();
        document.getElementById('new-password-section').scrollIntoView({ block: 'center' });
    });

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
    if (text.includes('Temporary password expired')) return 'tempExpired';
    if (text.includes('New password required')) return 'needNewPassword';
    if (text.includes('New password must differ')) return 'samePassword';
    if (text.includes('Password required') || text.includes('ID/Pass required')) return 'noPassword';
    if (text.includes('Character not found') || /(^|: )Not found$/.test(text)) return 'notFound';
    if (text.includes('DuplicateError')) return 'duplicate';
    if (text.includes('名前入力エラー')) return 'noName';
    if (text.includes('Invalid tag category')) return 'tagCategory';
    if (text.includes('Invalid image url')) return 'imageUrl';
    if (/\bBusy\b/.test(text)) return 'busy';
    return 'unknown';
}

/**
 * サーバーへ頼み、成功の返事だけを返す。失敗と、返事が来ないまま上限を過ぎたときは RequestError にする
 */
async function requestAPI(action, payload, limit = LOAD_TIME_LIMIT) {
    let res;
    try {
        res = await withTimeLimit(callAPI(action, payload), limit);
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
 * @param {'auth'|'register'|'update'|'delete'} scene - 起きた場面
 * @param {boolean} [mayBeRegistered] - 前の送信で、登録が済んでいるかもしれないか（isDoubtfulDuplicate）
 */
function failureText(error, scene, mayBeRegistered = false) {
    const saving = scene !== 'auth';
    const act = { auth: '確認', delete: '削除' }[scene] || '保存';
    switch (error.reason) {
        case 'wrongPassword':
            if (saving && formState.passwordDoubt) {
                return 'パスワードが違います。前の保存で、新しいパスワードに変わっていることがあります。'
                    + '「編集用パスワード」の欄に新しいパスワードを入れて、もう一度お試しください。';
            }
            return 'パスワードが違います。';
        case 'tempExpired': return '仮のパスワードの期限が切れています。もう一度、フォームから申し出てください。';
        case 'needNewPassword': return NEW_PASSWORD_TEXTS[scene === 'delete' ? 'delete' : 'required'];
        case 'samePassword': return NEW_PASSWORD_TEXTS.same;
        case 'noPassword': return 'パスワードを入力してください。';
        case 'notFound': return 'キャラが見つかりません。削除された可能性があります。';
        case 'duplicate':
            // 名前を変えて送ると、同じキャラが 2 人になることがあるので、先に一覧で確かめてもらう
            if (mayBeRegistered) {
                return '同じ名前のキャラが既にいます。返事が届かなかった前の送信で、登録が済んでいることがあります。'
                    + '名前を変える前に、一覧でそのキャラを確かめてください。自分が登録した内容なら、登録は済んでいます。'
                    + (isBackupDuplicate(error, scene) ? '' : 'ほかの人のキャラなら、名前を変えて、もう一度お試しください。')
                    + '入力した内容は残っています。';
            }
            // 控えからの登録では、続きを知らせの中の一覧（duplicate-help）で伝える
            if (isBackupDuplicate(error, scene)) return '同じ名前のキャラが既にいます。入力した内容は残っています。';
            return '同じ名前のキャラが既にいます。名前を変えて、もう一度お試しください。';
        case 'noName': return 'メインにする方の名前を入れてください。';
        case 'busy': return `混み合っていて${act}できませんでした。少し待って、もう一度お試しください。`;
        case 'network':
            if (!saving) return '通信できませんでした。電波の状態を確かめて、もう一度お試しください。';
            // 返事だけが届かず、保存や削除は済んでいることがある
            if (scene === 'delete') {
                return '通信できず、削除できたか確かめられませんでした。一覧にこのキャラが出ていなければ、削除できています。'
                    + '出ていれば、もう一度お試しください。入力した内容は残っています。';
            }
            return '通信できず、保存できたか確かめられませんでした。入力した内容は残っています。'
                + (scene === 'register'
                    ? '一覧に出ていないか確かめてから、もう一度お試しください。'
                    : '電波の状態を確かめて、もう一度お試しください。');
        case 'tagCategory': return '追加できないタグが含まれているため、保存できませんでした。追加したタグを外して、もう一度お試しください。';
        case 'imageUrl':
            return '画像の URL が使えないため、保存できませんでした。'
                + (IMAGE_PROBLEM_TEXTS[findImageUrlProblem(imageUrlInput().value)] || '別の画像の URL に替えてください。')
                + '入力した内容は残っています。';
        default: {
            // サーバーが日本語の文で断ったときは、その文を伝える。英語の内部の言葉が混じるものは出さない
            const text = error.message.replace(/^(Error:\s*)+/, '');
            if (error.reason === 'unknown' && isServerSentence(text)) return text;
            return `${act}できませんでした。時間をおいて、もう一度お試しください。`;
        }
    }
}

/** 控えを読み込んだ後の新規登録で、名前の重なりを理由に断られたか */
const isBackupDuplicate = (error, scene) => error.reason === 'duplicate' && scene === 'register' && formState.fromBackup;

/** 返事が来なかった前の登録と、名前が重なって断られたか。名前の比べ方は、サーバー（hasSameName）と同じ */
function isDoubtfulDuplicate(error, scene, names) {
    if (error.reason !== 'duplicate' || scene !== 'register') return false;
    const isSame = (a, b) => String(a) !== '' && String(a) === String(b);
    return formState.doubtfulNames.some(sent => isSame(sent.name_kana, names.name_kana)
        || isSame(String(sent.name_en).toLowerCase(), String(names.name_en).toLowerCase()));
}

const NEW_PASSWORD_TEXTS = {
    required: '新しいパスワードを決めてください。仮のパスワードのままでは保存できません。',
    same: '仮のパスワードとは違うパスワードにしてください。',
    mismatch: '新しいパスワードが、確認の欄と違います。',
    delete: '仮のパスワードのままでは削除できません。先に新しいパスワードを決めて保存してください。'
};

const isServerSentence = text => /[ぁ-ん]/.test(text) && !/[A-Za-z]{2,}/.test(text);

/** サーバーが断ったと分かる失敗。これ以外では、保存が済んでいることがある */
const REFUSED_REASONS = ['wrongPassword', 'noPassword', 'notFound', 'duplicate', 'noName', 'busy', 'tagCategory', 'imageUrl', 'tempExpired', 'needNewPassword', 'samePassword'];

/* --- 送信ボタンと知らせ --- */

function canSave() {
    return formState.filled && !formState.sending && !formState.finished;
}

function updateSubmitButton() {
    const btn = document.querySelector('#register-form button[type="submit"]');
    const isBlocked = canSave() && isImageBlocking();
    btn.disabled = !canSave() || isBlocked;
    if (formState.sending) btn.textContent = '送信中...';
    else if (formState.loading) btn.textContent = '読み込み中...';
    else if (isBlocked && imageCheck.status === 'checking') btn.textContent = '画像を確認中...';
    else btn.textContent = currentEditId ? '更新する' : '登録する';

    // 画像の URL の欄は離れた所にあるので、押せない理由をボタンのそばにも出す
    document.getElementById('image-block-notice').style.display = isBlocked && imageCheck.status === 'bad' ? 'block' : 'none';

    // 済んだ画面に残ると、まだパスワードが変わっていないように見えるため
    if (formState.finished) document.getElementById('temp-password-notice').style.display = 'none';

    // 送信中に控えを読み込むと、送った内容と画面が食い違うため
    document.getElementById('import-json').disabled = formState.sending;

    const canShowDelete = currentEditId && formState.filled && !formState.finished;
    document.getElementById('delete-section').style.display = canShowDelete ? 'block' : 'none';
    document.getElementById('btn-open-delete').disabled = !canSave();
}

/** 送信ボタンの上に知らせを出す。空なら消す */
function showNotice(text, { reload = false, apply = false, duplicateHelp = false, checkList = false } = {}) {
    const notice = document.getElementById('form-notice');
    document.getElementById('form-notice-text').textContent = text;
    document.getElementById('form-check-link').style.display = checkList ? 'inline-block' : 'none';
    document.getElementById('duplicate-help').style.display = duplicateHelp ? 'block' : 'none';
    document.getElementById('btn-reload-defs').style.display = reload ? 'inline-block' : 'none';
    document.getElementById('form-apply-link').style.display = apply ? 'inline-block' : 'none';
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
    const applyLink = document.getElementById('auth-apply-link');
    // つなぎ先が同じリンクを 2 つ並べない。期限切れのときだけ、文のすぐ下の「フォームで申し出る」に入れ替える
    const showApplyLink = on => {
        applyLink.style.display = on ? 'inline-block' : 'none';
        document.getElementById('link-forgot-pass').style.display = on ? 'none' : '';
    };
    const showError = (text, { apply = false } = {}) => {
        errText.textContent = text;
        errText.style.display = 'block';
        showApplyLink(apply);
    };

    // Reset Error
    errText.style.display = 'none';
    showApplyLink(false);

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
        if (!isPlainObject(res.data)) throw new RequestError('badReply', 'データが無い');

        // 待っている間に、控えの読み込みで新規登録へ切り替わっていたら何もしない
        if (currentEditId !== id) return;

        document.getElementById('auth-modal').style.display = 'none';
        UI.unlockScroll();
        setContent(res.data, pwd, res.must_change_password === true);
    } catch (e) {
        console.error(e);
        showError(failureText(e, 'auth'), { apply: e.reason === 'tempExpired' });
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
            if (!Array.isArray(res.defs)) throw new RequestError('badReply', '一覧が無い');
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
 * @param {boolean} [isTemporary] - 仮のパスワードで入ったか
 */
function setContent(data, password, isTemporary = false) {
    formState.content = data;
    formState.filled = false;
    formState.tempPassword = isTemporary ? password : '';
    formState.passwordDoubt = false;
    resetPasswordSection();

    // Basic Info
    const isEn = (data.is_en_main === true || data.is_en_main === 'true');
    document.getElementsByName('is_en_main').forEach(r => {
        r.checked = (r.value === String(isEn));
    });
    updateRequiredBadges();

    ['name_kana', 'name_en', 'name_hk', 'trainer_name', 'image_url'].forEach(key => {
        setFieldValue(document.getElementById(key), data[key]);
    });
    resetImageCheck(!!currentEditId, data.image_view);
    document.getElementById('password').value = password;
    document.querySelector('input[name="is_tag_locked"]').checked =
        (data.is_tag_locked === true || data.is_tag_locked === 'true');

    fillWhenReady();
}

/** 新しいパスワードの欄を空にし、編集のときだけ出す。控えを読み込んで新規登録に切り替わったときも、ここで消える */
function resetPasswordSection() {
    const isTemporary = !!formState.tempPassword;
    const show = (id, on, display = 'block') => { document.getElementById(id).style.display = on ? display : 'none'; };
    ['new-password', 'new-password-confirm'].forEach(id => { document.getElementById(id).value = ''; });
    show('new-password-section', !!currentEditId);
    show('temp-password-notice', isTemporary);
    show('req-new-password', isTemporary, 'inline-block');
    show('any-new-password', !isTemporary, 'inline-block');
    document.getElementById('new-password-hint').textContent = isTemporary
        ? '※仮のパスワードで入っているため、新しいパスワードを決めるまで保存できません。'
        : '※変えるときだけ入れてください。空のままなら、今のパスワードは変わりません。';
    document.getElementById('password-hint').textContent = currentEditId
        ? `※${isTemporary ? '仮' : '今'}のパスワードが入っています。変えるときは、この欄ではなく、下の「新しいパスワード」に入れてください。`
        : '※後でデータを編集・削除する際に必要になります。';
}

/** 仮のパスワードのまま送ろうとしているか。欄を元のパスワードなどに書き換えたときは、普通のパスワードとして送る */
function isUsingTempPassword() {
    return !!formState.tempPassword && document.getElementById('password').value === formState.tempPassword;
}

/** 新しいパスワードの欄に問題があれば、伝える文を返す。無ければ空 */
function checkNewPassword(newPassword) {
    if (newPassword !== document.getElementById('new-password-confirm').value) return NEW_PASSWORD_TEXTS.mismatch;
    if (!isUsingTempPassword()) return '';
    if (!newPassword) return NEW_PASSWORD_TEXTS.required;
    return newPassword === formState.tempPassword ? NEW_PASSWORD_TEXTS.same : '';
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
        renderTagSection(document.getElementById('tag-container'), formState.tagDefs, content.tags_json, !!currentEditId);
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

/**
 * 送信処理
 */
async function handleSubmit(e) {
    e.preventDefault();
    if (!canSave()) return;

    // 変化の知らせが出ない入れ方をした URL は、ここで確かめる。待つ間に別の確かめに替わったら、送らない
    if (isImageUrlChanged() && isImageCheckStale() && !(await startImageCheck())) return;
    if (!canSave() || isImageBlocking() || (isImageUrlChanged() && isImageCheckStale())) return;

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

    const newPassword = editId ? document.getElementById('new-password').value : '';
    const passwordProblem = editId ? checkNewPassword(newPassword) : '';
    if (passwordProblem) {
        showNotice(passwordProblem);
        document.getElementById('new-password').focus();
        return;
    }

    // 2. Data Construction (Flattened for GAS)
    const tags = collectTags();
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
        ...collectFields()
    };
    // 控えには、保存した後のタグの全体と画像の位置を入れる。編集で送るのは変わった分だけ
    const sentView = getImageViewToSend();
    const backup = { ...payload, tags_json: tags.tagsJson, image_view: getImageViewAfterSave(sentView) };
    if (sentView) payload.image_view = sentView;
    if (!editId) payload.tags_json = tags.tagsJson;
    else if (tags.changes) payload.tag_changes = tags.changes;
    if (newPassword) payload.new_password = newPassword;

    // 3. Send
    const action = editId ? 'update' : 'register';
    formState.sending = true;
    showNotice('');
    updateSubmitButton();

    try {
        await requestAPI(action, payload, SAVE_TIME_LIMIT);
        formState.finished = true;
    } catch (err) {
        console.error(err);
        const mayBeRegistered = isDoubtfulDuplicate(err, action, payload);
        let text = failureText(err, action, mayBeRegistered);
        if (!editId && !REFUSED_REASONS.includes(err.reason)) {
            formState.doubtfulNames.push({ name_kana: payload.name_kana, name_en: payload.name_en });
        }
        if (editId &&!REFUSED_REASONS.includes(err.reason) && rememberDoubtfulTags(tags.changes)) {
            text += 'ゲストタグの承認と削除は、もう反映されていることがあります。その場合は、「そのまま」に選び直しても元に戻りません。';
        }
        if (newPassword && !REFUSED_REASONS.includes(err.reason)) {
            formState.passwordDoubt = true;
            text += 'パスワードは、もう新しいものに変わっていることがあります。';
        }
        const duplicateHelp = isBackupDuplicate(err, action);
        showNotice(text, { apply: err.reason === 'tempExpired' || duplicateHelp, duplicateHelp, checkList: mayBeRegistered });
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
        successView.querySelector('p').textContent = 'キャラクター情報の更新が完了しました。'
            + (newPassword ? 'パスワードも変わりました。次からは、新しいパスワードを使ってください。' : '');
    }

    const dlBtn = document.getElementById('btn-download-json');
    dlBtn.onclick = () => downloadJSON(backup, `backup_${new Date().getTime()}.json`);
}

/* --- 削除 --- */

function setupDelete() {
    const dialog = document.getElementById('delete-dialog');
    document.getElementById('btn-open-delete').addEventListener('click', openDeleteDialog);
    document.getElementById('btn-cancel-delete').addEventListener('click', () => dialog.close());
    document.getElementById('btn-confirm-delete').addEventListener('click', deleteCurrentCharacter);
    dialog.addEventListener('click', e => {
        if (e.target === dialog && !formState.sending) dialog.close();
    });
    dialog.addEventListener('cancel', e => {
        if (formState.sending) e.preventDefault();
    });
    dialog.addEventListener('close', () => {
        // Esc を続けて押すと、送っている間でも閉じるブラウザがある。結果を伝える場所が無くならないよう開き直す
        if (formState.sending) dialog.showModal();
        else UI.unlockScroll();
    });
}

/** 保存済みの名前。入力欄で書き換えた途中の名前ではない */
function savedName() {
    const saved = formState.content || {};
    return String(saved.name || saved.name_kana || saved.name_en || '');
}

function openDeleteDialog() {
    if (!currentEditId || !canSave()) return;
    if (isUsingTempPassword()) {
        showNotice(NEW_PASSWORD_TEXTS.delete);
        document.getElementById('form-notice').scrollIntoView({ block: 'center' });
        return;
    }
    document.getElementById('delete-target-name').textContent = savedName();
    showDeleteNotice('');
    UI.lockScroll();
    document.getElementById('delete-dialog').showModal();
}

/** 確かめの画面の中に知らせを出す。空なら消す */
function showDeleteNotice(text, { checkList = false, apply = false } = {}) {
    document.getElementById('delete-notice-text').textContent = text;
    document.getElementById('delete-check-link').style.display = checkList ? 'inline-block' : 'none';
    document.getElementById('delete-apply-link').style.display = apply ? 'inline-block' : 'none';
    document.getElementById('delete-notice').style.display = text ? 'block' : 'none';
}

async function deleteCurrentCharacter() {
    if (!currentEditId || !canSave()) return;

    const password = document.getElementById('password').value;
    if (!password) {
        showDeleteNotice('編集用パスワードが空です。「やめる」で戻り、パスワードを入れてから、もう一度お試しください。');
        return;
    }

    const name = savedName();
    const buttons = ['btn-cancel-delete', 'btn-confirm-delete'].map(id => document.getElementById(id));
    const setSending = on => {
        formState.sending = on;
        buttons.forEach(btn => { btn.disabled = on; });
        buttons[1].textContent = on ? '削除しています...' : '削除する';
        updateSubmitButton();
    };

    showDeleteNotice('');
    setSending(true);
    try {
        await requestAPI('deleteCharacter', { id: currentEditId, password: password }, SAVE_TIME_LIMIT);
        formState.finished = true;
    } catch (err) {
        console.error(err);
        showDeleteNotice(failureText(err, 'delete'), { checkList: err.reason === 'network', apply: err.reason === 'tempExpired' });
        return;
    } finally {
        setSending(false);
    }

    document.getElementById('delete-dialog').close();
    ['register-form', 'import-card'].forEach(id => { document.getElementById(id).style.display = 'none'; });
    document.getElementById('deleted-name').textContent = name;
    const doneView = document.getElementById('delete-done-view');
    doneView.style.display = 'block';
    doneView.focus();
    window.scrollTo(0, 0);
}

function downloadJSON(data, filename) {
    // Security: Remove password before download
    const safeData = JSON.parse(JSON.stringify(data));
    ['password', 'new_password'].forEach(key => { delete safeData[key]; });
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
        if (el.type === 'range') return false; // つまみは、触らなくても値を持つ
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
            formState.fromBackup = true;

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
            alert('控えを読み込みました。内容を入力欄に出しています。\n\n・パスワードは空です。新しく決めて入れてください。\n・新しいキャラとしての登録になります。元のキャラは変わりません。');
        } catch (err) {
            showFailure(err);
        } finally {
            e.target.value = ''; // Reset input
        }
    };
    reader.readAsText(file);
}
