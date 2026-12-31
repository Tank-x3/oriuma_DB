/**
 * utils.js
 * 汎用ヘルパー関数群
 */

/**
 * 日付文字列 (YYYY-MM-DD) を "YYYY/MM/DD" 形式に整形する
 * @param {string} dateStr - "YYYY-MM-DD" 形式の日付文字列
 * @returns {string} - "YYYY/MM/DD" 形式の文字列。無効な場合は元の文字列を返す。
 */
function formatDate(dateStr) {
    if (!dateStr) return "";
    // 単純な置換で対応 (YYYY-MM-DD -> YYYY/MM/DD)
    return dateStr.replace(/-/g, '/');
}

/**
 * 文字だけを入れた要素を作る。
 * 登録された文字を画面に出すときは、innerHTML に埋め込まず、必ずこれか textContent を使う
 * （埋め込むと、書き込まれた処理が見た人のブラウザで動くため）
 * @param {string} tag - 要素名
 * @param {string} [className] - クラス名
 * @param {string} [text] - 中に入れる文字
 * @returns {HTMLElement}
 */
function createElement(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

/**
 * 画像の見える位置を読む（FR-008）。決めていないか、値が正しくなければ、中央・1 倍とする
 * @param {Object} imageView - サーバーの返事の image_view
 * @param {'card'|'thumb'} part - 一覧の四角か、詳細の丸か
 * @returns {{x: number, y: number, zoom: number}}
 */
function getImagePosition(imageView, part) {
    const { x, y, zoom } = imageView?.[part] ?? {};
    const isIn = (v, min, max) => typeof v === 'number' && v >= min && v <= max;
    return isIn(x, 0, 100) && isIn(y, 0, 100) && isIn(zoom, 1, 3) ? { x, y, zoom } : { x: 50, y: 50, zoom: 1 };
}

/**
 * 画像を描く場所と大きさを計算する。画面の要素を使わないので、canvas に描くときにも使える
 * 画面では applyImagePosition が、同じ結果になる指定をする。直すときは両方を直す
 * @param {{width: number, height: number}} image - 画像の元の大きさ
 * @param {{width: number, height: number}} frame - 枠の内側の大きさ
 * @param {{x: number, y: number, zoom: number}} position
 * @returns {{left: number, top: number, width: number, height: number}} 枠の左上から見た場所
 */
function calcImageRect(image, frame, { x, y, zoom }) {
    const scale = Math.max(frame.width / image.width, frame.height / image.height) * zoom; // 1 倍は、余白が出ない最小の大きさ
    const width = image.width * scale;
    const height = image.height * scale;
    return { left: (frame.width - width) * x / 100, top: (frame.height - height) * y / 100, width, height };
}

/**
 * 枠いっぱいに出す画像（object-fit: cover）に、位置と拡大を効かせる
 * 割合だけで指定するので、画像の大きさを待たずに決められ、枠の大きさが変わってもずれない
 * 拡大に transform を使うと、端数の丸めまで拡大されて 1 ピクセルより大きくずれるので、画像の要素を枠より大きくする
 */
function applyImagePosition(img, { x, y, zoom }) {
    img.style.objectPosition = `${x}% ${y}%`;
    const over = zoom - 1; // 枠からはみ出す分
    // 1 倍に戻したときは、前に付けた拡大の指定を消す
    Object.assign(img.style, zoom === 1 ? { position: '', width: '', height: '', left: '', top: '' } : {
        position: 'absolute', width: `${zoom * 100}%`, height: `${zoom * 100}%`, left: `${-over * x}%`, top: `${-over * y}%`
    });
}

/** 「画像を表示できません」の絵。詳細の丸は小さいので、行を分けて文字を大きくする */
const BROKEN_IMAGES = {
    card: { width: 320, height: 180, fontSize: 27, lines: ['画像を表示できません'] },
    thumb: { width: 94, height: 94, fontSize: 14, lines: ['画像を', '表示', 'できません'] }
};

/** 外部から読まずに済むよう、絵そのものを URL にする */
function brokenImageUrl(part) {
    const { width, height, fontSize, lines } = BROKEN_IMAGES[part];
    const lineHeight = fontSize * 1.4;
    const texts = lines.map((line, i) => `<text x="${width / 2}" y="${height / 2 + (i - (lines.length - 1) / 2) * lineHeight + fontSize * 0.36}">${line}</text>`).join('');
    return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#DDDDDD"/><g fill="#555555" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold" text-anchor="middle">${texts}</g></svg>`)}`;
}

/**
 * キャラの画像を作る。http:// か https:// で始まる URL だけを使い、ほかは「画像なし」の絵にする
 * @param {'card'|'thumb'} part - 一覧の四角か、詳細の丸か。見える位置を選ぶのに使う
 * @param {boolean} [options.showBroken] - 読み込めないとき、「画像を表示できません」の絵に替える
 *   登録画面では使わない。替えた絵の「読み込めた」を、登録された画像が読み込めたと取り違えるため
 */
function createCharImage(data, part, { lazy = false, showBroken = false } = {}) {
    const url = String(data.image_url || '').trim();
    const hasImage = /^https?:\/\//i.test(url);
    const img = createElement('img');
    if (lazy) img.loading = 'lazy'; // src より先に決めないと効かない
    img.alt = data.name;
    if (hasImage) {
        applyImagePosition(img, getImagePosition(data.image_view, part));
        // 代わりに出るもの（絵か、名前の文字）まで、拡大したりずらしたりしない
        img.addEventListener('error', () => {
            img.removeAttribute('style');
            if (!showBroken) return;
            img.alt = `${data.name}（画像を表示できません）`;
            img.src = brokenImageUrl(part);
        }, { once: true }); // 替えた絵で、もう一度替えない
    }
    img.src = hasImage ? url : 'https://placehold.co/400x400?text=No+Image';
    return img;
}

/**
 * HTML特殊文字をエスケープする (XSS対策)
 * @param {string} str - エスケープ対象の文字列
 * @returns {string} - エスケープ後の文字列
 */
function escapeHtml(str) {
    if (typeof str !== 'string') return str;
    return str.replace(/[&<>"']/g, function (match) {
        const escapeArgs = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        };
        return escapeArgs[match];
    });
}

/** 返事が来ないまま待ち続けないよう、上限を過ぎたら失敗にする */
function withTimeLimit(promise, ms) {
    let timer;
    const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('返事が来ないまま、待つ時間の上限を過ぎた')), ms);
    });
    return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
