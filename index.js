/**
 * Image Deck — 图片库
 *
 * A small local image library for TauriTavern (and SillyTavern):
 * keep images in folders, tap one, and it rides along with your next
 * chat message so the model can see it.
 */

const NS = 'image-deck';
const LS_PREFIX = 'imgdeck.';
const PANEL_ID = 'imgdeck-root';
const DEFAULT_FOLDER_ID = 'default';
const MAX_IMAGE_EDGE = 1400;
const IMAGE_QUALITY = 0.86;
const MAX_ORIGINAL_BYTES = 3 * 1024 * 1024;

let ctx = null;
let store = null;
let library = { folders: [], images: [], currentFolderId: DEFAULT_FOLDER_ID };
let folderEditing = false;
let armedId = null;
let els = {};
let toastTimer = null;
let imageSalt = 0;

const imageUrlCache = new Map();
const uploadCache = new Map();

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    boot().catch(error => console.error('[image-deck] failed to start', error));
}

async function boot() {
    try {
        const ready = window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__;
        if (ready && typeof ready.then === 'function') {
            await ready;
        }
    } catch (error) {
        console.warn('[image-deck] host ready rejected', error);
    }

    ctx = await waitFor(() => window.SillyTavern?.getContext?.(), 15000, 100);
    store = window.__TAURITAVERN__?.api?.extension?.store ?? null;
    await loadLibrary();
    buildPanel();
    mountFloatingButton();
    bindChatEvents();
    syncArmed();
}

function waitFor(getter, timeout = 15000, step = 100) {
    return new Promise(resolve => {
        const started = Date.now();
        const tick = () => {
            let value = null;
            try {
                value = getter();
            } catch {
                value = null;
            }
            if (value) {
                return resolve(value);
            }
            if (Date.now() - started >= timeout) {
                return resolve(null);
            }
            window.setTimeout(tick, step);
        };
        tick();
    });
}

/* ------------------------------------------------------------------ *
 * Storage
 * ------------------------------------------------------------------ */

