/**
 * 登録・編集画面の、画像の見える位置を決める操作（FR-008）
 *
 * 位置は、欄に入っている URL の画像のもの。URL が変わったら前の位置は使わない。
 * 触っていない編集では位置を送らない（送らなければ、サーバーが今の位置を残す）。
 */

const IMAGE_PARTS = ['card', 'thumb']; // 一覧の四角 / 詳細の丸
const IMAGE_CENTER = { x: 50, y: 50, zoom: 1 };
const IMAGE_KEY_STEP = 4; // 矢印キーを 1 回押したときに動く量（ピクセル）
const IMAGE_KEYS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

const imageView = {
    url: '',        // この位置が、どの URL のものか（欄の値）
    positions: { card: IMAGE_CENTER, thumb: IMAGE_CENTER },
    touched: false  // 動かしたか、控えから読み込んだか。真のときだけ送る
};

let imageDrag = null; // 動かしている途中の { part, pointerId, x, y, start }

const imageFrame = part => document.getElementById(`image-preview-${part}`);
const imageZoomInput = part => document.getElementById(`image-zoom-${part}`);
const isImageCenter = p => p.x === IMAGE_CENTER.x && p.y === IMAGE_CENTER.y && p.zoom === IMAGE_CENTER.zoom;
const hasImagePosition = () => IMAGE_PARTS.some(part => !isImageCenter(imageView.positions[part]));

function readImagePositions(view) {
    return Object.fromEntries(IMAGE_PARTS.map(part => [part, getImagePosition(view, part)]));
}

function showImageViewNotice(text) {
    document.getElementById('image-view-notice').textContent = text;
}

/** 入力欄に出した内容の位置にする。控えから読み込んだ位置は、保存のときに送る */
function resetImageView(isSaved, view) {
    imageView.url = imageUrlInput().value;
    imageView.positions = readImagePositions(imageView.url.trim() ? view : null);
    imageView.touched = !isSaved && hasImagePosition();
    showImageViewNotice('');
}

/** URL が変わっていたら、中央・1 倍に戻す。保存済みの URL に戻ったときは、保存済みの位置にする */
function syncImageView() {
    const url = imageUrlInput().value;
    if (url === imageView.url) return;
    imageView.url = url;
    if (!isImageUrlChanged()) {
        resetImageView(true, imageCheck.savedView);
        return;
    }
    // 1 文字ずつ打つ間も、前に出した知らせは残す
    if (hasImagePosition()) showImageViewNotice('画像の URL が変わったので、見える位置を中央に戻しました。');
    imageView.positions = readImagePositions(null);
    imageView.touched = false;
}

/** 今の位置を、見本とつまみに出す */
function renderImageView() {
    IMAGE_PARTS.forEach(part => {
        const position = imageView.positions[part];
        const img = imageFrame(part).querySelector('img');
        if (img) applyImagePosition(img, position);
        const text = `${Math.round(position.zoom * 100) / 100}倍`;
        imageZoomInput(part).value = position.zoom;
        imageZoomInput(part).setAttribute('aria-valuetext', text);
        document.getElementById(`image-zoom-text-${part}`).textContent = text;
    });
}

/** 位置を変える。範囲の外は端に寄せ、計算できない値は使わない */
function setImagePosition(part, { x, y, zoom }) {
    if (![x, y, zoom].every(Number.isFinite)) return;
    const limit = (v, min, max) => Math.min(max, Math.max(min, Math.round(v * 1000) / 1000));
    const next = { x: limit(x, 0, 100), y: limit(y, 0, 100), zoom: limit(zoom, 1, 3) };
    const now = imageView.positions[part];
    if (next.x === now.x && next.y === now.y && next.zoom === now.zoom) return;
    imageView.positions[part] = next;
    imageView.touched = true;
    renderImageView();
}

/** start の位置から、画像を (dx, dy) ピクセル動かす。はみ出す分が無い向きには動かない */
function moveImage(part, start, dx, dy) {
    const frame = imageFrame(part);
    const img = frame.querySelector('img');
    if (!img) return;
    const box = frame.getBoundingClientRect();
    const size = { width: box.width - frame.clientLeft * 2, height: box.height - frame.clientTop * 2 };
    // 大きさの分からない画像（SVG の一部）は、枠と同じ形とみなす
    const image = img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : size;
    const { zoom } = imageView.positions[part];
    const rect = calcImageRect(image, size, { ...start, zoom });
    // 端数だけのはみ出しで割ると、少しの動きで端まで飛ぶ
    const shift = (value, over, delta) => (over > 0.5 ? value - delta / over * 100 : value);
    setImagePosition(part, { x: shift(start.x, rect.width - size.width, dx), y: shift(start.y, rect.height - size.height, dy), zoom });
}

/** 保存で送る位置。送らないときは undefined。中央・1 倍の見本は入れない */
function getImageViewToSend() {
    syncImageView(); // 変化の知らせが出ない入れ方で、URL が変わっていることがある
    if (!imageView.touched || !imageView.url.trim()) return undefined;
    return Object.fromEntries(IMAGE_PARTS.map(part => [part, imageView.positions[part]]).filter(([, p]) => !isImageCenter(p)));
}

/** 保存した後に、サーバーが覚えている位置。控えに入れる */
function getImageViewAfterSave(sentView) {
    if (sentView) return sentView;
    return !isImageUrlChanged() && isPlainObject(imageCheck.savedView) ? imageCheck.savedView : {};
}

function setupImageView() {
    IMAGE_PARTS.forEach(part => {
        const frame = imageFrame(part);
        frame.addEventListener('pointerdown', e => {
            if (imageDrag || !e.isPrimary || e.button !== 0) return;
            frame.setPointerCapture(e.pointerId); // 枠の外に出ても、動かし続けられるようにする
            imageDrag = { part, pointerId: e.pointerId, x: e.clientX, y: e.clientY, start: imageView.positions[part] };
        });
        frame.addEventListener('pointermove', e => {
            if (imageDrag?.part !== part || imageDrag.pointerId !== e.pointerId) return;
            moveImage(part, imageDrag.start, e.clientX - imageDrag.x, e.clientY - imageDrag.y);
        });
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => frame.addEventListener(type, e => {
            if (imageDrag?.pointerId === e.pointerId) imageDrag = null;
        }));
        frame.addEventListener('keydown', e => {
            const way = IMAGE_KEYS[e.key];
            if (!way || e.ctrlKey || e.altKey || e.metaKey) return;
            e.preventDefault(); // 画面を動かさない
            moveImage(part, imageView.positions[part], way[0] * IMAGE_KEY_STEP, way[1] * IMAGE_KEY_STEP);
        });

        const zoom = imageZoomInput(part);
        zoom.addEventListener('input', () => setImagePosition(part, { ...imageView.positions[part], zoom: Number(zoom.value) }));
        zoom.addEventListener('keydown', e => {
            if (e.key === 'Enter') e.preventDefault(); // 保存を始めない
        });
        document.getElementById(`btn-image-center-${part}`).addEventListener('click', () => setImagePosition(part, IMAGE_CENTER));
    });
}
