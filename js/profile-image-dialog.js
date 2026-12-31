/**
 * 「画像で保存」の画面（FR-009）
 * list.js と一緒に list.html で使う（allCharacters・definitions・staleTags・getProfileContent は list.js にある）
 *
 * 流れ: キャラの画像を置き場から直接読む → 読めず、画面には出せるなら、サーバーに取り寄せてもらう
 *       → それでも読めなければ、手元の画像を選んでもらう → 画像を作る → 確かめて保存
 * 許可を求める読み方（cors）は、ここだけで使う。一覧・詳細・登録画面に使うと、許可を出していない置き場の画像が出なくなる。
 */

const DIRECT_READ_LIMIT = 10000; // 置き場から直接読むのを待つ上限（ミリ秒）
const PICTURE_SHOW_LIMIT = 10000; // 登録されている画像が画面に出るのを待つ上限（ミリ秒）
const SERVER_FETCH_LIMIT = 30000; // サーバーの取り寄せを待つ上限（ミリ秒）
const SERVER_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];

/**
 * 今作っている画像。画面を閉じている間は null
 *   char      : キャラ
 *   content   : 描く内容。開いたときのもの
 *   colorName : 'light' か 'dark'
 *   canChoose : 配色を選べるか（暗い表示のとき）
 *   hasImage  : 画像の登録があるか
 *   shown     : 登録されている画像の要素。直接読めたときと、画面に出せないときは null
 *   isRead    : 登録されている画像を読めたか（直接でも、サーバーの取り寄せでも）
 *   portrait  : 丸に入れる画像。null なら「画像なし」の絵
 *   isPicked  : 手元の画像を選んだか
 *   result    : できた画像の画面の部品。出していなければ null
 */
let profileExport = null;
let exportStepNo = 0;       // 進み具合の番号。古い番号の処理の結果は使わない
let directReading = null;   // 直接読んでいる途中の通信を止めるもの

const profileImageDialog = () => document.getElementById('profile-image-dialog');

function setupProfileImageEvents() {
    document.getElementById('btn-modal-image').addEventListener('click', openProfileImage);
    UI.setupModalClosers('profile-image-dialog', closeProfileImage);
    // スマホの「戻る」など、ブラウザが閉じたとき。すぐに開き直していたら、何もしない
    profileImageDialog().addEventListener('close', () => { if (!profileImageDialog().open) endProfileExport(); });
}

/** 次の段階に進む。返す関数は、その段階がまだ続いているかを答える */
function nextExportStep() {
    const no = ++exportStepNo;
    return () => no === exportStepNo;
}

/* --- 開く・閉じる --- */

function openProfileImage() {
    const char = allCharacters.find(c => c.id === currentModalCharId);
    if (!char || profileImageDialog().open) return;

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    profileExport = {
        char, content: getProfileContent(char), colorName: isDark ? 'dark' : 'light', canChoose: isDark,
        hasImage: !!String(char.image_url || '').trim(), shown: null, isRead: false, portrait: null, isPicked: false, result: null
    };
    nextExportStep();
    profileImageDialog().showModal(); // 後ろの画面の動きは、詳細画面が止めている
    const problem = findExportProblem(char.id);
    if (problem) renderExportView('画像を作れません', createElement('p', '', problem));
    else readRegisteredPicture();
}

/** 閉じるのはこの画面だけ。詳細画面は開いたままなので、後ろの画面の動きを止めたままにする */
function closeProfileImage() {
    if (profileImageDialog().open) profileImageDialog().close();
    endProfileExport();
}

function endProfileExport() {
    nextExportStep();
    directReading?.abort();
    releaseResult();
    profileExport = null;
    document.getElementById('profile-image-body').replaceChildren();
}

/** 内容の欠けた画像を渡さないため、作らない理由があれば返す */
function findExportProblem(charId) {
    if (!definitions) return '項目の一覧を読み込めていないため、画像を作れません。ページを読み込み直してから、もう一度お試しください。';
    const stale = staleTags.get(charId);
    if (!stale) return '';
    return stale.state === 'failed'
        ? '最新のタグを読み込めていないため、画像を作れません。詳細画面のタグの欄にある「読み込み直す」を押してから、もう一度お試しください。'
        : '最新のタグを読み込んでいる途中のため、まだ画像を作れません。タグが表示されてから、もう一度お試しください。';
}

/* --- 表示 --- */

/** 中身を入れ替える。押したボタンが消えてもキーボードで続けられるよう、見出しに移る */
function renderExportView(title, ...parts) {
    releaseResult();
    const heading = createElement('h3', '', title);
    heading.id = 'profile-image-title';
    heading.tabIndex = -1;
    const body = document.getElementById('profile-image-body');
    body.replaceChildren(heading, ...parts);
    body.scrollTop = 0;
    heading.focus();
}

function createExportButton(text, className, onClick) {
    const btn = createElement('button', `btn ${className}`, text);
    btn.type = 'button';
    btn.addEventListener('click', onClick);
    return btn;
}

function createExportActions(...buttons) {
    const box = createElement('div', 'profile-image-actions');
    box.append(...buttons);
    return box;
}

