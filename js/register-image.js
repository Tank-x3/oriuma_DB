/**
 * 登録・編集画面の、画像の URL の確かめと見本（FR-007）
 *
 * URL が変わっているのに、使えると確かめられていない間は保存させない。
 * 画像は一覧・詳細と同じ createCharImage で読む。組み込みの許可を求める読み方（crossorigin）にすると、
 * 許可を出していない置き場の画像が出なくなるため、そうしない。
 */

const IMAGE_TIME_LIMIT = 10000; // 画像の読み込みを待つ上限（ミリ秒）
const IMAGE_TYPING_WAIT = 500;  // 入力が止まってから確かめるまでの間。1 文字ごとに置き場へ読みに行かないため

const imageCheck = {
    no: 0,          // 確かめの番号。最後に始めたものの結果だけを使う
    value: '',      // 確かめた（確かめている）ときの、欄の値
    status: 'empty', // 'empty' 空 / 'checking' 確かめ中 / 'ok' 使える / 'bad' 使えない
    savedValue: null, // 保存済みの URL を欄に出したときの値。新規登録なら null
    savedView: null   // 保存済みの、画像の見える位置
};

const IMAGE_PROBLEM_TEXTS = {
    notUrl: '画像の URL ではありません。「https://」か「http://」で始まる URL を入れてください。',
    discord: 'Discord の添付ファイルの URL は使えません。期限が切れると、画像が見えなくなるためです。',
    drive: 'Google ドライブの URL は使えません。画像そのものの URL ではないためです。',
    unreadable: '画像を表示できません。URL が画像そのものを指しているか、確かめてください。'
};

/**
 * URL の形から、使えない理由を見分ける。使えそうなら空の文字を返す
 * サーバー側（gas_src/Utils.js）にも同じものがある。直すときは両方を直す
 */
function findImageUrlProblem(value) {
    const url = String(value).trim();
    if (!/^https?:\/\//i.test(url)) return 'notUrl';
    // ブラウザと同じように、途中の改行とタブは無いもの、「\」は「/」として読む
    const parts = /^https?:\/+([^/?#]*)([^?#]*)/i.exec(url.replace(/[\t\r\n]/g, '').replace(/\\/g, '/'));
    const host = parts[1].replace(/^.*@/, '').replace(/:\d*$/, '').replace(/\.$/, '').toLowerCase();
    if (host === 'drive.google.com') return 'drive';
    if ((host === 'cdn.discordapp.com' || host === 'media.discordapp.net')
        && /^\/+(ephemeral-)?attachments\//i.test(parts[2])) return 'discord';
    return '';
}

const imageUrlInput = () => document.getElementById('image_url');

/** 保存済みの URL から変わっているか。新規登録と、控えから読み込んだ URL は、いつも変わっているものとする */
const isImageUrlChanged = () => imageUrlInput().value !== imageCheck.savedValue;

/** 今の欄の値を、まだ確かめ始めていないか（変化の知らせが出ない入れ方をしたとき） */
const isImageCheckStale = () => imageUrlInput().value !== imageCheck.value;

/** 画像の URL のために、保存を止めるか */
function isImageBlocking() {
    return isImageUrlChanged() && (imageCheck.status === 'checking' || imageCheck.status === 'bad');
}

/** 2 つの見本の画像を読み込む。どちらも読み込めたときだけ返し、できなければ null */
async function loadPreviewImages(url) {
    const images = [['card', '一覧での見え方の見本'], ['thumb', '詳細での見え方の見本']]
        .map(([part, name]) => createCharImage({ image_url: url, name }, part));
    const loaded = images.map(img => new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error('画像を読み込めない'));
    }));
    try {
        await withTimeLimit(Promise.all(loaded), IMAGE_TIME_LIMIT);
        return images;
    } catch (e) {
        images.forEach(img => img.removeAttribute('src')); // 待つのをやめた読み込みを止める
        return null;
    }
}

/**
 * 今の欄の値を確かめ、結果を画面に出す
 * @param {number} [wait] 始めるまでの間（ミリ秒）
 * @returns {Promise<boolean>} 途中で別の確かめに替わらず、最後まで済んだか
 */
async function startImageCheck(wait = 0) {
    const no = ++imageCheck.no;
    const value = imageUrlInput().value;
    const isChanged = isImageUrlChanged();
    imageCheck.value = value;
    syncImageView();
    if (!value.trim()) {
        showImageCheck('empty');
        return true;
    }

    showImageCheck('checking', '画像を確かめています...');
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    if (no !== imageCheck.no) return false;

    // 保存済みの URL は、使えない形でも、まだ表示できることがある。本当に見えるかを確かめて伝える
    let problem = findImageUrlProblem(value);
    const canTry = !problem || (!isChanged && problem !== 'notUrl');
    const images = canTry ? await loadPreviewImages(value) : null;
    if (no !== imageCheck.no) return false;

    if (!problem && !images) problem = 'unreadable';
    if (!problem) {
        showImageCheck('ok', '画像を表示できました。一覧と詳細では、次のように見えます。', { images });
    } else if (isChanged) {
        showImageCheck('bad', `${IMAGE_PROBLEM_TEXTS[problem]}直すか、空にするまで保存できません。`, { canRetry: problem === 'unreadable' });
    } else {
        const reason = problem === 'unreadable' ? 'URL が画像そのものを指しているか、確かめてください。' : IMAGE_PROBLEM_TEXTS[problem];
        showImageCheck('bad', images
            ? '今は表示できていますが、後から見えなくなることがある URL です。長く残る置き場の画像に替えることをおすすめします。ほかの内容は、このまま保存できます。'
            : `登録されている画像を表示できません。${reason}画像を変えなくても、ほかの内容は保存できます。`,
        { images, canRetry: problem === 'unreadable' });
    }
    return true;
}

/** 確かめの結果を出す。見本は、渡された画像に入れ替え、無ければ消す */
function showImageCheck(status, text = '', { images = null, canRetry = false } = {}) {
    imageCheck.status = status;
    const box = document.getElementById('image-url-status');
    box.textContent = text;
    box.dataset.status = status;
    document.getElementById('btn-recheck-image').style.display = canRetry ? 'inline-block' : 'none';
    ['image-preview-card', 'image-preview-thumb'].forEach((id, i) => {
        document.getElementById(id).replaceChildren(...(images ? [images[i]] : []));
    });
    imageDrag = null; // 入れ替わった画像を、前の画像の続きで動かさない
    renderImageView();
    document.getElementById('image-preview').style.display = images ? 'flex' : 'none';
    updateSubmitButton();
}

/** 入力欄に出した内容の URL を確かめる。編集なら、その URL と見える位置を、保存済みのものとして覚える */
function resetImageCheck(isSaved, view) {
    imageCheck.savedValue = isSaved ? imageUrlInput().value : null;
    imageCheck.savedView = isSaved ? view : null;
    resetImageView(isSaved, view);
    startImageCheck();
}

function setupImageCheck() {
    setupImageView();
    const input = imageUrlInput();
    input.addEventListener('input', () => startImageCheck(IMAGE_TYPING_WAIT));
    ['change', 'blur'].forEach(type => input.addEventListener(type, () => {
        if (isImageCheckStale()) startImageCheck();
    }));
    document.getElementById('btn-recheck-image').addEventListener('click', () => startImageCheck());
    document.getElementById('btn-go-image-url').addEventListener('click', () => {
        input.focus({ preventScroll: true });
        input.scrollIntoView({ block: 'center' });
    });
    if (input.value) startImageCheck(); // ブラウザが、前の入力を欄に戻していることがある
}
