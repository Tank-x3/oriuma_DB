/**
 * プロフィールを 1 枚の画像（PNG）に描く（FR-009）
 *
 * 渡された内容だけを描き、画面の状態は見ない。
 * 先に全部の文字の場所を決めて高さを出し、その大きさの canvas に描く。高さを先に決め打ちすると、下が切れるため。
 */

/** 画面の表示と違う配色でも作れるように、CSS の変数ではなく、ここに色を持つ */
const PROFILE_COLORS = {
    light: {
        background: '#FFFFFF', bar: '#69C953', name: '#333333', sub: '#666666', accent: '#FF4081', heading: '#3F9444',
        line: '#E6EBE5', panel: '#F4F8F3', owner: '#3F9444', ownerPanel: '#E4F5E0'
    },
    dark: {
        background: '#1E1E1E', bar: '#69C953', name: '#EEEEEE', sub: '#B5B5B5', accent: '#FF80AB', heading: '#81C784',
        line: '#3A3D3A', panel: '#292D29', owner: '#81C784', ownerPanel: '#2C3D28'
    }
};

const PROFILE_WIDTH = 1080;
const PROFILE_LEFT = 52;
const PROFILE_RIGHT = PROFILE_WIDTH - PROFILE_LEFT;
const PORTRAIT_SIZE = 304;   // キャラの画像を入れる丸の、線の内側の直径
const PORTRAIT_BORDER = 8;
const PROFILE_FONT_LIMIT = 5000; // 書体の読み込みを待つ上限（ミリ秒）。過ぎたら、代わりの書体で作る

/* --- 文字の折り返し --- */

const graphemeSplitter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'grapheme' }) : null;

/** 見た目の 1 文字ごとに分ける。絵文字は、いくつかの文字の組でできていることがある */
function splitGraphemes(text) {
    return graphemeSplitter ? Array.from(graphemeSplitter.segment(text), s => s.segment) : Array.from(text);
}

/** 詳細画面と同じく、改行や続いた空白は 1 つの空白にする */
function toOneLine(value) {
    return String(value ?? '').replace(/[ \t\r\n\f]+/g, ' ').trim();
}

const WORD_CHAR = /^[!-~\u00C0-\u024F]+$/;                         // 英単語や数の途中では折り返さない
const NOT_LINE_HEAD = /^[、。，．・：；？！…‥ー〜～」』）］｝】〕〉》’”ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ々]/; // 行の頭に置かない
const NOT_LINE_TAIL = /[「『（［｛【〔〈《‘“]$/;                     // 行の終わりに置かない

/** 途中で折り返さない、文字のまとまりに分ける */
function splitForWrap(text) {
    const units = [];
    let last = '';
    splitGraphemes(text).forEach(char => {
        const isJoined = last && (char === ' ' || NOT_LINE_HEAD.test(char) || NOT_LINE_TAIL.test(last)
            || (WORD_CHAR.test(char) && WORD_CHAR.test(last)));
        if (isJoined) units[units.length - 1] += char; else units.push(char);
        last = char;
    });
    return units;
}

/**
 * 幅に収まるように、行に分ける。1 行に入らないまとまりは、文字ごとに分ける
 * @param {(text: string) => number} measure 文字の幅を測る関数
 * @returns {string[]}
 */
function wrapText(text, maxWidth, measure) {
    const lines = [];
    let line = '';
    const add = (unit, canSplit) => {
        if (measure((line + unit).trimEnd()) <= maxWidth) {
            line += unit;
            return;
        }
        if (line.trim()) lines.push(line.trimEnd());
        line = '';
        if (canSplit && measure(unit.trimEnd()) > maxWidth) splitGraphemes(unit).forEach(char => add(char, false));
        else line = unit;
    };
    splitForWrap(text).forEach(unit => add(unit, true));
    if (line.trim()) lines.push(line.trimEnd());
    return lines;
}

/* --- 配置 --- */

