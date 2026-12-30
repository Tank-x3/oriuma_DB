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