/* --- キャラの画像を読む --- */

/** 画像ファイルを読み込み、丸に入る大きさにする */
async function readPortrait(blob, char) {
    const url = URL.createObjectURL(blob);
    try {
        return createPortrait(await loadImageElement(url), getImagePosition(char.image_view, 'thumb'));
    } finally {
        URL.revokeObjectURL(url);
    }
}

function loadImageElement(url) {
    return new Promise((resolve, reject) => {
        const img = createElement('img');
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('画像を読み込めない'));
        img.src = url;
    });
}

/** 置き場から直接読む。やり直さない */
async function readDirectly(url, char) {
    const control = directReading = new AbortController();
    const timer = setTimeout(() => control.abort(), DIRECT_READ_LIMIT);
    try {
        // reload: 詳細画面に出したときの読み込みがブラウザに残っていると、許可が付いておらず失敗することがある
        const res = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'reload', signal: control.signal });
        if (!res.ok) throw new Error(`画像を読み込めない: ${res.status}`);
        return await readPortrait(await res.blob(), char);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * サーバーに取り寄せてもらう。送るのは ID だけで、やり直さない
 * @returns {Promise<{portrait: ?Object, isMissing: boolean}>} portrait は、入れられなければ null。isMissing は、キャラが見つからないとき
 */
async function readFromServer(char) {
    try {
        const res = await withTimeLimit(callAPI('getCharacterImage', { id: char.id }), SERVER_FETCH_LIMIT);
        if (String(res?.message).includes('Character not found')) return { portrait: null, isMissing: true };
        const { content_type: type, data } = res.image;
        if (!SERVER_IMAGE_TYPES.includes(type)) throw new Error('使えない種類の画像');
        return { portrait: await readPortrait(new Blob([decodeBase64(data)], { type }), char), isMissing: false };
    } catch (e) {
        return { portrait: null, isMissing: false }; // 理由によらず、手元の画像を選んでもらう
    }
}