function lsGet(key, fallback = null) {
    try {
        const raw = window.localStorage.getItem(LS_PREFIX + key);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function lsSet(key, value) {
    try {
        window.localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
    } catch (error) {
        console.warn('[image-deck] localStorage write failed', error);
    }
}

async function storeGet(key) {
    if (!store) {
        return lsGet(key);
    }
    try {
        const result = await store.tryGetJson({ namespace: NS, key });
        return result?.found ? result.value : null;
    } catch (error) {
        console.warn(`[image-deck] store read failed: ${key}`, error);
        return null;
    }
}

async function storeSet(key, value) {
    if (!store) {
        lsSet(key, value);
        return;
    }
    await store.setJson({ namespace: NS, key, value });
}

async function loadLibrary() {
    const raw = await storeGet('library');
    library = normalizeLibrary(raw);
    if (raw === null) {
        await persistLibrary();
    }
}

function normalizeLibrary(raw) {
    const folders = [];
    const seenFolders = new Set();
    if (raw && Array.isArray(raw.folders)) {
        for (const folder of raw.folders) {
            if (!folder || typeof folder !== 'object') {
                continue;
            }
            const id = typeof folder.id === 'string' && folder.id ? folder.id : makeId();
            if (seenFolders.has(id)) {
                continue;
            }
            seenFolders.add(id);
            const name = typeof folder.name === 'string' && folder.name.trim()
                ? folder.name.trim().slice(0, 48)
                : '未命名文件夹';
            folders.push({ id, name });
        }
    }
    if (!folders.length) {
        folders.push({ id: DEFAULT_FOLDER_ID, name: '默认' });
    }

    const images = [];
    if (raw && Array.isArray(raw.images)) {
        for (const image of raw.images) {
            if (!image || typeof image !== 'object' || typeof image.id !== 'string') {
                continue;
            }
            if (typeof image.key !== 'string' && typeof image.dataUrl !== 'string') {
                continue;
            }
            const folderId = folders.some(folder => folder.id === image.folderId)
                ? image.folderId
                : DEFAULT_FOLDER_ID;
            images.push({
                id: image.id,
                folderId,
                key: typeof image.key === 'string' ? image.key : null,
                dataUrl: typeof image.dataUrl === 'string' ? image.dataUrl : null,
                mime: typeof image.mime === 'string' ? image.mime : 'image/png',
                name: typeof image.name === 'string' && image.name.trim()
                    ? image.name.trim().slice(0, 80)
                    : '图片',
                createdAt: Number(image.createdAt) || Date.now(),
            });
        }
    }

    const current = raw?.currentFolderId;
    return {
        folders,
        images,
        currentFolderId: folders.some(folder => folder.id === current) ? current : folders[0].id,
    };
}

async function persistLibrary() {
    await storeSet('library', library);
}

/* ------------------------------------------------------------------ *
 * Armed image — lives in the chat metadata
 * ------------------------------------------------------------------ */

function readArmedId() {
    try {
        return ctx?.chatMetadata?.extensions?.[NS]?.armedImageId || null;
    } catch {
        return null;
    }
}

function writeArmedId(id) {
    const metadata = ctx?.chatMetadata;
    if (!metadata) {
        return;
    }
    if (!metadata.extensions || typeof metadata.extensions !== 'object') {
        metadata.extensions = {};
    }
    const current = metadata.extensions[NS] && typeof metadata.extensions[NS] === 'object'
        ? metadata.extensions[NS]
        : {};
    metadata.extensions[NS] = { ...current, armedImageId: id || null };
    try {
        (ctx.saveMetadataDebounced || ctx.saveMetadata)?.();
    } catch (error) {
        console.warn('[image-deck] saving armed image failed', error);
    }
}

function syncArmed() {
    armedId = readArmedId();
    if (armedId && !library.images.some(image => image.id === armedId)) {
        armedId = null;
        writeArmedId(null);
    }
    render();
}

function armImage(image) {
    if (!ctx?.getCurrentChatId?.()) {
        toast('先打开一个聊天，再选图片');
        return;
    }
    armedId = image.id;
    writeArmedId(image.id);
    render();
    toast('已选中：下一条消息会带上这张图');
}

function clearArmed(silent = false) {
    if (!armedId) {
        return;
    }
    armedId = null;
    writeArmedId(null);
    render();
    if (!silent) {
        toast('已取消带图');
    }
}

/* ------------------------------------------------------------------ *
 * Images
 * ------------------------------------------------------------------ */

function makeId() {
    if (window.crypto?.randomUUID) {
        return window.crypto.randomUUID();
    }
    return `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function nextKey() {
    imageSalt += 1;
    return `img_${Date.now().toString(36)}${imageSalt.toString(36)}`;
}

function imagesIn(folderId) {
    return library.images
        .filter(image => image.folderId === folderId)
        .sort((a, b) => b.createdAt - a.createdAt);
}

async function imageUrlFor(image) {
    if (!image) {
        return '';
    }
    if (image.dataUrl) {
        return image.dataUrl;
    }
    if (!image.key) {
        return '';
    }
    if (imageUrlCache.has(image.key)) {
        return imageUrlCache.get(image.key);
    }
    try {
        const blob = store ? await store.getBlob({ namespace: NS, key: image.key }) : null;
        if (!blob) {
            return '';
        }
        const url = URL.createObjectURL(blob);
        imageUrlCache.set(image.key, url);
        return url;
    } catch (error) {
        console.warn('[image-deck] blob read failed', error);
        return '';
    }
}

async function imageBlob(image) {
    if (!image) {
        return null;
    }
    if (image.dataUrl) {
        try {
            const response = await fetch(image.dataUrl);
            return await response.blob();
        } catch {
            return null;
        }
    }
    try {
        return store ? await store.getBlob({ namespace: NS, key: image.key }) : null;
    } catch (error) {
        console.warn('[image-deck] blob read failed', error);
        return null;
    }
}

function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.readAsDataURL(blob);
    });
}

async function blobToBase64(blob) {
    const dataUrl = await blobToDataUrl(blob);
    return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

function extFromMime(mime) {
    const map = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
    return map[String(mime || '').toLowerCase()] || 'png';
}

async function normalizeImage(file) {
    if (!file) {
        throw new Error('没有选择图片');
    }
    const type = file.type || '';
    if (!type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|avif)$/i.test(file.name || '')) {
        throw new Error('不是图片文件');
    }
    if (type === 'image/gif' || (file.size <= MAX_ORIGINAL_BYTES
        && (type === 'image/png' || type === 'image/webp' || type === 'image/jpeg'))) {
        return file;
    }

    try {
        const bitmap = await createImageBitmap(file);
        const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
        const width = Math.max(1, Math.round(bitmap.width * scale));
        const height = Math.max(1, Math.round(bitmap.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
        bitmap.close?.();
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', IMAGE_QUALITY));
        if (blob && blob.size > 0 && blob.size < file.size) {
            return blob;
        }
    } catch (error) {
        console.warn('[image-deck] image resize failed', error);
    }
    return file;
}

async function storeImageRecord(blob, name) {
    const mime = blob.type || 'image/png';
    const id = makeId();
    let key = null;
    let dataUrl = null;
    if (store) {
        key = `${nextKey()}.${extFromMime(mime)}`;
        await store.setBlob({ namespace: NS, key, data: blob });
    } else {
        dataUrl = await blobToDataUrl(blob);
    }
    return {
        id,
        folderId: library.currentFolderId,
        key,
        dataUrl,
        mime,
        name: String(name || '图片').slice(0, 80),
        createdAt: Date.now(),
    };
}

async function deleteImage(image) {
    if (!image) {
        return;
    }
    if (store && image.key) {
        try {
            await store.deleteBlob({ namespace: NS, key: image.key });
            imageUrlCache.delete(image.key);
        } catch (error) {
            console.warn('[image-deck] blob delete failed', error);
        }
    }
    library.images = library.images.filter(item => item.id !== image.id);
    if (armedId === image.id) {
        clearArmed(true);
    }
    await persistLibrary();
    render();
}

async function uploadImage(image) {
    const cacheKey = image.key || image.id;
    if (uploadCache.has(cacheKey)) {
        return uploadCache.get(cacheKey);
    }
    const blob = await imageBlob(image);
    if (!blob) {
        throw new Error('图片读取失败');
    }
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: ctx?.getRequestHeaders
            ? ctx.getRequestHeaders()
            : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            image: await blobToBase64(blob),
            format: extFromMime(blob.type),
            ch_name: 'image-deck',
            filename: `img_${image.id}`,
        }),
    });
    if (!response.ok) {
        throw new Error(`上传图片失败（HTTP ${response.status}）`);
    }
    const data = await response.json().catch(() => null);
    if (!data?.path) {
        throw new Error('上传图片失败（没有返回路径）');
    }
    uploadCache.set(cacheKey, data.path);
    return data.path;
}

/* ------------------------------------------------------------------ *
 * UI
 * ------------------------------------------------------------------ */

function buildPanel() {
    if (document.getElementById(PANEL_ID)) {
        return;
    }
    const root = document.createElement('div');
    root.id = PANEL_ID;
    root.className = 'imgdeck-root';
    root.hidden = true;
    root.innerHTML = `
<div class="imgdeck-backdrop" data-act="close"></div>
<section class="imgdeck-panel" role="dialog" aria-modal="true" aria-label="图片库">
    <header class="imgdeck-head">
        <div class="imgdeck-title"><i class="fa-solid fa-images"></i><span>图片库</span><em id="imgdeck-count"></em></div>
        <div class="imgdeck-head-actions">
            <button type="button" class="imgdeck-icon-btn" data-act="add-images" title="添加图片" aria-label="添加图片"><i class="fa-solid fa-plus"></i></button>
            <button type="button" class="imgdeck-icon-btn" data-act="new-folder" title="新建文件夹" aria-label="新建文件夹"><i class="fa-solid fa-folder-plus"></i></button>
            <button type="button" class="imgdeck-icon-btn" data-act="toggle-folder-edit" title="管理文件夹" aria-label="管理文件夹"><i class="fa-solid fa-pen"></i></button>
            <button type="button" class="imgdeck-icon-btn" data-act="close" title="关闭" aria-label="关闭"><i class="fa-solid fa-xmark"></i></button>
        </div>
    </header>

    <div class="imgdeck-folders" id="imgdeck-folders"></div>

    <div class="imgdeck-armed" id="imgdeck-armed" hidden>
        <span><i class="fa-solid fa-image"></i> 下一条消息会带上这张图</span>
        <button type="button" class="imgdeck-btn imgdeck-btn-ghost" data-act="unarm">取消</button>
    </div>

    <div class="imgdeck-grid" id="imgdeck-grid"></div>

    <div class="imgdeck-empty" id="imgdeck-empty" hidden>
        <i class="fa-solid fa-images"></i>
        <p>这个文件夹还没有图片</p>
        <small>点右上角「+」添加图片，一次可以选多张。</small>
    </div>

    <div class="imgdeck-toast" id="imgdeck-toast" role="status" hidden></div>
    <input type="file" id="imgdeck-file-input" accept="image/*" multiple hidden>
</section>`;
    document.body.appendChild(root);

    els = {
        root,
        folders: root.querySelector('#imgdeck-folders'),
        grid: root.querySelector('#imgdeck-grid'),
        empty: root.querySelector('#imgdeck-empty'),
        armed: root.querySelector('#imgdeck-armed'),
        count: root.querySelector('#imgdeck-count'),
        toast: root.querySelector('#imgdeck-toast'),
        fileInput: root.querySelector('#imgdeck-file-input'),
    };

    root.addEventListener('click', onPanelClick);
    els.fileInput.addEventListener('change', onFilesPicked);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && els.root && !els.root.hidden) {
            closePanel();
        }
    });
}

function onPanelClick(event) {
    const actionEl = event.target.closest('[data-act]');
    if (actionEl) {
        const action = actionEl.dataset.act;
        if (action === 'close') {
            closePanel();
        } else if (action === 'add-images') {
            els.fileInput.click();
        } else if (action === 'new-folder') {
            createFolder();
        } else if (action === 'toggle-folder-edit') {
            folderEditing = !folderEditing;
            renderFolders();
        } else if (action === 'unarm') {
            clearArmed();
        } else if (action === 'delete-image') {
            const image = library.images.find(item => item.id === actionEl.dataset.id);
            if (image) {
                deleteImageConfirmed(image);
            }
        } else if (action === 'delete-folder') {
            const folderId = actionEl.dataset.id;
            const folder = library.folders.find(item => item.id === folderId);
            if (folder) {
                deleteFolderConfirmed(folder);
            }
        }
        return;
    }

    const folderChip = event.target.closest('.imgdeck-folder');
    if (folderChip) {
        const folder = library.folders.find(item => item.id === folderChip.dataset.folderId);
        if (folder) {
            if (folderEditing) {
                renameFolder(folder);
            } else {
                selectFolder(folder.id);
            }
        }
        return;
    }

    const tile = event.target.closest('.imgdeck-tile');
    if (tile) {
        const image = library.images.find(item => item.id === tile.dataset.imageId);
        if (image) {
            if (armedId === image.id) {
                clearArmed();
            } else {
                armImage(image);
            }
        }
    }
}

function openPanel() {
    if (!els.root) {
        return;
    }
    els.root.hidden = false;
    setFabVisible(false);
    render();
    window.requestAnimationFrame(() => els.root.classList.add('is-open'));
}

function closePanel() {
    if (!els.root) {
        return;
    }
    els.root.classList.remove('is-open');
    setFabVisible(true);
    window.setTimeout(() => {
        if (!els.root.classList.contains('is-open')) {
            els.root.hidden = true;
        }
    }, 180);
}

function render() {
    if (!els.root) {
        return;
    }
    renderFolders();
    renderGrid();
    renderArmed();
    const total = library.images.length;
    els.count.textContent = total ? String(total) : '';
}

function renderFolders() {
    els.folders.textContent = '';
    for (const folder of library.folders) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = `imgdeck-folder${folder.id === library.currentFolderId ? ' is-active' : ''}`;
        chip.dataset.folderId = folder.id;
        chip.title = folderEditing ? '点击重命名' : `切到「${folder.name}」`;

        const name = document.createElement('span');
        name.textContent = folder.name;
        const count = document.createElement('em');
        count.textContent = String(imagesIn(folder.id).length);
        chip.append(name, count);

        if (folderEditing && folder.id !== DEFAULT_FOLDER_ID) {
            const remove = document.createElement('span');
            remove.className = 'imgdeck-folder-x';
            remove.dataset.act = 'delete-folder';
            remove.dataset.id = folder.id;
            remove.title = '删除文件夹';
            remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';
            chip.appendChild(remove);
        }

        els.folders.appendChild(chip);
    }
}

function renderGrid() {
    els.grid.textContent = '';
    const images = imagesIn(library.currentFolderId);
    for (const image of images) {
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.className = `imgdeck-tile${armedId === image.id ? ' is-armed' : ''}`;
        tile.dataset.imageId = image.id;
        tile.title = armedId === image.id ? '已选中，下一条消息带图' : '选中这张图';

        const img = new Image();
        img.alt = image.name || '';
        tile.appendChild(img);
        imageUrlFor(image).then(url => {
            if (url && img.isConnected) {
                img.src = url;
            }
        });

        if (armedId === image.id) {
            const check = document.createElement('span');
            check.className = 'imgdeck-tile-check';
            check.innerHTML = '<i class="fa-solid fa-check"></i>';
            tile.appendChild(check);
        }

        const remove = document.createElement('span');
        remove.className = 'imgdeck-tile-x';
        remove.dataset.act = 'delete-image';
        remove.dataset.id = image.id;
        remove.title = '删除这张图';
        remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        tile.appendChild(remove);

        els.grid.appendChild(tile);
    }

    els.empty.hidden = images.length > 0;
    els.grid.hidden = images.length === 0;
}

function renderArmed() {
    const armed = armedId ? library.images.find(image => image.id === armedId) : null;
    els.armed.hidden = !armed;
    if (armed) {
        els.armed.querySelector('span').innerHTML = '<i class="fa-solid fa-image"></i> 下一条消息会带上这张图';
    }
}

function setFabVisible(visible) {
    const fab = document.getElementById('imgdeck-fab');
    if (fab) {
        fab.classList.toggle('is-hidden', !visible);
    }
}

function mountFloatingButton() {
    if (document.getElementById('imgdeck-fab')) {
        return;
    }
    const button = document.createElement('div');
    button.id = 'imgdeck-fab';
    button.className = 'imgdeck-fab';
    button.title = '图片库';
    button.setAttribute('role', 'button');
    button.setAttribute('aria-label', '打开图片库');
    button.tabIndex = 0;
    button.innerHTML = '<i class="fa-solid fa-images"></i>';
    button.addEventListener('click', openPanel);
    button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openPanel();
        }
    });
    document.body.appendChild(button);
}

/* ------------------------------------------------------------------ *
 * Folders
 * ------------------------------------------------------------------ */

function selectFolder(folderId) {
    library.currentFolderId = folderId;
    persistLibrary().catch(error => console.warn('[image-deck] save failed', error));
    render();
}

async function createFolder() {
    const name = await promptText('文件夹名字', '新文件夹');
    if (!name) {
        return;
    }
    const folder = { id: makeId(), name: name.slice(0, 48) };
    library.folders.push(folder);
    library.currentFolderId = folder.id;
    await persistLibrary();
    render();
    toast(`已新建「${folder.name}」`);
}

async function renameFolder(folder) {
    const name = await promptText('重命名文件夹', folder.name);
    if (!name || name === folder.name) {
        return;
    }
    folder.name = name.slice(0, 48);
    await persistLibrary();
    render();
}

async function deleteFolderConfirmed(folder) {
    if (folder.id === DEFAULT_FOLDER_ID) {
        return;
    }
    const confirmed = await confirmDialog(`删除文件夹「${folder.name}」？里面的图片会移到「默认」。`);
    if (!confirmed) {
        return;
    }
    for (const image of library.images) {
        if (image.folderId === folder.id) {
            image.folderId = DEFAULT_FOLDER_ID;
        }
    }
    library.folders = library.folders.filter(item => item.id !== folder.id);
    if (library.currentFolderId === folder.id) {
        library.currentFolderId = DEFAULT_FOLDER_ID;
    }
    await persistLibrary();
    render();
    toast('文件夹已删除，图片移到了「默认」');
}

/* ------------------------------------------------------------------ *
 * Images
 * ------------------------------------------------------------------ */

async function onFilesPicked() {
    const files = Array.from(els.fileInput.files || []);
    els.fileInput.value = '';
    if (!files.length) {
        return;
    }
    let added = 0;
    for (const file of files) {
        try {
            const blob = await normalizeImage(file);
            const record = await storeImageRecord(blob, file.name);
            library.images.push(record);
            added++;
        } catch (error) {
            console.error('[image-deck] add image failed', error);
            toast(`有一张图片没加上：${shortError(error)}`);
        }
    }
    if (added) {
        await persistLibrary();
        render();
        toast(`已添加 ${added} 张图片`);
    }
}

async function deleteImageConfirmed(image) {
    const confirmed = await confirmDialog('删除这张图片？这个操作不能撤销。');
    if (!confirmed) {
        return;
    }
    await deleteImage(image);
    toast('图片已删除');
}

/* ------------------------------------------------------------------ *
 * Attach the armed image to the next user message
 * ------------------------------------------------------------------ */

async function onMessageSent(messageId) {
    const current = readArmedId();
    if (!current || !ctx) {
        return;
    }
    const image = library.images.find(item => item.id === current);
    if (!image) {
        clearArmed(true);
        return;
    }

    const index = Number(messageId);
    const message = Number.isInteger(index)
        ? ctx.chat?.[index]
        : ctx.chat?.[ctx.chat.length - 1];
    if (!message || !message.is_user) {
        return;
    }

    try {
        const url = await uploadImage(image);
        message.extra = message.extra || {};
        const media = Array.isArray(message.extra.media) ? message.extra.media : [];
        message.extra.media = [...media, { url, type: 'image', title: image.name, source: 'upload' }];
        message.extra.inline_image = true;
        await ctx.saveChat?.();
        if (ctx.powerUserSettings?.media_inlining === false) {
            toast('图片已随消息发出，但「媒体内联」关着，模型可能看不到');
        } else {
            toast('图片已随这条消息发给 AI');
        }
    } catch (error) {
        console.error('[image-deck] attaching image failed', error);
        toast(`图片没带上：${shortError(error)}`);
    } finally {
        clearArmed(true);
    }
}

/* ------------------------------------------------------------------ *
 * Chat lifecycle
 * ------------------------------------------------------------------ */

function bindChatEvents() {
    if (!ctx?.eventSource) {
        return;
    }
    try {
        if (ctx.eventTypes?.CHAT_CHANGED) {
            ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => {
                window.setTimeout(syncArmed, 250);
            });
        }
        if (ctx.eventTypes?.MESSAGE_SENT) {
            ctx.eventSource.on(ctx.eventTypes.MESSAGE_SENT, onMessageSent);
        }
    } catch (error) {
        console.warn('[image-deck] binding chat events failed', error);
    }
}

/* ------------------------------------------------------------------ *
 * Dialogs / toast
 * ------------------------------------------------------------------ */

async function promptText(title, defaultValue = '') {
    try {
        if (ctx?.callGenericPopup && ctx.POPUP_TYPE && ctx.POPUP_TYPE.INPUT !== undefined) {
            const result = await ctx.callGenericPopup(title, ctx.POPUP_TYPE.INPUT, defaultValue);
            return typeof result === 'string' ? result.trim() : '';
        }
    } catch (error) {
        console.warn('[image-deck] input popup failed', error);
    }
    const result = window.prompt(title, defaultValue);
    return String(result || '').trim();
}

async function confirmDialog(text) {
    try {
        if (ctx?.callGenericPopup && ctx.POPUP_TYPE) {
            const result = await ctx.callGenericPopup(text, ctx.POPUP_TYPE.CONFIRM);
            return result === ctx.POPUP_RESULT?.AFFIRMATIVE;
        }
    } catch (error) {
        console.warn('[image-deck] confirm popup failed', error);
    }
    return window.confirm(text);
}

function toast(message) {
    if (!els.toast || els.root?.hidden) {
        if (window.toastr?.info) {
            window.toastr.info(message);
        } else {
            console.log('[image-deck]', message);
        }
        return;
    }
    els.toast.textContent = message;
    els.toast.hidden = false;
    els.toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        els.toast.classList.remove('is-visible');
        window.setTimeout(() => {
            if (!els.toast.classList.contains('is-visible')) {
                els.toast.hidden = true;
            }
        }, 200);
    }, 2600);
}

function shortError(error) {
    const message = error?.message || String(error || '');
    return message.length > 120 ? `${message.slice(0, 119)}…` : message;
}