const PROFILE_TEXT = {
    name: { size: 52, weight: 700, lineHeight: 64, color: 'name' },
    sub: { size: 28, weight: 400, lineHeight: 42, color: 'sub' },
    trainer: { size: 26, weight: 400, lineHeight: 34, color: 'name' },
    heading: { size: 32, weight: 700, lineHeight: 42, color: 'heading' },
    label: { size: 20, weight: 400, lineHeight: 28, color: 'sub' },
    value: { size: 26, weight: 700, lineHeight: 36, color: 'name' },
    owner: { size: 24, weight: 700, lineHeight: 33, color: 'owner' },
    guest: { size: 24, weight: 700, lineHeight: 33, color: 'sub' },
    footer: { size: 20, weight: 400, lineHeight: 28, color: 'sub' }
};

/**
 * 全部の場所を決める
 * @param {Object} content getProfileContent の結果
 * @returns {{height: number, draws: Function[]}} draws は (ctx, 色の表, キャラの画像) を受けて描く関数
 */
function layoutProfile(content, fontFamily) {
    const measureCtx = document.createElement('canvas').getContext('2d');
    const draws = [];
    const fontOf = style => `${style.weight} ${style.size}px ${fontFamily}`;

    const block = (value, styleName, maxWidth) => {
        const style = PROFILE_TEXT[styleName];
        measureCtx.font = fontOf(style);
        const measure = text => measureCtx.measureText(text).width;
        const lines = wrapText(toOneLine(value), maxWidth, measure);
        return { style, lines, width: Math.max(0, ...lines.map(measure)), height: lines.length * style.lineHeight };
    };
    const putText = ({ style, lines }, x, top) => draws.push((ctx, colors) => {
        ctx.font = fontOf(style);
        ctx.fillStyle = colors[style.color];
        // 0.36 は、行の真ん中から、文字の下の線までのおよその割合
        lines.forEach((line, i) => ctx.fillText(line, x, top + (i + 0.5) * style.lineHeight + style.size * 0.36));
    });
    const putBox = (color, x, y, width, height, { radius = 0, border } = {}) => draws.push((ctx, colors) => {
        ctx.beginPath();
        ctx.roundRect(x, y, width, height, radius);
        ctx.fillStyle = colors[color];
        ctx.fill();
        if (border) {
            ctx.beginPath();
            ctx.roundRect(x + 0.5, y + 0.5, width - 1, height - 1, radius);
            ctx.lineWidth = 1;
            ctx.strokeStyle = colors[border];
            ctx.stroke();
        }
    });

    putBox('bar', 0, 0, PROFILE_WIDTH, 16);

    // 名前とキャラの画像。名前が何行にもなったら、画像を真ん中に置く
    const circle = PORTRAIT_SIZE + PORTRAIT_BORDER * 2;
    const nameLeft = PROFILE_LEFT + circle + 40;
    const nameWidth = PROFILE_RIGHT - nameLeft;
    const names = [block(content.name, 'name', nameWidth), ...content.subNames.map(name => block(name, 'sub', nameWidth))];
    const trainer = block(content.trainer, 'trainer', nameWidth - 32);
    const trainerHeight = trainer.height + 12;
    const namesHeight = names.reduce((sum, b) => sum + b.height, 0) + 12 + trainerHeight;
    const headHeight = Math.max(circle, namesHeight);
    let y = 60;

    const circleTop = Math.round(y + (headHeight - circle) / 2);
    draws.push((ctx, colors, portrait) => drawPortraitCircle(ctx, colors, portrait, PROFILE_LEFT, circleTop));

    let nameTop = Math.round(y + (headHeight - namesHeight) / 2);
    names.forEach(b => { putText(b, nameLeft, nameTop); nameTop += b.height; });
    nameTop += 12;
    putBox('panel', nameLeft, nameTop, Math.ceil(trainer.width) + 32, trainerHeight, { radius: 8 });
    putText(trainer, nameLeft + 16, nameTop + 6);
    y += headHeight;

    const putHeading = title => {
        y += 36;
        const heading = block(title, 'heading', PROFILE_RIGHT - PROFILE_LEFT - 25);
        const height = Math.max(heading.height, PROFILE_TEXT.heading.lineHeight); // 分類の名前が空でも、線は出す
        putBox('accent', PROFILE_LEFT, y, 8, height);
        putText(heading, PROFILE_LEFT + 25, y);
        y += height + 12;
    };

    // 項目。順番を変えずに 2 列に並べ、半分の幅の 1 行に入らないものは、横いっぱいに出す
    const fullWidth = PROFILE_RIGHT - PROFILE_LEFT;
    const halfWidth = (fullWidth - 36) / 2;
    content.sections.filter(section => section.rows.length > 0).forEach(section => {
        putHeading(section.title);
        let openHeight = 0; // 右が空いている行の高さ。空いていなければ 0
        const endRow = () => { y += openHeight; openHeight = 0; };
        section.rows.forEach(row => {
            const cell = width => {
                const label = block(row.label, 'label', width - 8);
                const value = block(row.value, 'value', width - 8);
                // 項目名が空でも 1 行分の場所を取り、隣と高さをそろえる
                const labelHeight = Math.max(label.height, PROFILE_TEXT.label.lineHeight);
                const valueHeight = Math.max(value.height, PROFILE_TEXT.value.lineHeight);
                return { label, value, width, labelHeight, height: 12 + labelHeight + valueHeight + 13 };
            };
            const put = ({ label, value, width, labelHeight, height }, x) => {
                putText(label, x + 4, y + 12);
                putText(value, x + 4, y + 12 + labelHeight);
                putBox('line', x, y + height - 2, width, 2);
            };
            const half = cell(halfWidth);
            if (half.label.lines.length > 1 || half.value.lines.length > 1) {
                endRow();
                const full = cell(fullWidth);
                put(full, PROFILE_LEFT);
                y += full.height;
            } else if (openHeight) {
                put(half, PROFILE_LEFT + halfWidth + 36);
                endRow();
            } else {
                put(half, PROFILE_LEFT);
                openHeight = half.height;
            }
        });
        endRow();
    });

    if (content.tags.length > 0) {
        putHeading('タグ');
        let x = PROFILE_LEFT;
        let rowHeight = 0;
        content.tags.forEach(tag => {
            const isOwner = tag.type === 'owner';
            const chip = block(tagText(tag), isOwner ? 'owner' : 'guest', fullWidth - 36);
            const width = Math.ceil(chip.width) + 36;
            const height = chip.height + 12;
            if (x > PROFILE_LEFT && x + width > PROFILE_RIGHT) {
                x = PROFILE_LEFT;
                y += rowHeight + 10;
                rowHeight = 0;
            }
            putBox(isOwner ? 'ownerPanel' : 'panel', x, y, width, height, { radius: 22, border: isOwner ? null : 'line' });
            putText(chip, x + 18, y + 6);
            x += width + 10;
            rowHeight = Math.max(rowHeight, height);
        });
        y += rowHeight;
    }

    y += 30;
    const footer = block('Oriuma DB', 'footer', fullWidth);
    putText(footer, PROFILE_RIGHT - footer.width, y);
    return { height: Math.ceil(y + footer.height + 26), draws };
}