function decodeBase64(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

async function readRegisteredPicture() {
    if (!profileExport.hasImage) return makeProfileImage();

    const isCurrent = nextExportStep();
    const { char } = profileExport;
    const url = String(char.image_url).trim();
    const isWeb = /^https?:\/\//i.test(url);
    renderExportView('画像で保存', createElement('p', '', '画像を読み込んでいます…'));

    const portrait = isWeb ? await readDirectly(url, char).catch(() => null) : null;
    if (!isCurrent()) return;
    if (portrait) {
        Object.assign(profileExport, { portrait, isRead: true });
        return makeProfileImage();
    }
    const shown = isWeb ? await withTimeLimit(loadImageElement(url), PICTURE_SHOW_LIMIT).catch(() => null) : null;
    if (!isCurrent()) return;
    profileExport.shown = shown;
    if (!shown) return showPicturePicker(); // 画面にも出せない画像は、取り寄せても失敗する見込みなので頼まない

    renderExportView('画像で保存', createElement('p', '', '画像を読み込んでいます…'),
        createElement('p', 'profile-image-note', 'サーバーで画像を取り寄せています。少し時間がかかることがあります。'));
    const fetched = await readFromServer(char);
    if (!isCurrent()) return;
    if (fetched.isMissing) return renderExportView('画像を作れません', createElement('p', '', 'キャラが見つからないため、画像を作れません。削除された可能性があります。'));
    if (!fetched.portrait) return showPicturePicker();
    Object.assign(profileExport, { portrait: fetched.portrait, isRead: true });
    makeProfileImage();
}

/* --- 手元の画像を選ぶ --- */

function showPicturePicker(problem = '') {
    const isCurrent = nextExportStep();
    const { char, shown, isRead } = profileExport;
    const parts = [];

    if (isRead) { // 画像は読めていて、作る所で失敗した後など
        parts.push(createElement('p', '', '登録されている画像は読み込めています。代わりに、手元の別の画像を選ぶか、画像なしで作れます。'));
    } else if (shown) {
        const host = new URL(shown.src).hostname;
        shown.alt = `${char.name}の、登録されている画像`;
        const figure = createElement('figure', 'profile-image-registered');
        figure.append(shown, createElement('figcaption', '', '登録されている画像'));
        const steps = createElement('ol', 'profile-image-steps');
        steps.append(
            createElement('li', '', '上の画像を保存します。スマホでは長押し、PC では右クリックして「名前を付けて画像を保存」を選びます。すでに持っていれば、2 へ進みます。'),
            createElement('li', '', '「画像を選ぶ」を押して、その画像を選びます。'));
        parts.push(createElement('p', '', `この画像は、見ることはできますが、画像の置き場（${host}）の制限などで、自動では入れられません。同じ画像を選ぶと、プロフィールに入ります。`), figure, steps);
    } else {
        parts.push(createElement('p', '', '登録されている画像を表示できません。手元に画像があれば、選んで入れられます。'));
    }

    if (problem) {
        const notice = createElement('p', 'form-notice', problem);
        notice.setAttribute('role', 'alert');
        parts.push(notice);
    }

    // 選ぶ部品は、画面を出すたびに作り直す。同じファイルをもう一度選んでも、選んだことが伝わる
    const input = createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.id = 'profile-image-file';
    input.hidden = true;
    input.addEventListener('change', () => { if (isCurrent() && input.files[0]) usePickedFile(input.files[0]); });

    parts.push(input,
        createExportActions(
            createExportButton('画像を選ぶ', 'btn-primary', () => input.click()),
            createExportButton('画像なしで作る', 'btn-secondary', () => {
                Object.assign(profileExport, { portrait: null, isPicked: false });
                makeProfileImage();
            })),
        createElement('p', 'profile-image-note', '選んだ画像は、この端末の中だけで使います。どこにも送らず、登録の内容も変わりません。'));
    renderExportView('キャラの画像を選ぶ', ...parts);
}

async function usePickedFile(file) {
    const isCurrent = nextExportStep();
    renderExportView('画像で保存', createElement('p', '', '画像を読み込んでいます…'));
    const portrait = await readPortrait(file, profileExport.char).catch(() => null);
    if (!isCurrent()) return;
    if (!portrait) return showPicturePicker('このファイルは画像として読み込めませんでした。別のファイルを選んでください。');
    Object.assign(profileExport, { portrait, isPicked: true });
    makeProfileImage();
}

/* --- 作る・保存する --- */

async function makeProfileImage() {
    const isCurrent = nextExportStep();
    const { content, portrait, colorName, result } = profileExport;
    if (result) setResultBusy(true); // 配色を選び直したとき。選ぶ部品を残し、続けて選べるようにする
    else renderExportView('画像で保存', createElement('p', '', '画像を作っています…'));

    let blob;
    try {
        blob = await createProfileImage(content, portrait, colorName);
    } catch (e) {
        console.error(e);
        if (isCurrent()) showExportFailure();
        return;
    }
    if (!isCurrent()) return;
    if (!profileExport.result) showExportResult();
    setResultImage(blob);
}

function showExportFailure() {
    const buttons = [createExportButton('もう一度作る', 'btn-primary', makeProfileImage)];
    if (profileExport.hasImage) buttons.push(createExportButton('キャラの画像を選び直す', 'btn-secondary', () => showPicturePicker()));
    const text = createElement('p', '', '画像を作れませんでした。内容が多すぎるか、端末の空きが足りないおそれがあります。');
    text.setAttribute('role', 'alert');
    renderExportView('画像を作れませんでした', text, createExportActions(...buttons));
}

function showExportResult() {
    const { char, canChoose, hasImage, portrait, isPicked } = profileExport;
    const parts = [];

    if (canChoose) {
        const colors = createElement('fieldset', 'profile-image-colors');
        colors.append(createElement('legend', '', '画像の配色'));
        [['dark', '暗い'], ['light', '明るい']].forEach(([value, text]) => {
            const label = createElement('label');
            const radio = createElement('input');
            radio.type = 'radio';
            radio.name = 'profile-image-color';
            radio.value = value;
            radio.checked = value === profileExport.colorName;
            radio.addEventListener('change', () => {
                profileExport.colorName = value;
                makeProfileImage();
            });
            label.append(radio, text);
            colors.append(label);
        });
        parts.push(colors);
    }

    if (hasImage && (!portrait || isPicked)) {
        const again = createElement('div', 'profile-image-again');
        if (!portrait) again.append(createElement('p', '', 'キャラの画像は入っていません。入れるときは「画像を選ぶ」を押してください。'));
        again.append(createExportButton(portrait ? '画像を選び直す' : '画像を選ぶ', 'btn-secondary', () => showPicturePicker()));
        parts.push(again);
    }

    const img = createElement('img', 'profile-image-result');
    img.alt = `${char.name}のプロフィールの画像`;
    const save = createExportButton('保存する', 'btn-primary', saveProfileImage);
    const actions = createExportActions(save, createElement('p', 'profile-image-note', 'スマホでは、画像を長押ししても保存できます。'));
    actions.classList.add('is-sticky');
    parts.push(img, actions);

    renderExportView('できた画像の確認', ...parts);
    profileExport.result = { img, save, url: '' };
}

function setResultBusy(isBusy) {
    const { img, save } = profileExport.result;
    save.disabled = isBusy;
    save.textContent = isBusy ? '作っています…' : '保存する';
    img.classList.toggle('is-old', isBusy);
}

function setResultImage(blob) {
    const { result } = profileExport;
    releaseUrl(result.url);
    result.url = URL.createObjectURL(blob);
    result.img.src = result.url;
    setResultBusy(false);
}

function releaseResult() {
    if (!profileExport?.result) return;
    releaseUrl(profileExport.result.url);
    profileExport.result = null;
}

/** 保存を始めた直後に捨てると、保存に失敗する端末があるので、しばらく残す */
function releaseUrl(url) {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function saveProfileImage() {
    const a = createElement('a');
    a.href = profileExport.result.url;
    a.download = profileFileName(profileExport.char.name);
    profileImageDialog().append(a);
    a.click();
    a.remove();
}