/* --- キャラの画像 --- */

/**
 * キャラの画像を、丸に入る大きさに描いておく。配色を変えても、読み直さずに使える
 * @param {HTMLImageElement} img 読み込みの済んだ画像
 * @param {{x: number, y: number, zoom: number}} position 詳細画面の見える位置
 */
function createPortrait(img, position) {
    const size = { width: img.naturalWidth, height: img.naturalHeight };
    if (!size.width || !size.height) throw new Error('画像の大きさが分からない');
    const canvas = createElement('canvas');
    canvas.width = canvas.height = PORTRAIT_SIZE;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    const rect = calcImageRect(size, { width: PORTRAIT_SIZE, height: PORTRAIT_SIZE }, position);
    ctx.drawImage(img, rect.left, rect.top, rect.width, rect.height);
    ctx.getImageData(0, 0, 1, 1); // 画像ファイルに入れられない画像なら、ここで失敗する
    return canvas;
}

function drawPortraitCircle(ctx, colors, portrait, left, top) {
    const radius = PORTRAIT_SIZE / 2;
    const inner = { x: left + PORTRAIT_BORDER, y: top + PORTRAIT_BORDER };
    const center = { x: inner.x + radius, y: inner.y + radius };
    ctx.save();
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius + 1, 0, Math.PI * 2); // 線との間にすき間が出ないよう、線の下まで描く
    ctx.clip();
    if (portrait) {
        ctx.drawImage(portrait, inner.x, inner.y);
    } else {
        ctx.fillStyle = '#DDDDDD';
        ctx.fillRect(inner.x - 1, inner.y - 1, PORTRAIT_SIZE + 2, PORTRAIT_SIZE + 2);
        ctx.fillStyle = '#767676';
        ctx.font = '700 48px Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('No Image', center.x, center.y + 17);
    }
    ctx.restore();
    ctx.beginPath();
    ctx.arc(center.x, center.y, radius + PORTRAIT_BORDER / 2, 0, Math.PI * 2);
    ctx.lineWidth = PORTRAIT_BORDER;
    ctx.strokeStyle = colors.bar;
    ctx.stroke();
}

/* --- 画像にする --- */

/** 使う文字の書体を読み込む。読み込めなければ、代わりの書体で描く */
async function loadProfileFonts(content, fontFamily) {
    const text = [content.name, content.subNames, content.trainer, content.sections.map(s => [s.title, s.rows.map(r => [r.label, r.value])]), content.tags.map(tagText), 'Oriuma DB'].flat(4).map(toOneLine).join('');
    try {
        await withTimeLimit(Promise.all([400, 700].map(weight => document.fonts.load(`${weight} 26px ${fontFamily}`, text))), PROFILE_FONT_LIMIT);
    } catch (e) {
        console.warn('書体を読み込めないため、代わりの書体で描く:', e);
    }
}

/**
 * プロフィールの画像を作る。全部を描けなかったときは失敗にし、欠けた画像を返さない
 * @param {Object} content getProfileContent の結果
 * @param {HTMLCanvasElement|null} portrait createPortrait の結果。null なら「画像なし」の絵を入れる
 * @param {'light'|'dark'} colorName
 * @returns {Promise<Blob>}
 */
async function createProfileImage(content, portrait, colorName) {
    const fontFamily = getComputedStyle(document.documentElement).getPropertyValue('--font-family').trim() || 'sans-serif';
    await loadProfileFonts(content, fontFamily);

    const { height, draws } = layoutProfile(content, fontFamily);
    const canvas = createElement('canvas');
    canvas.width = PROFILE_WIDTH;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('描く場所を用意できない');
    const colors = PROFILE_COLORS[colorName];
    ctx.fillStyle = colors.background;
    ctx.fillRect(0, 0, PROFILE_WIDTH, height);
    draws.forEach(draw => draw(ctx, colors, portrait));

    // 大きすぎると、エラーにならないまま、何も描かれないブラウザがある。背景が下の端まで塗れたかで見分ける
    if (ctx.getImageData(PROFILE_WIDTH - 1, height - 1, 1, 1).data[3] !== 255) throw new Error('画像が大きすぎて描けない');
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob?.size) throw new Error('画像ファイルにできない');
    return blob;
}

/** 保存するファイルの名前。使えない文字は「_」にし、長い名前は途中までにする */
function profileFileName(name) {
    const safe = toOneLine(name).replace(/[\\/:*?"<>|\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '_').replace(/^\./, '_');
    let short = '';
    for (const char of splitGraphemes(safe)) {
        if (new TextEncoder().encode(short + char).length > 180) break; // 端末の上限は、多くが 255 バイト
        short += char;
    }
    return `${short || 'キャラ'}_プロフィール.png`;
}
