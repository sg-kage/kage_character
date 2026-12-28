/**
 * ==============================================================================
 * Kage-Masu Database Script
 * ------------------------------------------------------------------------------
 * キャラクターデータベースの検索、表示、レベル計算、画像処理、
 * スクリーンショット生成などのメインロジックを管理するスクリプトです。
 * ==============================================================================
 */

/* =========================================
   1. グローバル設定・変数定義
   ========================================= */

/**
 * アプリケーション全体の設定定数
 */
const CONFIG = {
    // 属性ごとのカラーコード定義 (style.css の --attr-* と同期)
    attributes: {
        "赤": "#e06158",
        "緑": "#46b878",
        "黄": "#d6af4a",
        "青": "#4a8ad4"
    },
    // キャラクターの役割定義
    roles: ["アタッカー", "タンク", "サポーター"],
    // 正規表現パターン（再利用のため定数化）
    REGEX: {
        splitSpace: /[ 　]+/,             // 半角/全角スペースでの分割
        splitColon: /[:：]/,               // 半角/全角コロン
        splitName: /[&＆]/,                // キャラ名連結文字
        cleanName: /\[.*$/,                // [フェス限]などの表記削除用
        dynamicVal: /\{([\d.]+),\s*([\d.]+)\}/g, // 変動値プレースホルダ {min, max}
        effects: /『([^』]+)』/g,           // 『効果名』の抽出
        sanitize: /[\/\\?%*:|"<>]/g,       // ファイル名に使えない文字のサニタイズ
        unsafeChars: /[.*+?^${}()|[\]\\]/g // 正規表現エスケープ用
    }
};

/**
 * 状態管理変数 (State)
 */
let characters = [];          // 全キャラクターデータ
let lastFiltered = [];        // フィルタリング後のリスト
let selectedIdx = 0;          // 現在選択中のキャラのインデックス
let userPicked = false;       // 選択中のキャラが、先頭の自動表示ではなくユーザーが開いたものか
let positionSorted = false;   // ポジション順ソートフラグ

// フィルタリング条件
let selectedGroups = new Set();
let selectedNames = new Set();
let selectedEffects = new Set(); // 「効果名」、または押した時に選んでいた対象を付けた「enemy:効果名」
let selectedAttrs = new Set();
let selectedRoles = new Set();
let selectedGachas = new Set();
let selectedRarities = new Set();

// 計算・表示設定
let currentAffinity = 3;      // 現在の好感度Lv
let currentMagicLv = 5;        // 現在の魔力覚醒Lv（初期ボタンのactiveと一致）
let effectMode = 'and';       // 効果検索モード ('and' | 'or')
let effectTarget = '';        // 効果パネルで選んでいる対象 ('' | 'self' | 'ally' | 'enemy')
let tabMode = 0;              // 詳細タブモード (0:比較, 1:覚醒前, 2:覚醒後)
let showImages = false;       // 画像表示フラグ

// お気に入り
let favorites = new Set();
let showFavoritesOnly = false;

// URL(?favs=)経由で共有されたお気に入り一覧（表示専用フィルタ。自分の favorites とは別）
let sharedFavorites = null;

// 2体比較用にピン留めしたキャラ（null = 比較モードOFF）
let compareChar = null;

// 新キャラの NEW 表示（見つけてから NEW_BADGE_DAYS 日だけ出す）
const NEW_BADGE_DAYS = 7;
let newPositions = new Set();

// 似た性能のキャラ: 効果ごとの重み（珍しい効果ほど重い。prepareSearchData で計算）
const SIMILAR_LIMIT = 5;
const SIMILAR_MIN_SCORE = 0.15;
let simWeights = new Map();

// 空白を含む効果名（英語版の「ATK Up」など。検索用に正規化したもの。prepareSearchData で作る）
let spacedEffects = new Set();

// 直前の操作がキーボード（Tab）か、マウス・タッチか。作り直した部品へフォーカスを戻すのはキーボードの時だけ
let usingKeyboard = false;

// データロード排他制御
let isLoadingCharacters = false;

/**
 * DOM要素のキャッシュ
 * 頻繁にアクセスする要素を事前に取得しておくことで高速化を図る
 */
const ELS = {
    list: document.getElementById('list'),
    detail: document.getElementById('detail'),
    filter: document.getElementById('filter'),
    hitCount: document.getElementById('hit-count'),
    
    // ボタンエリア
    attrBtns: document.getElementById('attribute-btns'),
    roleBtns: document.getElementById('role-btns'),
    gachaBtns: document.getElementById('gacha-btns'),
    rarityBtns: document.getElementById('rarity-btns'),
    groupBtns: document.getElementById('group-btns'),
    nameBtns: document.getElementById('name-btns'),
    effectBtns: document.getElementById('effect-btns'),
    
    // コントロール
    captureBtn: document.getElementById('capture-btn'),
    compareBtn: document.getElementById('compare-btn'),
    sharedFavBanner: document.getElementById('shared-favs-banner'),
    sortBtn: document.getElementById('sort-btn'),
    imgBtn: document.getElementById("toggle-img-btn"),
    toggleRow: document.getElementById('filter-toggle-row'),
    
    // 数値表示・パネル
    affinityVal: document.getElementById('affinity-val'),
    magicVal: document.getElementById('magic-val'),
    listHeightSelect: document.getElementById('list-height-select'),
    fontSizeSelect: document.getElementById('font-size-select'),
    langSelect: document.getElementById('lang-select'),
    panelBtn: document.getElementById('toggle-panel-btn'),
    controlPanel: document.getElementById('level-control-panel'),
    
    // フィルターピル
    activeFilters: document.getElementById('active-filters'),

    // Lvボタンキャッシュ（initLevelUI後に確定）
    _affinityBtns: null,
    _magicBtns: null,
    getAffinityBtns() {
        if (!this._affinityBtns) this._affinityBtns = document.querySelectorAll('.magic-btn[data-kind="affinity"]');
        return this._affinityBtns;
    },
    getMagicBtns() {
        if (!this._magicBtns) this._magicBtns = document.querySelectorAll('.magic-btn[data-kind="magic"]');
        return this._magicBtns;
    }
};

// ボタン参照保持用マップ
const roleBtnMap = {};
const attrBtnMap = {};

/**
 * HTMLエスケープ（XSS対策）
 * JSON由来テキストをinnerHTMLに挿入する際に使用
 */
function escapeHtml(str) {
    if (!str || typeof str !== 'string') return str || '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

/**
 * span 等をボタンとしてキーボード操作できるようにする（Tab で到達、Enter/Space で click）
 * stopPropagation で親要素や document のキー処理に流さない
 */
function makeKeyboardButton(el, label) {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    if (label) el.setAttribute('aria-label', label);
    el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        el.click();
    });
}

/**
 * 選択中かどうかを、見た目（active）と読み上げ（aria-pressed）の両方へ反映する
 */
function setPressed(btn, on) {
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
}

/**
 * 端末で「視差効果を減らす」が有効なら、滑らかに動かさず一度で移動する
 */
function scrollMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

/**
 * enum系データ値（属性/ロール/ガチャ/レア度）の表示用変換
 * 内部の正規値（日本語）は変えず、表示時のみ i18n 辞書 data.* で解決する。
 * 辞書に無い値はそのまま返す（新しいカテゴリ値が来ても壊さない）
 */
function tData(category, value) {
    const key = `data.${category}.${value}`;
    const s = I18N.t(key);
    return s === key ? value : s;
}


/**
 * 一覧の属性の印。色だけに頼らないよう、属性ごとに形も変える（形は style.css の .attr-dot）
 */
function createAttrDot(attr) {
    const dot = document.createElement('span');
    dot.className = 'attr-dot';
    dot.dataset.attr = attr;
    dot.style.background = CONFIG.attributes[attr] || '#888';
    dot.setAttribute('role', 'img');
    dot.setAttribute('aria-label', tData('attribute', attr));
    return dot;
}

/**
 * 覚醒順（「特技1→奥義→…」）の表示用変換
 * データは全言語で日本語表記のため、区切りごとに data.arousal で解決する。
 */
function tArousal(text) {
    if (!text) return '';
    return text.split('→').map(t => tData('arousal', t.trim())).join('→');
}


/**
 * かな正規化ヘルパー
 * 検索時にひらがな・カタカナを同一視するための変換
 */
function hiraToKata(str) {
    return str.replace(/[ぁ-ゖ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}
function kataToHira(str) {
    return str.replace(/[ァ-ヶ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/**
 * 検索用テキスト正規化（NFKC + 小文字化 + ひらがな→カタカナ）
 * インデックス側・クエリ側の両方に適用して表記ゆれを吸収する
 */
function normalizeSearchText(str) {
    if (!str) return '';
    // iPhone の英語キーボードは ' を ’ で入力するため、' にそろえる
    return hiraToKata(String(str).normalize('NFKC').toLowerCase()).replace(/[‘’]/g, "'");
}

/**
 * 名前のうろ覚え検索用に、中黒・長音・ハイフン・空白などを取り除く（正規化済みの文字列に使う）
 */
function looseName(str) {
    return str.replace(/[・·.=\-‐–—ー\s']/g, '');
}


/* =========================================
   2. 初期化処理 (Entry Point)
   ========================================= */
document.addEventListener('DOMContentLoaded', async () => {
    // 0. i18n 辞書の読み込み完了を待つ（t() を安全に使えるようにする）
    await I18N.ready;

    // 1. ローディング表示
    ELS.list.innerHTML = `<li class="loading-state"><div class="loading-spinner"></div>${I18N.t('msg.loading')}</li>`;
    ELS.detail.innerHTML = `<div class="empty-state"><div class="empty-state-icon">&#128270;</div>${I18N.t('msg.selectChar')}</div>`;

    // 2. ローカルストレージからの設定読み込み
    loadSavedSettings();

    // 3. Wi-Fi判定と画像表示設定
    checkConnectionSettings();
    setupImageFallback();

    // 4. UIコンポーネントの初期化
    initLevelUI();
    setupStaticButtons();
    setupOptionPanel();
    setupCompactMenus();
    setupCaptureButton();
    setupTermTips();
    setupCompareButton();
    setupSimilarCharacters();
    setupHistoryNavigation();
    setupFavoriteTransfer();
    setupFavoriteSync();
    setupLangControl();
    setupThemeControl();
    setupFontSizeControl();
    setupListHeightControl();
    setupKeyboardNavigation();

    // 5. データロード開始
    loadCharacters();
    loadUpdateDate();
    showAiNotice();
});

/**
 * ローカルストレージからレベル設定を復元
 */
/**
 * レベル値を安全にパースする（'inf' / 数値 / 不正値に対応）
 */
function parseLevelValue(raw, fallback) {
    if (raw === 'inf') return 'inf';
    const n = parseInt(raw, 10);
    return Number.isFinite(n) ? n : fallback;
}

function loadSavedSettings() {
    const savedAff = safeGetItem('kage_affinity');
    const savedMag = safeGetItem('kage_magicLv');

    if (savedAff) currentAffinity = parseLevelValue(savedAff, 3);
    if (savedMag) currentMagicLv = parseLevelValue(savedMag, 5);

    loadFavorites();
}

/**
 * ネットワーク状況に応じた画像表示の自動切替
 */
function checkConnectionSettings() {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const isWifi = conn && conn.type === 'wifi';

    if (isWifi) {
        showImages = true; // Wi-Fi環境下なら自動ON（保存はしない）
    } else {
        // モバイル回線等では保存された設定を使用（デフォルトOFF）
        showImages = safeGetItem('kage_show_img') === 'true';
    }

    if (ELS.imgBtn) {
        ELS.imgBtn.textContent = showImages ? I18N.t('btn.imgOn') : I18N.t('btn.imgOff');
        ELS.imgBtn.classList.toggle("active", showImages);
    }
}

/**
 * キャラ画像の読み込み失敗時に、シルエットのプレースホルダへ差し替える。
 * 一覧(list-img / list-img-ex)・詳細(char-image)を1か所のキャプチャ
 * リスナーで一元処理する（error はバブルしないため capture=true で捕捉）。
 */
const IMG_PLACEHOLDER = 'data:image/svg+xml,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">' +
    '<rect width="96" height="96" rx="8" fill="#15151e"/>' +
    '<circle cx="48" cy="38" r="16" fill="#4a5268"/>' +
    '<path d="M20 84c0-15 12-24 28-24s28 9 28 24z" fill="#4a5268"/></svg>'
);

/**
 * 画像ファイル名のベース名を返す。
 * 画像は日本語名で保存されているため、en/tw では JSON の image を使う。
 */
function charImageBase(char) {
    return char.image || char.name;
}

/**
 * 表示名からキャラ名部分だけを取り出して配列で返す。
 * ja/tw は「キャラ名[肩書]」、en は「Title: Character Name」の形式。
 */
function baseNamesOf(name) {
    let base;
    if (name.includes('[')) {
        base = name.split('[')[0];
    } else {
        const parts = name.split(CONFIG.REGEX.splitColon);
        base = parts.length > 1 ? parts.slice(1).join(':') : name;
    }
    return base.split(CONFIG.REGEX.splitName).map(n => n.trim()).filter(Boolean);
}

function setupImageFallback() {
    document.addEventListener('error', (e) => {
        const t = e.target;
        if (!t || t.tagName !== 'IMG') return;
        if (!t.classList.contains('list-img') &&
            !t.classList.contains('list-img-ex') &&
            !t.classList.contains('char-image')) return;
        // 縮小版・詳細用が未生成のキャラ（追加直後など）は原寸版で出し直す
        if (t.dataset.full) {
            const full = t.dataset.full;
            delete t.dataset.full;
            t.src = full;
            return;
        }
        if (t.dataset.ph) return; // 二重差し替え防止（プレースホルダ自体の失敗を含む）
        t.dataset.ph = '1';
        t.classList.add('img-placeholder');
        t.src = IMG_PLACEHOLDER;
    }, true);
}


/* =========================================
   3. レベル操作・計算ロジック
   ========================================= */

/**
 * レベル表示UIの初期描画
 */
function initLevelUI() {
    updateLevelDisplay('affinity', currentAffinity);
    updateLevelDisplay('magic', currentMagicLv);

    // Lvボタンのクリックをイベント委譲で処理
    const panel = document.getElementById('level-control-panel');
    if (panel) {
        panel.addEventListener('click', (e) => {
            const btn = e.target.closest('.magic-btn');
            if (!btn) return;
            const kind = btn.dataset.kind;
            const lv = btn.dataset.lv === 'inf' ? 'inf' : parseInt(btn.dataset.lv);
            if (kind === 'affinity') setAffinity(lv);
            else if (kind === 'magic') setMagicLv(lv);
        });
    }
}

/**
 * 保存を禁じた設定のブラウザでは localStorage に触るだけで例外になるため、読み出しは必ずここを通す
 */
function safeGetItem(key) {
    try { return localStorage.getItem(key); }
    catch (e) { return null; }
}

function safeSetItem(key, value) {
    try { localStorage.setItem(key, value); }
    catch (e) { console.warn('localStorage quota exceeded:', key); }
}

function setAffinity(lv) {
    currentAffinity = lv;
    safeSetItem('kage_affinity', lv);
    updateLevelDisplay('affinity', lv);
    refreshDetail();
}

function setMagicLv(lv) {
    currentMagicLv = lv;
    safeSetItem('kage_magicLv', lv);
    updateLevelDisplay('magic', lv);
    refreshDetail();
}

function lvText(lv) {
    return lv === 'inf' ? '∞' : String(lv);
}

/**
 * レベル表示（数値テキストとボタンのアクティブ化）の更新
 */
function updateLevelDisplay(type, lv) {
    const el = type === 'affinity' ? ELS.affinityVal : ELS.magicVal;
    const btns = type === 'affinity' ? ELS.getAffinityBtns() : ELS.getMagicBtns();
    
    if(el) el.textContent = lvText(lv);
    
    btns.forEach(btn => {
        setPressed(btn, btn.dataset.lv == lv);
    });

    if (ELS.panelBtn) {
        const text = I18N.t('btn.lvSettingNow', { skill: lvText(currentAffinity), item: lvText(currentMagicLv) });
        ELS.panelBtn.textContent = text;
        ELS.panelBtn.setAttribute('aria-label', `${I18N.t('btn.ariaLvSetting')} (${text})`);
    }
}

/**
 * 詳細画面の再描画（レベル変更時などに呼び出し）
 */
function refreshDetail() {
    if(lastFiltered.length > 0 && lastFiltered[selectedIdx]) {
        // 検索キーワードハイライトを維持しつつ再描画
        showDetail(lastFiltered[selectedIdx], getCurrentHighlightKeywords());
    }
}

/**
 * テキスト内の変動値を現在のレベルに基づいて置換・計算する
 * @param {string} text - 対象テキスト（例: "威力{100, 200}%"）
 * @param {string} type - 計算タイプ ('affinity' | 'magic')
 * @returns {string} 計算後のHTML文字列
 */
function replaceDynamicValues(text, type) {
    if (!text) return text;
    
    return text.replace(CONFIG.REGEX.dynamicVal, (match, minStr, maxStr) => {
        const min = parseFloat(minStr);
        const max = parseFloat(maxStr);
        let val;
        let isInf = false;

        if (type === 'affinity') {
            // 好感度ボーナス計算（線形補間）
            if (currentAffinity === 'inf') {
                isInf = true;
            } else {
                // Lv1=min, Lv10=max -> 9ステップ
                const step = (max - min) / 9;
                val = min + (step * (currentAffinity - 1));
            }
        } else {
            // 魔力覚醒ボーナス計算（段階的）
            if (currentMagicLv === 'inf') {
                isInf = true;
            } else {
                const diff = (max - min) / 2;
                if (currentMagicLv <= 2) val = min;
                else if (currentMagicLv <= 4) val = min + diff;
                else val = max;
            }
        }
        
        // ハイライト付きで数値を返す
        if (isInf) {
            return `<span class="lv-highlight">${min.toFixed(2)}～${max.toFixed(2)}</span>`;
        }
        return `<span class="lv-highlight">${val.toFixed(2)}</span>`; 
    });
}


/* =========================================
   4. UIセットアップ (ボタン・フィルタ)
   ========================================= */

function setupStaticButtons() {
    // --- ロール (Role) ボタン ---
    const roleFrag = document.createDocumentFragment();
    CONFIG.roles.forEach(role => {
        const btn = document.createElement('button');
        btn.textContent = tData('role', role);
        btn.className = "attr-btn role-btn";
        
        btn.setAttribute('aria-pressed', 'false');
        btn.onclick = () => {
            if (selectedRoles.has(role)) selectedRoles.delete(role);
            else selectedRoles.add(role);
            btn.setAttribute('aria-pressed', selectedRoles.has(role) ? 'true' : 'false');
            updateRoleBtnColors();
            updateList(true, true);
        };
        roleFrag.appendChild(btn);
        roleBtnMap[role] = btn;
    });
    ELS.roleBtns.appendChild(roleFrag);

    // --- 属性 (Attribute) ボタン ---
    const attrFrag = document.createDocumentFragment();
    ["赤","緑","黄","青"].forEach(attr => {
        const btn = document.createElement('button');
        btn.textContent = tData('attribute', attr);
        btn.className = "attr-btn";
        btn.dataset.attr = attr;

        btn.setAttribute('aria-pressed', 'false');
        btn.onclick = () => {
            if (selectedAttrs.has(attr)) selectedAttrs.delete(attr);
            else selectedAttrs.add(attr);
            btn.setAttribute('aria-pressed', selectedAttrs.has(attr) ? 'true' : 'false');
            updateAttrBtnColors();
            updateList(true, true);
        };
        attrFrag.appendChild(btn);
        attrBtnMap[attr] = btn;
    });
    ELS.attrBtns.appendChild(attrFrag);
    updateAttrBtnColors();

    // --- 各種トグル開閉ボタン ---
    createToggleBtn("name-toggle-btn", I18N.t('toggle.name'), "name-btns");
    createToggleBtn("group-toggle-btn", I18N.t('toggle.group'), "group-btns");
    createToggleBtn("effect-toggle-btn", I18N.t('toggle.effect'), "effect-btns");
    createToggleBtn("gacha-toggle-btn", I18N.t('toggle.gacha'), "gacha-btns");
    createToggleBtn("rarity-toggle-btn", I18N.t('toggle.rarity'), "rarity-btns");

    // --- 画像ON/OFFボタン ---
    if (ELS.imgBtn) {
        ELS.imgBtn.onclick = () => {
            showImages = !showImages;
            ELS.imgBtn.textContent = showImages ? I18N.t('btn.imgOn') : I18N.t('btn.imgOff');
            ELS.imgBtn.classList.toggle("active", showImages);
            
            // Wi-Fiでない場合のみ設定を保存（意図しないギガ消費を防ぐ配慮）
            const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
            const isWifi = conn && conn.type === 'wifi';
            if (!isWifi) {
                safeSetItem('kage_show_img', showImages);
            }

            updateList(false); // リスト再描画（画像枠の生成/削除）
        };
    }

    // --- お気に入りフィルタボタン ---
    const favBtn = document.createElement('button');
    favBtn.id = 'fav-filter-btn';
    favBtn.textContent = '★';
    favBtn.title = I18N.t('btn.favTitle');
    favBtn.setAttribute('aria-label', I18N.t('btn.favTitle'));
    favBtn.setAttribute('aria-pressed', 'false');
    favBtn.onclick = () => {
        showFavoritesOnly = !showFavoritesOnly;
        favBtn.classList.toggle('active', showFavoritesOnly);
        favBtn.setAttribute('aria-pressed', showFavoritesOnly ? 'true' : 'false');
        updateList(true, true);
    };
    const buttonGroup = document.querySelector('.button-group');
    if (buttonGroup) buttonGroup.prepend(favBtn);

    // --- ソートボタン ---
    ELS.sortBtn.onclick = () => {
        positionSorted = !positionSorted;
        ELS.sortBtn.setAttribute("aria-pressed", positionSorted ? "true" : "false");
        updateList(true, true);
    };

    // --- 検索ボックス (Debounce処理付き) ---
    let searchTimeout;
    ELS.filter.addEventListener('input', () => {
        updateSearchClearVisibility();
        clearTimeout(searchTimeout);
        ELS.list.classList.add('is-searching');
        searchTimeout = setTimeout(() => {
            ELS.list.classList.remove('is-searching');
            updateList(true);
        }, 300);
    });

    // --- 検索クリア (×) ボタン ---
    const searchClearBtn = document.getElementById('search-clear-btn');
    if (searchClearBtn) {
        searchClearBtn.onclick = () => {
            ELS.filter.value = '';
            updateSearchClearVisibility();
            ELS.filter.focus();
            updateList(true);
        };
    }
}

/**
 * 検索クリアボタンの表示/非表示を入力内容に応じて切り替え
 */
function updateSearchClearVisibility() {
    const btn = document.getElementById('search-clear-btn');
    if (btn) btn.classList.toggle('is-hidden', !ELS.filter.value);
}

/**
 * すべてのフィルタ条件・検索キーワードを一括解除
 */
function clearAllFilters() {
    [selectedAttrs, selectedRoles, selectedGachas, selectedRarities,
     selectedGroups, selectedNames, selectedEffects].forEach(s => s.clear());
    effectTarget = '';
    setupEffectButtons();

    showFavoritesOnly = false;
    const favBtn = document.getElementById('fav-filter-btn');
    if (favBtn) {
        favBtn.classList.remove('active');
        favBtn.setAttribute('aria-pressed', 'false');
    }

    ELS.filter.value = '';
    updateSearchClearVisibility();

    // ボタンの見た目をリセット
    updateAttrBtnColors();
    updateRoleBtnColors();
    Object.values(attrBtnMap).concat(Object.values(roleBtnMap))
        .forEach(btn => btn.setAttribute('aria-pressed', 'false'));
    document.querySelectorAll(
        '#gacha-btns .group-btn.active, #rarity-btns .group-btn.active, ' +
        '#group-btns .group-btn.active, #name-btns .group-btn.active, #effect-btns .group-btn.active'
    ).forEach(btn => setPressed(btn, false));

    updateList(true, true);
}

/**
 * 絞り込み条件の数（検索語も1つと数える。共有されたお気に入りは専用の解除ボタンがあるので含めない）
 */
function countFilters() {
    return [selectedAttrs, selectedRoles, selectedGachas, selectedRarities,
        selectedGroups, selectedNames, selectedEffects].reduce((n, set) => n + set.size, 0)
        + (isTargetOnly() ? 1 : 0) + (showFavoritesOnly ? 1 : 0) + (ELS.filter.value.trim() ? 1 : 0);
}

/**
 * 開閉トグルボタンを作成するヘルパー
 */
function createToggleBtn(id, text, targetId) {
    const btn = document.createElement('button');
    btn.id = id;
    btn.textContent = text;
    btn.className = "attr-btn toggle-btn";
    
    const panel = document.getElementById(targetId);
    btn.onclick = () => {
        panel.classList.toggle('is-open');
        // 開閉の矢印と選択件数の表示を一元管理している関数に任せる
        updateToggleBtnCounts();
    };
    ELS.toggleRow.appendChild(btn);
}

/**
 * ボタン群の選択状態に応じてスタイルを更新する汎用関数
 */
function updateBtnColors(btnMap, selectedSet) {
    for (const [key, btn] of Object.entries(btnMap)) {
        if (btn) btn.classList.toggle('is-selected', selectedSet.has(key));
    }
}

function updateRoleBtnColors() {
    updateBtnColors(roleBtnMap, selectedRoles);
}

function updateAttrBtnColors() {
    updateBtnColors(attrBtnMap, selectedAttrs);
}



/* =========================================
   5. 検索・リスト表示ロジック
   ========================================= */

/**
 * 検索窓の入力を正規化して配列で返す
 */
function getCurrentFilterKeywords() {
    return normalizeSearchText(ELS.filter.value)
        // 「特殊: シールド」のようにコロンの後に空白があっても、項目指定として扱う
        .replace(/([^\s:]+):\s+/g, (m, key) => Object.hasOwn(SEARCH_FIELD_MAP, key.replace(/^-/, '')) ? `${key}:` : m)
        .trim()
        .split(CONFIG.REGEX.splitSpace)
        .filter(k => k);
}

// 項目指定検索の項目名 → 検索するフィールド (例: "特技:攻撃" で skill1/2 を検索)
const SEARCH_FIELD_MAP = {
    "特殊": ["traits"], "trait": ["traits"], "traits": ["traits"],
    "特技": ["skill1", "skill2"], "skill": ["skill1", "skill2"],
    "奥義": ["ultimate","ex_ultimate"], "奧義": ["ultimate","ex_ultimate"], "ult": ["ultimate","ex_ultimate"], "ultimate": ["ultimate","ex_ultimate"],
    "魔道具": ["magic_item1", "magic_item2"], "magic": ["magic_item1", "magic_item2"], "item": ["magic_item1", "magic_item2"],
    "コンボ": ["combo"], "連擊": ["combo"], "combo": ["combo"],
    "通常": ["normal_attack"], "普攻": ["normal_attack"], "普通攻擊": ["normal_attack"], "normal": ["normal_attack"]
};

/**
 * 「ATK Up」のように空白を含む効果名は、途中で区切らず1つの語にまとめる（先頭の「-」と「項目名:」は外して比べる）
 */
function joinEffectNames(words) {
    const MAX_WORDS = 6;
    const joined = [];
    for (let i = 0; i < words.length;) {
        const prefix = words[i].match(/^-?(?:[^\s:]+:)?/)[0];
        let n = Math.min(MAX_WORDS, words.length - i);
        while (n > 1 && !spacedEffects.has(words.slice(i, i + n).join(' ').slice(prefix.length))) n--;
        joined.push(words.slice(i, i + n).join(' '));
        i += n;
    }
    return joined;
}

/**
 * 検索窓の語を解釈する。先頭が - の語は除外、「項目名:語」は項目指定（未知の項目名なら語全体で全文検索）
 * phrase は「攻撃力アップ」のような効果名を本文の「攻撃力を…アップ」に当てる正規表現（効果名の形でなければ null）
 * isEffect は空白を含む効果名そのもの（ATK Up など）。項目指定が無ければ、本文ではなく効果の一覧で判定する
 * @returns {{text: string, fields: string[]|null, exclude: boolean, phrase: RegExp|null, isEffect: boolean}[]}
 */
function parseSearchTokens() {
    return joinEffectNames(getCurrentFilterKeywords()).flatMap(raw => {
        const exclude = raw.startsWith('-');
        const body = exclude ? raw.slice(1) : raw;
        // 「シールド -」と入力途中の - だけの語では絞り込まない
        if (!body) return [];
        const [key, val] = body.split(CONFIG.REGEX.splitColon);
        const byField = val && Object.hasOwn(SEARCH_FIELD_MAP, key);
        const text = byField ? val : body;
        const pattern = effectPhrasePattern(text);
        return [{
            text,
            fields: byField ? SEARCH_FIELD_MAP[key] : null,
            exclude,
            phrase: pattern ? new RegExp(pattern, 'i') : null,
            isEffect: spacedEffects.has(text)
        }];
    });
}

/**
 * 検索語が、キャラの指定した項目の本文に当たるか
 */
function fieldMatches(char, field, token) {
    return (char._fieldSearch?.[field] || '').includes(token.text)
        || (token.phrase !== null && token.phrase.test(char._fieldPlain?.[field] || ''));
}

function tokenMatches(char, token) {
    if (token.fields) return token.fields.some(f => fieldMatches(char, f, token));
    return token.isEffect ? char._effectNames.has(token.text) : char._search.includes(token.text);
}

/**
 * 検索語に当たるキャラを判定する関数を返す。
 * どのキャラにも当たらない時だけ、名前の「・」や「ー」の違いを無視して探し直す（シドカゲノー、シャドー など）
 */
function createTextMatcher(tokens) {
    const exact = char => tokens.every(t => tokenMatches(char, t) !== t.exclude);
    if (!tokens.some(t => !t.exclude && !t.fields) || characters.some(exact)) return exact;

    const looseTokens = tokens.map(t => ({ ...t, loose: t.exclude || t.fields ? '' : looseName(t.text) }));
    return char => looseTokens.every(t => tokenMatches(char, t) !== t.exclude
        || (t.loose.length >= 2 && char._nameLoose.includes(t.loose)));
}

/**
 * 検索語がすべて名前に当たるキャラは 0、別名まで含めて当たるキャラは 1、それ以外は 2
 */
function nameRank(char, tokens) {
    if (tokens.every(t => char._nameSearch.includes(t.text))) return 0;
    return tokens.every(t => char._nameSearch.includes(t.text) || char._aliasSearch.includes(t.text)) ? 1 : 2;
}

/**
 * 詳細画面のハイライトに使うキーワード配列を返す（除外語は含めない）
 */
function getCurrentHighlightKeywords() {
    return parseSearchTokens().filter(t => !t.exclude).map(t => t.text);
}

// 一覧のヒット箇所タグ。詳細の表示順で、ラベルは検索コマンド名からコロンを外したもの
const HIT_TAG_GROUPS = [
    ['search.cmdUltimate', ['ex_ultimate', 'ultimate']],
    ['search.cmdSkill', ['skill1', 'skill2']],
    ['search.cmdTraits', ['traits']],
    ['search.cmdCombo', ['combo']],
    ['search.cmdNormal', ['normal_attack']],
    ['search.cmdMagic', ['magic_item1', 'magic_item2']]
];

/**
 * 検索語がキャラのどの項目に書かれているかを返す
 * @param {{text: string, fields: string[]|null, phrase: RegExp|null}[]} tokens - 除外でない検索語
 * @returns {{label: string, fields: string[]}[]}
 */
function hitTagsOf(char, tokens) {
    if (!tokens.length) return [];
    const hit = f => tokens.some(t => (!t.fields || t.fields.includes(f)) && fieldMatches(char, f, t));
    return HIT_TAG_GROUPS
        .filter(([, fields]) => fields.some(hit))
        .map(([key, fields]) => ({ label: I18N.t(key).replace(/[:：]$/, ''), fields }));
}

/**
 * 詳細で、指定した項目（data-field）にある最初のヒット箇所へスクロールする（ヒットが無ければ項目の先頭）
 */
function scrollToHitInFields(fields) {
    // 2体比較では選択中のキャラが後ろの .char-detail-wrap
    const wrap = [...ELS.detail.querySelectorAll('.char-detail-wrap')].pop();
    if (!wrap) return;
    const sections = [...wrap.querySelectorAll('.char-section[data-field]')].filter(s => fields.includes(s.dataset.field));
    const target = sections.map(s => s.querySelector('.hit')).find(Boolean) || sections[0];
    if (target) target.scrollIntoView({ block: 'center', behavior: scrollMotion() });
}

/**
 * DOMツリー内のテキストノードを走査してキーワードをハイライト（<span>タグ化）する
 */
function applyHighlightDOM(root, keywords) {
    if (!root || !keywords || !keywords.length) return;
    
    // 安全なキーワードリスト作成（かな表記ゆれ展開 + エスケープ処理）
    // 検索はカタカナ正規化済みのため、DOM上のひらがな表記にもマッチするよう両変種を生成
    const variantSet = new Set();
    keywords
        .filter(k => k && k.trim())
        .slice(0, 10)
        .forEach(k => {
            variantSet.add(k);
            variantSet.add(hiraToKata(k));
            variantSet.add(kataToHira(k));
        });
    const safeWords = Array.from(variantSet)
        .map(k => k.replace(CONFIG.REGEX.unsafeChars, '\\$&'));

    if (!safeWords.length) return;

    highlightEffectPhrases(root, keywords);

    const splitRegex = new RegExp(`(${safeWords.join('|')})`, 'gi');
    const testRegex = new RegExp(`^(${safeWords.join('|')})$`, 'i');

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            // 親が既にハイライト済み要素の場合はスキップ
            if (!node.parentElement || node.parentElement.closest('.hit') || !node.nodeValue.trim()) {
                return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        }
    });

    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    nodes.forEach(node => {
        const parts = node.nodeValue.split(splitRegex);
        if (parts.length > 1) {
            const frag = document.createDocumentFragment();
            parts.forEach(part => {
                if (testRegex.test(part)) {
                    const span = document.createElement('span');
                    span.className = 'hit';
                    span.textContent = part;
                    frag.appendChild(span);
                } else {
                    frag.appendChild(document.createTextNode(part));
                }
            });
            node.parentNode.replaceChild(frag, node);
        }
    });
}

/**
 * 「防御力ダウン」のような効果名で、本文の「防御力を10秒間10%ダウン」をハイライトする。
 * 数値は別の <span> なので、テキストノードをまたいで照合する
 */
const EFFECT_VERBS_EN = { up: 'rais\\w+|increas\\w+', down: 'lower\\w*|decreas\\w+|reduc\\w+', cut: 'cut\\w*|reduc\\w+' };
const EFFECT_VERBS = { 'アップ': 'アップ', 'ダウン': 'ダウン|減少', 'カット': 'カット', '提升': '提升', '降低': '降低', '減少': '減少' };

/**
 * 効果名を、本文の「〇〇を…アップ」に当てる正規表現の文字列にする（効果名の形でなければ null）
 */
function effectPhrasePattern(keyword) {
    // 英語の本文は「raises ATK by 20%」の順
    const en = keyword.match(/^(.+) (up|down|cut)$/i);
    if (en) return `(?:${EFFECT_VERBS_EN[en[2].toLowerCase()]})[^.\\n]{0,60}?\\b${en[1].replace(CONFIG.REGEX.unsafeChars, '\\$&')}\\b`;

    const verb = Object.keys(EFFECT_VERBS).find(v => keyword.length > v.length && keyword.endsWith(v));
    if (!verb) return null;
    const stat = keyword.slice(0, -verb.length).replace(CONFIG.REGEX.unsafeChars, '\\$&');
    // 「攻撃力が最も高い味方の与ダメージをアップ」は攻撃力アップではない（検索用の本文はひらがなをカタカナにしてある）
    // 「攻撃力、防御力、行動速度を10%アップ」のような並記は、「、」「と」でつながる名前の後の「を」まで読み飛ばす
    const listed = '(?:(?:[、とト][^、，,＋。\\nをヲ\\d]{2,12}){1,4}[をヲ])?';
    return `${stat}(?![がガ]最[もモ]|最強)${listed}(?:[^、，,＋。\\n()]|\\([^()]*\\)){0,40}?(?:${EFFECT_VERBS[verb]})`;
}

function highlightEffectPhrases(root, keywords) {
    const patterns = keywords.map(effectPhrasePattern).filter(Boolean);
    if (!patterns.length) return;

    const nodes = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: node => node.parentElement?.closest('.hit') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    while (walker.nextNode()) nodes.push(walker.currentNode);

    let text = '';
    const starts = nodes.map(n => { const s = text.length; text += n.nodeValue; return s; });
    const ranges = nodes.map(() => []);
    for (const m of text.matchAll(new RegExp(patterns.join('|'), 'gi'))) {
        const end = m.index + m[0].length;
        nodes.forEach((n, i) => {
            const a = Math.max(m.index, starts[i]) - starts[i];
            const b = Math.min(end, starts[i] + n.nodeValue.length) - starts[i];
            if (a < b) ranges[i].push([a, b]);
        });
    }

    nodes.forEach((node, i) => {
        if (!ranges[i].length) return;
        const v = node.nodeValue;
        const frag = document.createDocumentFragment();
        let pos = 0;
        ranges[i].forEach(([a, b]) => {
            if (a < pos) return;
            if (a > pos) frag.appendChild(document.createTextNode(v.slice(pos, a)));
            const span = document.createElement('span');
            span.className = 'hit hit-effect';
            span.textContent = v.slice(a, b);
            frag.appendChild(span);
            pos = b;
        });
        if (pos < v.length) frag.appendChild(document.createTextNode(v.slice(pos)));
        node.parentNode.replaceChild(frag, node);
    });
}

/**
 * キャラクターリストの更新（フィルタリング実行）
 * @param {boolean} resetSelect - 選択状態をリセットして先頭を表示するか
 * @param {boolean} keepPicked - resetSelect でも、ユーザーが開いたキャラが結果に残っていれば選んだままにするか
 */
function updateList(resetSelect=false, keepPicked=false) {
    const selectedPos = lastFiltered[selectedIdx]?.position;
    const searchTokens = parseSearchTokens();
    const hitTokens = searchTokens.filter(t => !t.exclude);
    const matchesText = createTextMatcher(searchTokens);

    // --- フィルタリング実行 ---
    let filtered = characters.filter(char => {
        if (!char._search) return false;

        // 0. お気に入りフィルタ
        if (showFavoritesOnly && !favorites.has(String(char.position))) return false;
        if (sharedFavorites && !sharedFavorites.has(String(char.position))) return false;

        // 1. テキスト検索（キーワードごとのAND検索。除外語は当たったら外す）
        if (!matchesText(char)) return false;

        // 2. ボタンフィルタ判定
        if (selectedAttrs.size > 0 && !selectedAttrs.has(char.attribute)) return false;
        if (selectedRoles.size > 0 && !selectedRoles.has(char.role)) return false;
        if (selectedGachas.size > 0 && !selectedGachas.has(char.gacha)) return false;
        if (selectedRarities.size > 0 && !selectedRarities.has(char.rarity)) return false;
        if (selectedGroups.size > 0 && !(char.group || []).some(g => selectedGroups.has(g))) return false;
        
        // 名前フィルタ（バリエーション違いを同一視）
        if (selectedNames.size > 0) {
            if (!baseNamesOf(char.name).some(n => selectedNames.has(n))) return false;
        }

        // 効果フィルタ（AND/OR モード対応）
        if (selectedEffects.size > 0) {
            const has = key => (effectKeyTarget(key) ? char._effectTags : char._effectAny).has(key);
            if (effectMode === 'and') {
                for (const e of selectedEffects) if (!has(e)) return false;
            } else {
                let hit = false;
                for (const e of selectedEffects) if (has(e)) { hit = true; break; }
                if (!hit) return false;
            }
        } else if (isTargetOnly()) {
            let hit = false;
            for (const t of char._effectTags) if (t.startsWith(effectTarget + ':')) { hit = true; break; }
            if (!hit) return false;
        }
        return true;
    });

    // --- ソート ---
    if (positionSorted) {
        filtered.sort((a,b) => (parseInt(a.position)||999) - (parseInt(b.position)||999));
    } else {
        // 名前で探している時は、スキル文などに当たっただけのキャラより先に本人を出す（同順位は元の並びのまま）
        const nameTokens = hitTokens.filter(t => !t.fields);
        if (nameTokens.length) {
            const rank = new Map(filtered.map(c => [c, nameRank(c, nameTokens)]));
            filtered.sort((a, b) => rank.get(a) - rank.get(b));
        }
    }

    // --- 結果反映 ---
    lastFiltered = filtered;
    ELS.hitCount.textContent = I18N.t('msg.hitCount', { count: filtered.length });

    // 詳細画面でハイライトするためのキーワード抽出（コロン除去）
    const highlightKeywords = getCurrentHighlightKeywords();

    // --- DOM生成 ---
    const scrollTop = ELS.list.scrollTop;
    ELS.list.innerHTML = "";
    const fragment = document.createDocumentFragment();

    filtered.forEach((char, idx) => {
        const li = document.createElement('li');
        li.dataset.pos = char.position;

        // 0. 属性の印
        li.appendChild(createAttrDot(char.attribute));

        // 1. お気に入りスター
        // お気に入りは char.position をキーにする（CharacterID は配列インデックスに
        // 過ぎず、データ並び替えで値がずれるため識別子として不適切）
        const favId = String(char.position);
        const isFav = favorites.has(favId);
        const favStar = document.createElement('span');
        favStar.className = 'fav-star' + (isFav ? ' is-fav' : '');
        favStar.textContent = isFav ? '★' : '☆';
        makeKeyboardButton(favStar, `${char.name} ${I18N.t('btn.ariaFavStar')}`);
        favStar.setAttribute('aria-pressed', isFav ? 'true' : 'false');
        favStar.onclick = (e) => {
            e.stopPropagation();
            toggleFavorite(favId);
        };
        li.appendChild(favStar);

        // 2. 名前の前：通常画像 (name.webp)
        if (showImages) {
            const imgArea1 = document.createElement('div');
            imgArea1.className = 'list-img-area';

            const img1 = document.createElement('img');
            img1.src = `image/thumb/${charImageBase(char)}.webp`;
            img1.dataset.full = `image/characters/${charImageBase(char)}.webp`;
            img1.className = 'list-img';
            img1.loading = 'lazy';
            imgArea1.appendChild(img1);
            li.appendChild(imgArea1);
        }

        // 3. キャラ名
        const nameSpan = document.createElement('span');
        nameSpan.className = 'list-name';
        nameSpan.title = char.name;
        // 英語は「肩書: キャラ名」の順。幅が足りない時に肩書の方を縮めて、誰なのかが残るようにする
        const colon = I18N.locale === 'en' ? char.name.indexOf(': ') : -1;
        if (colon > 0) {
            nameSpan.classList.add('is-split');
            [['list-name-title', char.name.slice(0, colon + 2)], ['list-name-chara', char.name.slice(colon + 2)]].forEach(([cls, text]) => {
                const part = document.createElement('span');
                part.className = cls;
                part.textContent = text;
                nameSpan.appendChild(part);
            });
        } else {
            nameSpan.textContent = char.name;
        }
        applyHighlightDOM(nameSpan, highlightKeywords);
        li.appendChild(nameSpan);

        if (newPositions.has(String(char.position))) {
            const badge = document.createElement('span');
            badge.className = 'new-badge';
            badge.textContent = 'NEW';
            li.appendChild(badge);
        }

        const hitTags = hitTagsOf(char, hitTokens);
        if (hitTags.length) {
            const tagWrap = document.createElement('span');
            tagWrap.className = 'list-hits';
            hitTags.forEach(({ label, fields }) => {
                const tag = document.createElement('span');
                tag.className = 'hit-tag';
                tag.textContent = label;
                makeKeyboardButton(tag);
                tag.onclick = (e) => {
                    e.stopPropagation();
                    li.click();
                    scrollToHitInFields(fields);
                };
                tagWrap.appendChild(tag);
            });
            li.appendChild(tagWrap);
        }

        // 4. 文字の右：Ex画像 (name_Ex.webp)
        // Ex画像は全キャラ分は存在しない (現状2キャラのみ)。
        // JSON の has_ex フラグで出し分け、無駄な 404 を防止
        if (showImages && char.has_ex) {
            const img2 = document.createElement('img');
            img2.src = `image/thumb/${charImageBase(char)}_Ex.webp`;
            img2.dataset.full = `image/characters/${charImageBase(char)}_Ex.webp`;
            img2.className = 'list-img-ex';
            img2.loading = 'lazy';
            li.appendChild(img2);
        }

        li.onclick = () => { 
            pushHistoryForCharacter(char.position);
            userPicked = true;
            tabMode = 0; 
            showDetail(char, highlightKeywords); 
            selectedIdx = idx; 
            highlightSelected(); 
        };
        li.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            e.stopPropagation();
            li.click();
        });
        fragment.appendChild(li);
    });

    ELS.list.appendChild(fragment);

    // フィルタ更新時のスクロール位置保持
    if (!resetSelect) {
        ELS.list.scrollTop = scrollTop;
    }

    // フィルタ結果の先頭（または選択中）を表示
    if(filtered.length) {
        const keep = !resetSelect || (keepPicked && userPicked);
        const keptIdx = keep ? filtered.findIndex(c => c.position === selectedPos) : -1;
        if (keptIdx !== -1) {
            selectedIdx = keptIdx;
        } else {
            if (resetSelect) selectedIdx = 0;
            userPicked = false;
        }
        selectedIdx = Math.min(Math.max(selectedIdx, 0), filtered.length - 1);
        showDetail(filtered[selectedIdx], highlightKeywords);
        highlightSelected();
        if (resetSelect && keptIdx !== -1) centerSelectedInList();
    } else {
        // 空状態メッセージ
        if (characters.length > 0) {
            renderNoResults();
        }
        if (ELS.captureBtn) ELS.captureBtn.classList.add('is-hidden');
        if (ELS.compareBtn) ELS.compareBtn.classList.add('is-hidden');
    }

    // フィルタピル更新
    updateActiveFilterPills();

    // 現在のフィルタ状態をURLに反映（共有用）
    syncUrlWithFilters();
}

/**
 * 0件の画面。何のせいで0件なのかに合わせた案内と、条件をまとめて解除するボタンを出す
 */
function renderNoResults() {
    const filters = countFilters();
    const noFavorites = showFavoritesOnly && !favorites.size;
    const onlyQuery = filters === 1 && ELS.filter.value.trim();
    const message = I18N.t(noFavorites ? 'msg.noFavorites' : 'msg.noResults');
    const hint = I18N.t(noFavorites ? 'msg.noFavoritesSub' : onlyQuery ? 'msg.noResultsQuery' : 'msg.noResultsSub');

    ELS.list.innerHTML = `<li class="loading-state is-column">${message}<span class="loading-sub">${hint}</span></li>`;
    ELS.detail.innerHTML = `<div class="empty-state"><div class="empty-state-icon">&#128270;</div>${message}</div>`;
    if (!filters) return;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'no-results-clear';
    btn.textContent = I18N.t('btn.clearConditions');
    btn.onclick = () => {
        clearAllFilters();
        if (usingKeyboard) ELS.list.children[selectedIdx]?.focus({ preventScroll: true });
    };
    ELS.list.firstElementChild.appendChild(btn);
}

/**
 * 一覧の枠の中だけを動かして、選択中の行を中央に出す（scrollIntoView だとスマホではページごと動く）
 */
function centerSelectedInList() {
    const li = ELS.list.children[selectedIdx];
    if (!li) return;
    const listRect = ELS.list.getBoundingClientRect();
    const liRect = li.getBoundingClientRect();
    ELS.list.scrollTop += (liRect.top - listRect.top) - (listRect.height - liRect.height) / 2;
}

/**
 * URLオブジェクトを人間が読める文字列に変換する
 * （日本語の%エンコードと、区切りの , と : を元の文字に戻す）
 */
function toDisplayUrl(url) {
    return decodeURI(url.toString()).replace(/%2C/gi, ',').replace(/%3A/gi, ':');
}

/**
 * 今の URL を書き換える（履歴は増やさない）。
 * Safari は短時間に書き換えすぎると例外を出すため、変わらない時は呼ばず、失敗しても表示は続ける
 */
function replaceUrl(url) {
    const next = toDisplayUrl(url);
    if (next === toDisplayUrl(new URL(window.location))) return;
    try { window.history.replaceState({}, '', next); }
    catch (e) { console.warn('replaceState failed:', e); }
}

/**
 * フィルタ・検索条件をURLパラメータへ反映する（replaceState なので履歴は汚さない）
 * 生成されたURLをそのまま共有すると、同じ絞り込み結果を再現できる
 */
function syncUrlWithFilters() {
    const url = new URL(window.location);
    // 検索語・グループ・名前・効果は言語ごとの表記なので、開いた人の言語が違うと0件になる。言語も URL に入れる
    const localeDependent = ELS.filter.value.trim() || selectedGroups.size || selectedNames.size || selectedEffects.size;
    if (!url.searchParams.has('lang') && (I18N.locale !== I18N.DEFAULT_LOCALE || localeDependent)) {
        url.search = new URLSearchParams([['lang', I18N.locale], ...url.searchParams]).toString();
    }
    const sp = url.searchParams;
    const setOrDel = (key, val) => { if (val) sp.set(key, val); else sp.delete(key); };

    setOrDel('q', ELS.filter.value.trim());
    setOrDel('attr', [...selectedAttrs].join(','));
    setOrDel('role', [...selectedRoles].join(','));
    setOrDel('gacha', [...selectedGachas].join(','));
    setOrDel('rarity', [...selectedRarities].join(','));
    setOrDel('group', [...selectedGroups].join(','));
    setOrDel('name', [...selectedNames].join(','));
    setOrDel('effect', [...selectedEffects].join(','));
    setOrDel('em', effectMode === 'or' ? 'or' : '');
    setOrDel('et', isTargetOnly() ? effectTarget : '');
    setOrDel('fav', showFavoritesOnly ? '1' : '');
    setOrDel('sort', positionSorted ? 'pos' : '');

    replaceUrl(url);
}

/**
 * 選択中のリストアイテムをCSSクラスで強調
 */
function highlightSelected() {
    const items = ELS.list.children;
    for (let i = 0; i < items.length; i++) {
        const isSel = i === selectedIdx;
        items[i].classList.toggle('selected', isSel);
        // Tab で止まるのは選択中の1行とその★だけにする（roving tabindex）
        if (!items[i].dataset.pos) continue;
        items[i].tabIndex = isSel ? 0 : -1;
        const star = items[i].querySelector('.fav-star');
        if (star) star.tabIndex = isSel ? 0 : -1;
        items[i].querySelectorAll('.hit-tag').forEach(tag => { tag.tabIndex = isSel ? 0 : -1; });
    }
}


/* =========================================
   6. 詳細表示ロジック (HTML構築)
   ========================================= */

/**
 * コンボ情報のHTMLブロック生成
 */
function comboBlock(combo) {
    let res = "";
    if (Array.isArray(combo)) {
        res = combo
            .map(row => (typeof row === 'object') ? (row.effect ?? '') : row)
            .filter(text => text && text !== "-")
            .map(text => `<div class="combo-row"><div class="combo-effect">${escapeHtml(text)}</div></div>`)
            .join('<hr class="skill-sep">');
    }
    else if (typeof combo === 'object' && combo !== null) {
        const effect = combo.effect ?? '';
        if (effect && effect !== "-") res = `<div class="combo-row"><div class="combo-effect">${escapeHtml(effect)}</div></div>`;
    }
    else {
        const text = combo || '';
        if (text && text !== "-") res = `<div class="combo-row"><div class="combo-effect">${escapeHtml(text)}</div></div>`;
    }
    return replaceDynamicValues(res, 'affinity');
}

/**
 * 覚醒で変わった所の印付け
 * 文を数値・カタカナ・漢字などのまとまりに分けて前後を比べ（最長共通部分列）、
 * 覚醒後にだけある部分を、数値の変化と文言の追加に分けて私用領域の文字で囲む。
 * 囲みは escapeHtml と replaceDynamicValues を通した後に renderDiffMarks で <span> にする
 */
const DIFF_TOKEN = /\{[^}]*\}|[\d.,]+|[ァ-ヶー]+|[一-龠々]+|[A-Za-z']+|\s+|[ぁ-ん]+|./gsu;

function markAwakenedDiff(before, after) {
    if (!before || !after || before === after) return after;
    const a = before.match(DIFF_TOKEN), b = after.match(DIFF_TOKEN);
    const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) {
        for (let j = b.length - 1; j >= 0; j--) {
            lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
        }
    }
    const runs = [];
    for (let i = 0, j = 0; j < b.length;) {
        if (i < a.length && a[i] === b[j]) { runs.push([false, b[j++]]); i++; }
        else if (i < a.length && lcs[i + 1][j] >= lcs[i][j + 1]) i++;
        else if (runs.length && runs[runs.length - 1][0]) runs[runs.length - 1][1] += b[j++];
        else runs.push([true, b[j++]]);
    }
    return runs.map(([changed, text]) => {
        if (!changed || !text.trim()) return text;
        const isNumber = /^(\{[^}]*\}|[\d.,]+)$/.test(text);
        return `${isNumber ? '\uE000' : '\uE001'}${text}\uE002`;
    }).join('');
}

function renderDiffMarks(html) {
    return html.replace(/\uE000/g, '<span class="diff-num">')
        .replace(/\uE001/g, '<span class="diff-add">')
        .replace(/\uE002/g, '</span>');
}

/**
 * スキル情報のHTMLブロック生成（覚醒前・後を併記）
 */
function skillBlockBothInline(arr, isMagic=false) {
    if (!arr) return "";
    if (!Array.isArray(arr)) arr = [arr];
    const type = isMagic ? 'magic' : 'affinity';
    
    return arr.map(skill => {
        if (typeof skill === "object") {
            const skillName = escapeHtml(skill.title || skill.name || "");
            if (isMagic) {
                const text = replaceDynamicValues(escapeHtml(skill.effect || skill.normal || skill.description || ""), type);
                return `<div>${skillName ? `<b>${skillName}</b><br>` : ""}${text}</div>`;
            }
            const normal = replaceDynamicValues(escapeHtml(skill.normal || ""), type);
            const awakened = renderDiffMarks(replaceDynamicValues(escapeHtml(markAwakenedDiff(skill.normal, skill.awakened || "")), type));
            
            if (awakened) {
                return `<div>${skillName ? `<b>${skillName}</b><br>` : ""}
                  <div class="effect-row"><span class="effect-label normal-label">${I18N.t('label.normal')}</span><div class="effect-text">${normal}</div></div>
                  <div class="effect-divider"></div>
                  <div class="effect-row"><span class="effect-label awakened-label">${I18N.t('label.awakened')}</span><div class="effect-text">${awakened}</div></div>
                </div>`;
            } else {
                return `<div>${skillName ? `<b>${skillName}</b><br>` : ""}${normal}</div>`;
            }
        }
        const text = replaceDynamicValues(escapeHtml(skill), type);
        return (text === "-") ? "" : `<div>${text}</div>`;
    }).filter(html => html !== "").join('<hr class="skill-sep">');
}

/**
 * スキル情報のHTMLブロック生成（比較タブ用）
 */
function skillBlockCompare(arr, tabType=0, isMagic=false) {
    if (!arr) return "";
    if (!Array.isArray(arr)) arr = [arr];
    const calcType = isMagic ? 'magic' : 'affinity';
    
    return arr.map(skill => {
        let rawText = "";
        if (isMagic) {
            if (typeof skill === "string") rawText = escapeHtml(skill);
            else if (typeof skill === "object") rawText = skill.title ? `<b>${escapeHtml(skill.title)}</b><br>${escapeHtml(skill.effect||skill.normal||"")}` : escapeHtml(skill.effect||skill.normal||"");
        } else {
            if (typeof skill === "string") rawText = escapeHtml(skill);
            else if ("title" in skill) rawText = `<b>${escapeHtml(skill.title)}</b><br>${escapeHtml(tabType===1 ? skill.normal : skill.awakened)}`;
            else rawText = escapeHtml(tabType===1 ? (skill.normal || "") : (skill.awakened || ""));
        }
        if (rawText === "-") return "";
        return replaceDynamicValues(rawText, calcType);
    }).filter(s => s !== "").join('<hr class="skill-sep">'); 
}

/**
 * キャラクター1体分の詳細HTML（.char-detail-wrap）を生成する
 * showDetail の単体表示と2体比較表示の両方から利用する
 * @param {Object} char - 対象キャラクターオブジェクト
 * @returns {string} 詳細HTML文字列
 */
function buildCharDetailHtml(char) {
    const attrColor = CONFIG.attributes[char.attribute] || "#E0E0E0";

    // --- 画像表示セクション (動き停止 & サイズ最適化) ---
    // Ex画像は has_ex が true のキャラだけ出力して 404 を防ぐ
    let imageHtml = "";
    if (showImages) {
        const imgBase = charImageBase(char);
        const imgData = [{ file: `${imgBase}.webp`, suffix: "" }];
        if (char.has_ex) {
            imgData.push({ file: `${imgBase}_Ex.webp`, suffix: " Ex" });
        }

        imageHtml = `
        <div class="char-image-container">
            ${imgData.map(img => `
                <img
                    src="image/detail/${escapeHtml(img.file)}"
                    data-full="image/characters/${escapeHtml(img.file)}"
                    alt="${escapeHtml(char.name)}${img.suffix}"
                    class="char-image"
                    crossorigin="anonymous"
                    loading="lazy"
                    decoding="async"
                >`).join("")}
        </div>`;
    }

    const attributeClass = (attr) => ({"赤": "attr-red", "緑": "attr-green", "黄": "attr-yellow", "青": "attr-blue"}[attr] || "");

    // --- 基本情報（タイトル、属性、ロールなど） ---
    // 上下の隙間(padding/margin)を調整してコンパクトに表示
    let mainContent = `
    <div class="char-detail-wrap" style="--attr-color:${attrColor};">
        <div class="char-hero${imageHtml ? ' has-image' : ''}">
            ${imageHtml}
            <div class="char-title" role="heading" aria-level="2">${escapeHtml(char.name)}</div>
        </div>

        <div class="char-info-grid">
            <div class="char-info-row-top">
                <div class="char-info-item">
                    <span class="char-label">${I18N.t('label.attribute')}</span>
                    <span class="char-value ${attributeClass(char.attribute)}">${escapeHtml(tData('attribute', char.attribute))}</span>
                </div>
                <div class="char-info-item">
                    <span class="char-label">${I18N.t('label.role')}</span>
                    <span class="char-value">${escapeHtml(tData('role', char.role))}</span>
                </div>
                <div class="char-info-item">
                    <span class="char-label">${I18N.t('label.position')}</span>
                    <span class="char-value char-value-sub">${escapeHtml(char.position)}</span>
                </div>
                <div class="char-info-item">
                    <span class="char-label">${I18N.t('label.rarity')}</span>
                    <span class="char-value char-value-rarity">${escapeHtml(tData('rarity', char.rarity))}</span>
                </div>
                <div class="char-info-item">
                    <span class="char-label">${I18N.t('label.gacha')}</span>
                    <span class="char-value">${escapeHtml(tData('gacha', char.gacha))}</span>
                </div>
            </div>
            <div class="char-info-row-bottom">
                <div class="char-info-item char-info-wide">
                    <span class="char-label">${I18N.t('label.group')}</span>
                    <span class="info-chips">${(char.group || []).map(g => `<span class="info-chip">${escapeHtml(g)}</span>`).join('')}</span>
                </div>
                <div class="char-info-item char-info-wide">
                    <span class="char-label">${I18N.t('label.arousal')}</span>
                    <ol class="info-chips">${tArousal(char.arousal).split('→').filter(Boolean).map((step, i, steps) =>
                        `<li class="arousal-step"><span class="info-chip">${escapeHtml(step)}</span>${i < steps.length - 1 ? '→' : ''}</li>`).join('')}</ol>
                </div>
            </div>
        </div>`;

    // --- スキルセクション構築ヘルパー（data-field は一覧のヒット箇所タグから飛ぶ先の目印） ---
    const sect = (field, titleKey, isMag = false) => {
        const data = char[field];
        if (!data || (Array.isArray(data) && data.length === 0)) return "";
        let content;
        if (tabMode === 0) content = skillBlockBothInline(data, isMag);
        else if (tabMode === 1) content = skillBlockCompare(data, 1, isMag);
        else content = skillBlockCompare(data, 2, isMag);

        if (!content) return "";
        return `
        <div class="char-section" data-field="${field}">
            <div class="char-section-title" role="heading" aria-level="3">${I18N.t(titleKey)}</div>
            <div class="char-section-content">${content}</div>
        </div>`;
    };

    // --- 各スキルの結合 ---
    const comboContent = comboBlock(char.combo);
    const comboSection = comboContent ? `
        <div class="char-section" data-field="combo">
            <div class="char-section-title" role="heading" aria-level="3">${I18N.t('section.combo')}</div>
            <div class="char-section-content">${comboContent}</div>
        </div>` : "";

    mainContent += `
        ${sect('ex_ultimate', 'section.exUltimate')}
        ${sect('ultimate', 'section.ultimate')}
        ${sect('skill1', 'section.skill1')}
        ${sect('skill2', 'section.skill2')}
        ${sect('traits', 'section.traits')}
        ${comboSection}
        ${sect('normal_attack', 'section.normalAttack')}
        ${sect('magic_item1', 'section.magicItem1', true)}
        ${sect('magic_item2', 'section.magicItem2', true)}
        ${similarSection(char)}
    </div>`;

    return mainContent;
}

/**
 * 効果の重なりが大きいキャラを返す（珍しい効果ほど重く数える重み付き Jaccard）
 * @returns {{char: Object, shared: string[]}[]} shared は共通の効果名（珍しい順に最大3つ）
 */
function findSimilarCharacters(char) {
    const weight = f => simWeights.get(f) || 0;
    let own = 0;
    char._simFeatures.forEach(f => { own += weight(f); });

    return characters
        .filter(c => c.position !== char.position)
        .map(c => {
            let both = 0, other = 0;
            const shared = [];
            c._simFeatures.forEach(f => {
                other += weight(f);
                if (char._simFeatures.has(f)) { both += weight(f); shared.push(f); }
            });
            const union = own + other - both;
            return { char: c, score: union ? both / union : 0, shared };
        })
        .filter(r => r.score >= SIMILAR_MIN_SCORE)
        .sort((a, b) => b.score - a.score)
        .slice(0, SIMILAR_LIMIT)
        .map(r => ({
            char: r.char,
            shared: [...new Set(r.shared.sort((a, b) => weight(b) - weight(a)).map(effectTagName))].slice(0, 3)
        }));
}

/**
 * 詳細の最後に出す「似た性能のキャラ」。押したときの処理は setupSimilarCharacters
 */
function similarSection(char) {
    const similar = findSimilarCharacters(char);
    if (!similar.length) return "";
    const items = similar.map(({ char: c, shared }) => `
            <button type="button" class="similar-item" data-pos="${escapeHtml(String(c.position))}">
                ${createAttrDot(c.attribute).outerHTML}
                <span class="similar-name">${escapeHtml(c.name)}</span>
                <span class="similar-shared">${shared.map(escapeHtml).join(' / ')}</span>
            </button>`).join('');
    return `
        <div class="char-section similar-section">
            <div class="char-section-title" role="heading" aria-level="3">${I18N.t('section.similar')}</div>
            <div class="char-section-content similar-list">${items}</div>
        </div>`;
}

/**
 * 「似た性能のキャラ」を押したらそのキャラを開く。詳細は描画のたびに作り直すので委譲で受ける
 */
function setupSimilarCharacters() {
    ELS.detail.addEventListener('click', (e) => {
        const item = e.target.closest('.similar-item');
        if (item) openCharacterByPosition(item.dataset.pos);
    });
}

/**
 * 別のキャラを開く直前に、今の URL を履歴に1つ積む（ブラウザの「戻る」で今のキャラに戻れる）。
 * 積んだ方の URL は、この後の showDetail・絞り込みの replaceState で開いたキャラ用に書き換わる
 */
function pushHistoryForCharacter(pos) {
    const current = new URLSearchParams(window.location.search).get('pos');
    if (current && current !== String(pos)) window.history.pushState({}, '', window.location.href);
}

/**
 * ブラウザの「戻る」「進む」で、その履歴のキャラを開き直す。
 * 絞り込み条件は履歴に残していない（replaceState）ので今の条件のままにし、URL もそれに合わせ直す
 */
function setupHistoryNavigation() {
    window.addEventListener('popstate', () => {
        const pos = new URLSearchParams(window.location.search).get('pos');
        if (pos && characters.length && String(lastFiltered[selectedIdx]?.position) !== pos) {
            openCharacterByPosition(pos, false);
        }
        syncUrlWithFilters();
    });
}

/**
 * position のキャラを一覧で選んで詳細を開く。今の絞り込みで一覧に無ければ絞り込みを解除してから開く
 */
function openCharacterByPosition(pos, push = true) {
    if (push) pushHistoryForCharacter(pos);
    const indexOf = () => lastFiltered.findIndex(c => String(c.position) === String(pos));
    let idx = indexOf();
    if (idx === -1) {
        clearAllFilters();
        idx = indexOf();
    }
    if (idx === -1 && sharedFavorites) {
        dismissSharedFavorites();
        idx = indexOf();
    }
    if (idx === -1) return;

    selectedIdx = idx;
    userPicked = true;
    tabMode = 0;
    showDetail(lastFiltered[idx], getCurrentHighlightKeywords());
    highlightSelected();
    centerSelectedInList();
    const detailTop = ELS.detail.getBoundingClientRect().top;
    if (detailTop < 0) window.scrollBy({ top: detailTop - 12, behavior: scrollMotion() });
}

/**
 * キャラクターの詳細を表示するメイン関数
 * @param {Object} char - 表示するキャラクターオブジェクト
 * @param {Array} filter - ハイライト用キーワード配列
 */
function showDetail(char, filter = []) {
    if (!char) {
        ELS.detail.innerHTML = `<div class="empty-state"><div class="empty-state-icon">&#128270;</div>${I18N.t('msg.selectChar')}</div>`;
        if (ELS.captureBtn) ELS.captureBtn.classList.add('is-hidden');
        if (ELS.compareBtn) ELS.compareBtn.classList.add('is-hidden');
        return;
    }

    // URLパラメータ更新（共有用）。比較ピン中は ?cmp= も反映する
    if (char.position) {
        const url = new URL(window.location);
        url.searchParams.set('pos', char.position);
        if (compareChar && compareChar !== char && compareChar.position) {
            url.searchParams.set('cmp', compareChar.position);
        } else {
            url.searchParams.delete('cmp');
        }
        replaceUrl(url);
    }

    // 2体比較: ピン留めキャラがあれば 左=ピン留め / 右=現在選択 の並列表示
    if (compareChar && compareChar !== char) {
        ELS.detail.innerHTML = `<div class="compare-wrap">${buildCharDetailHtml(compareChar)}${buildCharDetailHtml(char)}</div>`;
    } else {
        const hint = compareChar
            ? `<p class="compare-hint">${escapeHtml(I18N.t('msg.compareWaiting', { name: compareChar.name }))}</p>` : '';
        ELS.detail.innerHTML = hint + buildCharDetailHtml(char);
    }

    // --- タブ生成 ---
    const tabRange = document.createRange().createContextualFragment(`
    <div class="tabs-wrap" id="detail-tabs">
      <div class="tabs-buttons" role="tablist">
        <button class="tabs-btn${tabMode===0?' active':''}" id="tab-both" role="tab" aria-selected="${tabMode===0}">${I18N.t('tab.compare')}</button>
        <button class="tabs-btn${tabMode===1?' active':''}" id="tab-normal" role="tab" aria-selected="${tabMode===1}">${I18N.t('tab.normal')}</button>
        <button class="tabs-btn${tabMode===2?' active':''}" id="tab-awakened" role="tab" aria-selected="${tabMode===2}">${I18N.t('tab.awakened')}</button>
      </div>
    </div>`);
    ELS.detail.prepend(tabRange);
    
    ['tab-both', 'tab-normal', 'tab-awakened'].forEach((id, mode) => {
        document.getElementById(id).onclick = () => {
            tabMode = mode;
            showDetail(char, filter);
            if (usingKeyboard) document.getElementById(id).focus({ preventScroll: true });
        };
    });

    // 生成後のDOMに対してハイライト適用
    applyHighlightDOM(ELS.detail, filter);
    hideTermTip();
    const shown = compareChar && compareChar !== char ? [compareChar, char] : [char];
    ELS.detail.querySelectorAll('.char-detail-wrap').forEach((wrap, i) => annotateTerms(wrap, shown[i]));

    if (ELS.captureBtn) ELS.captureBtn.classList.remove('is-hidden');
    updateCompareBtn();
}

/**
 * 効果名から、説明の辞書（i18n の terms）の見出しを返す。無ければ null
 * 『闘気(ダメージ)』のような ( ) 付きは、そのままで無ければ ( ) を除いて引く
 */
function termKeyOf(name) {
    const terms = I18N.t('terms');
    if (typeof terms !== 'object') return null;
    return [name, name.replace(/\s*\([^()]*\)$/, '')].find(k => Object.hasOwn(terms, k)) || null;
}

/**
 * 本文の『効果名』のうち説明があるものを、説明を出せる .term にする。
 * 効果名は数値や覚醒の下線などの <span> をまたぐことがあるため、テキストノードをつないで照合する
 */
function annotateTerms(root, char) {
    // 英語の本文には『』が無いので、そのキャラの効果名（effects）を直接探す
    let pattern = /[『「]([^『』「」]+)[』」]/g;
    if (I18N.locale === 'en') {
        const names = (char.effects || []).filter(termKeyOf).sort((a, b) => b.length - a.length)
            .map(n => n.replace(CONFIG.REGEX.unsafeChars, '\\$&'));
        if (!names.length) return;
        pattern = new RegExp(`\\b(${names.join('|')})(?![A-Za-z]| RES)`, 'g');
    }

    root.querySelectorAll('.char-section-content').forEach(content => {
        const nodes = [];
        const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT, {
            acceptNode: node => node.parentElement.closest('b, .effect-label') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
        });
        while (walker.nextNode()) nodes.push(walker.currentNode);

        let text = '';
        const starts = nodes.map(n => { const start = text.length; text += n.nodeValue; return start; });
        const matches = [...text.matchAll(pattern)]
            .map(m => ({ from: m.index, to: m.index + m[0].length, name: m[1], key: termKeyOf(m[1]) }))
            .filter(m => m.key);

        // 後ろから包む。splitText で前側のノードはそのまま残るので、starts がずれない
        matches.reverse().forEach(m => {
            for (let i = nodes.length - 1; i >= 0; i--) {
                const a = Math.max(m.from, starts[i]) - starts[i];
                const b = Math.min(m.to, starts[i] + nodes[i].nodeValue.length) - starts[i];
                if (a >= b) continue;
                const part = nodes[i].splitText(a);
                part.splitText(b - a);
                const span = document.createElement('span');
                span.className = 'term';
                span.dataset.term = m.key;
                span.dataset.name = m.name;
                part.replaceWith(span);
                span.appendChild(part);
                // Tab で止まるのは1つの効果名につき1か所にする
                if (starts[i] + a === m.from) makeKeyboardButton(span);
            }
        });
    });
}

/**
 * 効果の説明の吹き出し。マウスは重ねると出て、クリックかタップで出したままにする
 */
let termTipAnchor = null;
let termTipPinned = false;

function hideTermTip() {
    document.getElementById('term-tip')?.remove();
    termTipAnchor?.removeAttribute('aria-describedby');
    termTipAnchor = null;
    termTipPinned = false;
}

function showTermTip(anchor) {
    hideTermTip();
    const tip = document.createElement('div');
    tip.id = 'term-tip';
    tip.setAttribute('role', 'tooltip');
    const name = document.createElement('b');
    name.textContent = anchor.dataset.name;
    const desc = document.createElement('p');
    desc.textContent = I18N.t('terms')[anchor.dataset.term];
    tip.append(name, desc);
    document.body.appendChild(tip);

    // 効果名の下に出し、入らなければ上に出す。左右は画面内に収める
    const EDGE = 8;
    const box = anchor.getClientRects()[0];
    const left = Math.min(box.left, document.documentElement.clientWidth - tip.offsetWidth - EDGE);
    const below = box.bottom + EDGE;
    const fitsBelow = below + tip.offsetHeight <= window.innerHeight - EDGE;
    tip.style.left = `${Math.max(EDGE, left)}px`;
    tip.style.top = `${fitsBelow ? below : Math.max(EDGE, box.top - tip.offsetHeight - EDGE)}px`;

    termTipAnchor = anchor;
    anchor.setAttribute('aria-describedby', 'term-tip');
}

function setupTermTips() {
    ELS.detail.addEventListener('pointerover', (e) => {
        const term = e.target.closest('.term');
        if (e.pointerType === 'mouse' && term && !termTipPinned) showTermTip(term);
    });
    ELS.detail.addEventListener('pointerout', (e) => {
        if (e.pointerType === 'mouse' && e.target.closest('.term') && !termTipPinned) hideTermTip();
    });
    document.addEventListener('click', (e) => {
        const term = e.target.closest('.term');
        if (!term) {
            if (!e.target.closest('#term-tip')) hideTermTip();
            return;
        }
        const wasPinned = termTipPinned && termTipAnchor === term;
        hideTermTip();
        if (!wasPinned) {
            showTermTip(term);
            termTipPinned = true;
        }
    });
    window.addEventListener('scroll', hideTermTip, { passive: true, capture: true });
    window.addEventListener('resize', hideTermTip);
}

/**
 * 2体比較ボタンの表示状態（表示/ラベル/active）を現在のピン留め状態に同期する
 */
function updateCompareBtn() {
    if (!ELS.compareBtn) return;
    ELS.compareBtn.classList.remove('is-hidden');
    const pinned = !!compareChar;
    ELS.compareBtn.classList.toggle('active', pinned);
    ELS.compareBtn.textContent = pinned ? I18N.t('btn.compareStop') : I18N.t('btn.compare');
    ELS.compareBtn.title = pinned ? compareChar.name : I18N.t('btn.compareHint');
}

/**
 * 2体比較ボタンのセットアップ
 * 押すと現在表示中のキャラをピン留めし、以降に選択したキャラと並べて表示する。
 * もう一度押すとピン留めを解除して単体表示に戻る。
 */
function setupCompareButton() {
    if (!ELS.compareBtn) return;
    ELS.compareBtn.onclick = () => {
        const current = lastFiltered[selectedIdx];
        compareChar = compareChar ? null : (current || null);
        if (current) showDetail(current, getCurrentHighlightKeywords());
    };
}


/* =========================================
   7. データ読み込み・動的ボタン生成
   ========================================= */

/**
 * ロケール別データファイルのパスを返す
 * 例: localeDataUrl('all_characters', undefined, 'bin') -> 'characters/all_characters_ja.bin'
 */
function localeDataUrl(base, loc, ext = 'json') {
    return `characters/${base}_${loc || I18N.dataLocale}.${ext}`;
}

/**
 * index.html の先頭で開始済みの取得があれば受け取る（1回限り。無ければ undefined）
 */
function takePrefetched(url) {
    return window.kagePrefetched ? window.kagePrefetched(url) : undefined;
}

/**
 * キャラデータをネットワークから取得し、localStorage に保存して返す
 * knownLastModified を渡すと HEAD で版を確認し、同じ版なら本体を取らずに null を返す
 */
async function fetchCharacterData(knownLastModified) {
    // ロケール別データを優先。キャッシュキーもロケール別に分ける
    const localeUrl = localeDataUrl('all_characters', undefined, 'bin');
    let dataUrl = localeUrl;
    const cacheKeyData = `kage_char_data_v3_${I18N.dataLocale}`;
    const cacheKeyTime = `kage_char_time_v3_${I18N.dataLocale}`;
    // ロケール別ファイルが無ければ ja データにフォールバック。
    // GitHub Pages は max-age=600 を返すため、no-cache でないと更新直後の版を見逃す
    const fetchWithFallback = async (method) => {
        const init = { method, cache: 'no-cache' };
        let resp = await ((method === 'GET' && takePrefetched(dataUrl)) || fetch(dataUrl, init));
        if (!resp.ok && I18N.dataLocale !== I18N.DEFAULT_LOCALE) {
            dataUrl = localeDataUrl('all_characters', I18N.DEFAULT_LOCALE, 'bin');
            resp = await fetch(dataUrl, init);
        }
        if (!resp.ok) throw new Error("Network response was not ok");
        return resp;
    };

    if (knownLastModified) {
        const headResp = await fetchWithFallback('HEAD');
        if (headResp.headers.get('Last-Modified') === knownLastModified) return null;
    }

    console.log("Downloading new data...");
    const resp = await fetchWithFallback('GET');
    const data = await KageData.decode(await resp.arrayBuffer());
    if (!Array.isArray(data) || !data.length) throw new Error("Invalid character data");
    // ja で代用した時は保存しない（保存すると、次からも表示中の言語のデータとして使われてしまう）
    if (dataUrl === localeUrl) saveCharacterCache(cacheKeyData, cacheKeyTime, data, resp.headers.get('Last-Modified'));
    return data;
}

/**
 * キャラデータを localStorage に保存する。容量を空けるため他ロケール・旧版のキャッシュは先に消す。
 * 保存に失敗したら古い data/time を残さない（残すと毎回「更新あり」と判定され全量を取り直す）
 */
function saveCharacterCache(dataKey, timeKey, data, lastModified) {
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (/^kage_char_(data|time)_/.test(k) && k !== dataKey && k !== timeKey) localStorage.removeItem(k);
        }
        localStorage.setItem(dataKey, JSON.stringify(data));
        localStorage.setItem(timeKey, lastModified);
    } catch (e) {
        console.warn("Cache quota exceeded", e);
        try {
            localStorage.removeItem(dataKey);
            localStorage.removeItem(timeKey);
        } catch (_) { /* localStorage 不可環境 */ }
    }
}

/**
 * JSONデータの取得とキャッシュ管理
 * 保存済みデータがあれば通信を待たずに表示し、更新の有無は裏で確認する
 */
async function loadCharacters() {
    if (isLoadingCharacters) return;
    isLoadingCharacters = true;

    try {
        const cachedData = safeGetItem(`kage_char_data_v3_${I18N.dataLocale}`);
        let cached = null;
        if (cachedData) {
            try { cached = JSON.parse(cachedData); }
            catch (parseErr) { console.error("Cache parse failed:", parseErr); }
            if (!Array.isArray(cached) || !cached.length) cached = null;
        }

        if (cached) {
            try {
                characters = cached;
                prepareSearchData();
                initButtons();
                handleUrlParameter();
                revalidateCharacters(safeGetItem(`kage_char_time_v3_${I18N.dataLocale}`));
                return;
            } catch (cacheErr) {
                // 保存済みデータが壊れていて表示できない場合は、下でサーバーから取り直す
                console.error("Cached character data is broken:", cacheErr);
            }
        }

        characters = await fetchCharacterData();
        prepareSearchData();
        initButtons();
        handleUrlParameter();
    } catch (err) {
        console.error("Failed to load characters:", err);

        if (ELS.list) {
            ELS.list.innerHTML = `<li class="loading-state is-column is-error">
                <div>${I18N.t('msg.loadFail')}</div>
                <button id="retry-load-btn" class="retry-btn" type="button">${I18N.t('msg.retry')}</button>
            </li>`;
            const retryBtn = document.getElementById('retry-load-btn');
            if (retryBtn) retryBtn.onclick = () => {
                ELS.list.innerHTML = `<li class="loading-state"><div class="loading-spinner"></div>${I18N.t('msg.loading')}</li>`;
                loadCharacters();
            };
        }
    } finally {
        isLoadingCharacters = false;
    }
}

/**
 * 保存済みデータで表示した後に、サーバー側の更新を確認して反映する
 * （失敗しても表示中のデータで動作を続ける）
 */
async function revalidateCharacters(lastModified) {
    try {
        const data = await fetchCharacterData(lastModified);
        if (data) applyUpdatedCharacters(data);
    } catch (err) {
        console.warn("Character data revalidation failed:", err);
    }
}

/**
 * 新しいデータへ差し替えて再描画する。フィルタ・選択中キャラ・比較ピンは position で引き継ぐ
 */
function applyUpdatedCharacters(data) {
    const selectedPos = lastFiltered[selectedIdx]?.position;
    const comparePos = compareChar?.position;

    const show = (list) => {
        characters = list;
        prepareSearchData();
        initButtons();
        applyFilterStateToButtons();
        compareChar = comparePos == null ? null : (characters.find(c => c.position === comparePos) || null);
        updateList(false);
    };
    const previous = characters;
    try {
        show(data);
    } catch (err) {
        // 新しいデータが壊れていて表示できない場合は、表示中だったデータに戻す
        show(previous);
        throw err;
    }

    const idx = lastFiltered.findIndex(c => c.position === selectedPos);
    if (idx !== -1 && idx !== selectedIdx) {
        selectedIdx = idx;
        showDetail(lastFiltered[idx], getCurrentHighlightKeywords());
        highlightSelected();
    }
}

/**
 * データ更新日を取得してヘッダーに表示する（取得失敗時は何もしない付加情報）
 */
async function loadUpdateDate() {
    try {
        let r = await fetch(localeDataUrl('update_date'), { cache: 'no-cache' });
        // ロケール別ファイルが無ければ ja にフォールバック
        if (!r.ok && I18N.dataLocale !== I18N.DEFAULT_LOCALE) {
            r = await fetch(`characters/update_date_${I18N.DEFAULT_LOCALE}.json`, { cache: 'no-cache' });
        }
        if (!r.ok) return;
        const { updated } = await r.json();
        const el = document.getElementById('data-update');
        if (el && updated) el.textContent = I18N.t('msg.dataUpdate', { date: updated });
    } catch (_) { /* 表示は任意。失敗してもアプリ動作には影響しない */ }
}

/**
 * AI翻訳である旨の注意書きを表示する（ja はキャラデータが原本なので出さない）
 */
function showAiNotice() {
    const el = document.getElementById('ai-notice');
    if (el) el.hidden = I18N.dataLocale === I18N.DEFAULT_LOCALE;
}

/**
 * 検索やフィルタ高速化のために、各キャラに検索用文字列と効果リストを付与する
 */
function prepareSearchData() {
    const extractEffects = (text, targetSet) => {
        if (!text || typeof text !== 'string') return;
        const matches = text.matchAll(CONFIG.REGEX.effects);
        for (const m of matches) targetSet.add(m[1].trim());
    };
    
    const processSkillData = (data, targetSet) => {
        if (!data) return;
        if (Array.isArray(data)) {
            data.forEach(item => processSkillData(item, targetSet));
        } else if (typeof data === 'object') {
            extractEffects(data.normal, targetSet);
            extractEffects(data.awakened, targetSet);
            extractEffects(data.effect, targetSet);
            extractEffects(data.description, targetSet);
        } else if (typeof data === 'string') {
            extractEffects(data, targetSet);
        }
    };

    // オブジェクト/配列から文字列値のみを再帰的に抽出（JSONキー名を除外）
    const extractText = (val) => {
        if (!val) return '';
        if (typeof val === 'string') return val;
        if (Array.isArray(val)) return val.map(extractText).join(' ');
        if (typeof val === 'object') return Object.values(val).map(extractText).join(' ');
        return '';
    };

    // 項目指定検索 (特技: 等) の対象フィールド
    const FIELD_KEYS = ['traits', 'skill1', 'skill2', 'ultimate', 'ex_ultimate', 'magic_item1', 'magic_item2', 'combo', 'normal_attack'];

    characters.forEach(c => {
        // 項目指定検索用：フィールド別の正規化済みテキスト（JSONキー名を含まない）
        c._fieldSearch = {};
        c._fieldPlain = {};
        FIELD_KEYS.forEach(f => {
            c._fieldSearch[f] = normalizeSearchText(extractText(c[f]));
            // 変動値 {最小, 最大} の「,」で効果名の照合が切れないよう、数値1つにしたもの
            c._fieldPlain[f] = c._fieldSearch[f].replace(CONFIG.REGEX.dynamicVal, '$2');
        });

        // 名前検索用。image は en/tw のデータだけが持つ日本語名
        const aliasText = Array.isArray(c.aliases) ? c.aliases.join(' ') : (c.aliases || '');
        c._nameSearch = normalizeSearchText([c.name, c.image].filter(Boolean).join('|'));
        c._aliasSearch = normalizeSearchText(aliasText);
        c._nameLoose = looseName(`${c._nameSearch}|${c._aliasSearch}`);

        // 全文検索用文字列の生成（必要なフィールドのみ結合し、誤検索・肥大化を防ぐ）
        c._search = normalizeSearchText([
            c.name,
            c.image,
            c.attribute,
            c.role,
            c.gacha,
            c.rarity,
            // 画面に出ている言葉（en/tw の表示名）でも当たるようにする
            tData('attribute', c.attribute),
            tData('role', c.role),
            tData('gacha', c.gacha),
            String(c.position || ''),
            c.arousal || '',
            tArousal(c.arousal),
            (c.group || []).join(' '),
            aliasText,
            FIELD_KEYS.map(f => c._fieldSearch[f]).join(' '),
            // 本文は「攻撃力を15秒間30%アップ」なので、「攻撃力アップ」でも当たるよう効果名を足す
            (c.effect_tags || []).map(effectTagName).join(' ')
        ].join(' '));

        // 効果: データの effects を使う。effects が無い旧データ（保存済みキャッシュ等）は『』から抽出する
        if (Array.isArray(c.effects)) {
            c._effects = c.effects;
        } else {
            const effectSet = new Set();
            [c.ultimate, c.ex_ultimate, c.skill1, c.skill2, c.traits, c.combo, c.magic_item1, c.magic_item2].forEach(t => processSkillData(t, effectSet));
            c._effects = Array.from(effectSet);
        }
        // 対象付きの効果 ("self|ally|enemy:効果名")。effect_tags が無い旧データでは空になる
        c._effectTags = new Set(c.effect_tags || []);
        c._effectAny = new Set(c._effects);
        c._effectTags.forEach(t => c._effectAny.add(effectTagName(t)));

        c._effectNames = new Set([...c._effectAny].map(normalizeSearchText));

        // 似た性能のキャラ用の特徴: 対象付きの効果。対象付きのタグが無い効果は "*:効果名" で足す
        const tagged = new Set([...c._effectTags].map(effectTagName));
        c._simFeatures = new Set(c._effectTags);
        c._effects.forEach(e => { if (!tagged.has(e)) c._simFeatures.add(`*:${e}`); });
    });

    spacedEffects = new Set(characters.flatMap(c => [...c._effectNames]).filter(e => e.includes(' ')));

    const featureCounts = new Map();
    characters.forEach(c => c._simFeatures.forEach(f => featureCounts.set(f, (featureCounts.get(f) || 0) + 1)));
    simWeights = new Map([...featureCounts].map(([f, n]) => [f, Math.log(characters.length / n)]));

    migrateFavoritesToPosition();
    trackNewCharacters();
}

/**
 * 前に見たことのないキャラを NEW として記録し、追加があればお知らせを出す。
 * 見たキャラの一覧は言語共通で、キャラデータの保存分（言語を切り替えると消える）とは別に持つ。
 * 一覧がまだ無い初回は記録するだけで、NEW もお知らせも出さない
 */
function trackNewCharacters() {
    newPositions = new Set();
    try {
        const seenRaw = localStorage.getItem('kage_seen_pos');
        const seen = new Set(seenRaw ? JSON.parse(seenRaw) : []);
        const added = seenRaw ? characters.filter(c => !seen.has(String(c.position))) : [];
        if (!seenRaw || added.length) {
            characters.forEach(c => seen.add(String(c.position)));
            safeSetItem('kage_seen_pos', JSON.stringify([...seen]));
        }

        const now = Date.now();
        const expire = now - NEW_BADGE_DAYS * 24 * 60 * 60 * 1000;
        const found = JSON.parse(localStorage.getItem('kage_new_pos') || '{}');
        added.forEach(c => { found[c.position] = now; });
        Object.keys(found).forEach(pos => { if (!(found[pos] > expire)) delete found[pos]; });
        safeSetItem('kage_new_pos', JSON.stringify(found));
        newPositions = new Set(Object.keys(found));

        if (added.length) showNewCharsToast(added);
    } catch (e) { /* localStorage が使えない環境では NEW を出さない */ }
}

/**
 * 新キャラ追加のお知らせを画面下に出す（8秒で消える。×でも閉じられる）
 */
function showNewCharsToast(added) {
    const MAX_NAMES = 3;
    let names = added.slice(0, MAX_NAMES).map(c => c.name).join(' / ');
    if (added.length > MAX_NAMES) names += ' ' + I18N.t('msg.newCharsMore', { count: added.length - MAX_NAMES });

    document.getElementById('new-chars-toast')?.remove();
    const toast = document.createElement('div');
    toast.id = 'new-chars-toast';
    toast.className = 'update-toast';
    toast.setAttribute('role', 'status');

    const text = document.createElement('span');
    text.textContent = I18N.t('msg.newChars', { names });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'update-toast-close';
    close.textContent = '×';
    close.setAttribute('aria-label', I18N.t('msg.close'));
    close.onclick = () => toast.remove();

    toast.append(text, close);
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 8000);
}

/**
 * お気に入りキーの移行: CharacterID(配列インデックス) → position(安定ID)
 * 旧実装は char.CharacterID（＝データ配列内の並び順そのもの）をキーにしていたため、
 * データの並び替えや途中挿入で値がずれ、別キャラのお気に入りとして誤認識される
 * 危険があった。一度だけ、現在のロード内容を使って「旧ID(=配列インデックス)」を
 * 「そのキャラの position」に変換し、以後は position をキーとして扱う。
 */
function migrateFavoritesToPosition() {
    if (safeGetItem('kage_fav_migrated_v2')) return;
    safeSetItem('kage_fav_migrated_v2', '1');
    if (!favorites.size) return;

    const migrated = new Set();
    favorites.forEach(idStr => {
        const idx = parseInt(idStr, 10);
        const char = characters[idx];
        // 移行時点ではまだ CharacterID===配列インデックスの旧仕様のはずなので、
        // 一致するキャラが見つかればその position へ変換する
        if (char && String(char.CharacterID) === idStr) {
            migrated.add(String(char.position));
        } else {
            // 一致しない場合は既に position 形式である可能性もあるためそのまま残す
            migrated.add(idStr);
        }
    });
    favorites = migrated;
    saveFavorites();
}

/**
 * URLパラメータを解析して初期表示を行う
 * ?pos=XXX でキャラ単体指定、?q= / ?attr= などでフィルタ状態を復元する
 */
function handleUrlParameter() {
    const params = new URLSearchParams(window.location.search);

    // --- フィルタ状態の復元 (syncUrlWithFilters と対) ---
    const readSet = (key, set) => {
        const v = params.get(key);
        if (v) v.split(',').filter(Boolean).forEach(x => set.add(x));
    };
    readSet('attr', selectedAttrs);
    readSet('role', selectedRoles);
    readSet('gacha', selectedGachas);
    readSet('rarity', selectedRarities);
    readSet('group', selectedGroups);
    readSet('name', selectedNames);
    readSet('effect', selectedEffects);
    if (params.get('em') === 'or') effectMode = 'or';
    if (EFFECT_TARGETS.includes(params.get('et'))) {
        effectTarget = params.get('et');
        // 以前の共有URLは、対象が全部の効果に共通だった（effect=防御力ダウン&et=enemy）
        selectedEffects = new Set([...selectedEffects].map(e => effectKeyTarget(e) ? e : effectKey(e)));
    }
    if (params.get('fav') === '1') showFavoritesOnly = true;
    if (params.get('sort') === 'pos') positionSorted = true;
    const q = params.get('q');
    if (q) {
        ELS.filter.value = q;
        updateSearchClearVisibility();
    }
    applyFilterStateToButtons();

    // --- 共有お気に入り (?favs=position,position,...) の復元 ---
    // 自分の favorites とは別枠で保持し、閲覧専用フィルタとして扱う（自動で自分の
    // お気に入りへ書き込まない。追加するかはユーザーがバナーのボタンで選ぶ）
    const favsParam = params.get('favs');
    if (favsParam) {
        sharedFavorites = new Set(favsParam.split(',').filter(Boolean));
    }
    updateSharedFavBanner();

    const targetPos = params.get('pos');

    if (targetPos) {
        const targetChar = characters.find(c => String(c.position) === targetPos);
        if (targetChar) {
            // ?cmp= があれば比較ピンも復元（左=ピン / 右=pos のキャラ）
            const cmpParam = params.get('cmp');
            if (cmpParam && cmpParam !== targetPos) {
                compareChar = characters.find(c => String(c.position) === cmpParam) || null;
            }

            updateList(true); // 一度全リスト生成

            // 生成リスト内での位置を特定
            const idx = lastFiltered.findIndex(c => String(c.position) === targetPos);
            if (idx !== -1) {
                selectedIdx = idx;
                userPicked = true;
                showDetail(targetChar, []);
                highlightSelected();
                
                // 該当要素までスクロール
                const targetLi = ELS.list.children[idx];
                if (targetLi) {
                    targetLi.scrollIntoView({ block: 'nearest' });
                }
                return;
            }
        }
    }
    // パラメータなし or 該当なしの場合は通常表示
    updateList(true);
}

/**
 * URLから復元したフィルタ状態を各ボタンの見た目（active / aria-pressed）へ反映する
 * initButtons でボタン生成が終わった後に呼ぶこと
 */
function applyFilterStateToButtons() {
    updateAttrBtnColors();
    updateRoleBtnColors();
    Object.entries(attrBtnMap).forEach(([k, btn]) => btn.setAttribute('aria-pressed', String(selectedAttrs.has(k))));
    Object.entries(roleBtnMap).forEach(([k, btn]) => btn.setAttribute('aria-pressed', String(selectedRoles.has(k))));

    const setActive = (container, set) => {
        if (!container) return;
        container.querySelectorAll('.group-btn').forEach(btn => {
            if (btn.id) return; // effect-mode-btn などの特殊ボタンを除外
            setPressed(btn, set.has(btn.dataset.value));
        });
    };
    setActive(ELS.gachaBtns, selectedGachas);
    setActive(ELS.rarityBtns, selectedRarities);
    setActive(ELS.groupBtns, selectedGroups);
    setActive(ELS.nameBtns, selectedNames);
    // 効果は対象によって並ぶボタンが変わるので作り直す（active / モード表示もここで反映される）
    setupEffectButtons();

    const favBtn = document.getElementById('fav-filter-btn');
    if (favBtn) {
        favBtn.classList.toggle('active', showFavoritesOnly);
        favBtn.setAttribute('aria-pressed', String(showFavoritesOnly));
    }

    if (ELS.sortBtn) ELS.sortBtn.setAttribute('aria-pressed', String(positionSorted));
}

function initButtons() {
    setupGroupButtons();
    setupNameButtons();
    setupEffectButtons();
    setupGachaButtons();
    setupRarityButtons();
}

/**
 * ソート優先度判定 (漢字 > カタカナ > ひらがな 等)
 */
function customSort(a, b, type) {
    const getSortPriority = (text, type) => {
        if (!text) return 99;
        const charCode = text.charCodeAt(0);
        const isKanji = (charCode >= 0x4e00 && charCode <= 0x9fff);
        const isKatakana = (charCode >= 0x30a0 && charCode <= 0x30ff);
        const isHiragana = (charCode >= 0x3040 && charCode <= 0x309f);

        if (type === 'group') {
            if (isKanji) return 1;
            if (isKatakana) return 2;
            if (isHiragana) return 3;
            return 4;
        } else if (type === 'name') {
            if (isKatakana) return 1;
            if (isKanji) return 2;
            return 3;
        }
        return 99;
    };
    const priorityA = getSortPriority(a, type);
    const priorityB = getSortPriority(b, type);
    if (priorityA !== priorityB) return priorityA - priorityB;
    return a.localeCompare(b, 'ja');
}

/**
 * 絞り込みボタン群を描画する。クリックで selectedSet をトグルして一覧を更新する
 * data-value に正規値を持たせ、表示（label）と切り離す。selectedSet に入れる値が正規値と違う時は keyOf で変える
 */
function renderFilterButtons(container, values, selectedSet, label = v => v, keyOf = v => v) {
    values.forEach(v => {
        const btn = document.createElement('button');
        btn.textContent = label(v);
        btn.className = "group-btn";
        btn.dataset.value = v;
        setPressed(btn, selectedSet.has(keyOf(v)));
        btn.onclick = () => {
            const key = keyOf(v);
            if (selectedSet.has(key)) selectedSet.delete(key); else selectedSet.add(key);
            setPressed(btn, selectedSet.has(key));
            updateList(true, true);
        };
        container.appendChild(btn);
    });
}

function setupGachaButtons() {
    ELS.gachaBtns.innerHTML = "";
    renderFilterButtons(ELS.gachaBtns, ["フェス","恒常","季節","コラボ"], selectedGachas, g => tData('gacha', g));
}

function setupRarityButtons() {
    ELS.rarityBtns.innerHTML = "";
    renderFilterButtons(ELS.rarityBtns, ["SS","S","A"], selectedRarities, r => tData('rarity', r));
}

function setupGroupButtons() {
    const allGroups = new Set();
    characters.forEach(char => char.group?.forEach(g => allGroups.add(g)));
    ELS.groupBtns.innerHTML = "";
    renderFilterButtons(ELS.groupBtns, Array.from(allGroups).sort((a, b) => customSort(a, b, 'group')), selectedGroups);
}

function setupNameButtons() {
    const allNames = new Set();
    characters.forEach(c => baseNamesOf(c.name).forEach(n => allNames.add(n)));
    ELS.nameBtns.innerHTML = "";
    renderFilterButtons(ELS.nameBtns, Array.from(allNames).sort((a, b) => customSort(a, b, 'name')), selectedNames);
}

function setupEffectButtons() {
    const container = ELS.effectBtns;
    container.innerHTML = "";
    
    // AND/OR 切り替えボタン
    const modeBtn = document.createElement('button');
    modeBtn.id = "effect-mode-btn";
    modeBtn.textContent = effectMode === 'and' ? I18N.t('effect.modeAnd') : I18N.t('effect.modeOr');
    modeBtn.className = "group-btn";
    modeBtn.type = 'button';
    modeBtn.onclick = () => {
        effectMode = (effectMode === 'and') ? 'or' : 'and';
        modeBtn.textContent = effectMode === 'and' ? I18N.t('effect.modeAnd') : I18N.t('effect.modeOr');
        updateList(true, true);
    };
    container.appendChild(modeBtn);

    // 対象の切り替え（単一選択）。切り替えるとその対象に付く効果だけを並べ直す。
    // 選んだ効果は押した時の対象ごと覚えるので、「敵: 防御力ダウン」と「味方: 攻撃力アップ」を同時に選べる
    const targetRow = document.createElement('div');
    targetRow.className = 'effect-target-row';
    targetRow.setAttribute('role', 'group');
    targetRow.setAttribute('aria-label', I18N.t('effect.target'));
    ['', ...EFFECT_TARGETS].forEach(t => {
        const btn = document.createElement('button');
        btn.className = 'effect-target-btn' + (t === effectTarget ? ' active' : '');
        btn.setAttribute('aria-pressed', String(t === effectTarget));
        btn.textContent = I18N.t(EFFECT_TARGET_LABEL[t]);
        btn.onclick = () => {
            if (effectTarget === t) return;
            effectTarget = t;
            setupEffectButtons();
            updateList(true, true);
            if (usingKeyboard) ELS.effectBtns.querySelector('.effect-target-btn.active').focus({ preventScroll: true });
        };
        targetRow.appendChild(btn);
    });
    container.appendChild(targetRow);

    const buffs = new Set(), stats = new Set(), actions = new Set(), onTarget = new Set();
    characters.forEach(c => {
        (c._effects || []).forEach(e => buffs.add(e));
        c._effectTags.forEach(t => {
            const name = effectTagName(t);
            if (ACTION_EFFECTS.has(name)) actions.add(name);
            else if (!c._effects.includes(name)) stats.add(name);
            if (t.startsWith(effectTarget + ':')) onTarget.add(name);
        });
    });

    [['effect.headStat', stats], ['effect.headAction', actions], ['effect.headBuff', buffs]].forEach(([key, names]) => {
        // 対象を選んでいるときは、その対象に付く効果だけを出す
        const list = [...names].filter(e => !effectTarget || onTarget.has(e)).sort();
        if (list.length === 0) return;
        const head = document.createElement('div');
        head.className = 'effect-section-head';
        head.textContent = I18N.t(key);
        container.appendChild(head);
        renderFilterButtons(container, list, selectedEffects, e => e, effectKey);
    });
}

const EFFECT_TARGETS = ['self', 'ally', 'enemy'];
const EFFECT_TARGET_LABEL = { '': 'effect.targetAll', self: 'effect.targetSelf', ally: 'effect.targetAlly', enemy: 'effect.targetEnemy' };

// 「回復・解除」の見出しにまとめる効果（名前はキャラデータの生成コードが付けるもの。ja / en / tw）
const ACTION_EFFECTS = new Set([
    'HP回復', 'HP継続回復', 'SP回復', 'デバフ解除', '状態異常解除', 'バフ解除', 'シールド解除',
    'HP Recovery', 'Continuous HP Recovery', 'SP Recovery', 'Debuff Removal', 'Status Ailment Removal', 'Buff Removal', 'Shield Removal',
    '回復HP', '持續回復HP', '回復SP', '解除減益', '解除異常狀態', '解除增益', '解除護盾'
]);

function effectTagName(tag) {
    return tag.slice(tag.indexOf(':') + 1);
}

/**
 * 効果ボタンを押した時に selectedEffects へ入れる値（今選んでいる対象を付ける）
 */
function effectKey(name) {
    return effectTarget ? `${effectTarget}:${name}` : name;
}

/**
 * selectedEffects の値に付いている対象（付いていなければ undefined）
 */
function effectKeyTarget(key) {
    return EFFECT_TARGETS.find(t => key.startsWith(t + ':'));
}

/**
 * 効果を選ばず、対象だけで絞り込んでいるか
 */
function isTargetOnly() {
    return effectTarget !== '' && selectedEffects.size === 0;
}


/* =========================================
   8. 機能系ユーティリティ (キャプチャ・パネル・UI制御)
   ========================================= */

/**
 * html2canvas を初回のスクショ時にだけ読み込む（起動時の読み込み・実行を避ける）
 */
let html2canvasPromise = null;
function loadHtml2Canvas() {
    if (window.html2canvas) return Promise.resolve();
    if (!html2canvasPromise) {
        html2canvasPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
            s.integrity = 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H';
            s.crossOrigin = 'anonymous';
            s.onload = () => resolve();
            s.onerror = () => {
                html2canvasPromise = null;  // 次回押下で再試行できるようにする
                s.remove();
                reject(new Error('html2canvas load failed'));
            };
            document.head.appendChild(s);
        });
    }
    return html2canvasPromise;
}

/**
 * 覚醒で変わった文言 (.diff-add) を1文字ずつの要素に分ける（スクショ用の複製だけに使う）。
 * html2canvas は折り返した行内要素の枠線を1つの四角として描くため、折り返さない単位にする
 */
function splitDiffForCapture(root) {
    root.querySelectorAll('.diff-add').forEach(el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        nodes.forEach(node => {
            node.replaceWith(...Array.from(node.nodeValue, ch => {
                const span = document.createElement('span');
                span.className = 'diff-char';
                span.textContent = ch;
                return span;
            }));
        });
    });
}

/**
 * html2canvas を用いたスクリーンショット撮影機能のセットアップ
 */
function setupCaptureButton() {
    if (!ELS.captureBtn) return;

    // iOS 判定（iPadOS 13+ の Mac偽装も考慮）
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
        || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

    // 画像のロード完了を待つヘルパー
    const waitImagesLoaded = (root) => {
        const images = Array.from(root.querySelectorAll('img'));
        if (images.length === 0) return Promise.resolve();

        return Promise.all(images.map(img => {
            if (img.getAttribute('loading') === 'lazy') {
                img.removeAttribute('loading');
            }
            img.loading = 'eager';
            img.decoding = 'sync';
            if (img.complete && img.naturalHeight !== 0) {
                if (typeof img.decode === 'function') {
                    return img.decode().catch(() => {});
                }
                return Promise.resolve();
            }

            return new Promise(resolve => {
                const done = () => {
                    img.removeEventListener('load', done);
                    img.removeEventListener('error', done);
                    resolve();
                };
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
                if (!img.src) return done();
                setTimeout(done, 2500);
            });
        }));
    };

    // 画像を fetch して data URL に変換（iOS Safari の遅延 decode / CORS / canvas tainting を根絶）
    const imageToDataURL = async (src) => {
        try {
            const res = await fetch(src, { cache: 'force-cache' });
            if (!res.ok) return null;
            const blob = await res.blob();
            return await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        } catch (_) {
            return null;
        }
    };

    // クローン側の <img> をすべて data URL に差し替えてから decode 完了まで待つ
    const inlineCloneImages = async (sourceRoot, cloneRoot) => {
        const sourceImages = Array.from(sourceRoot.querySelectorAll('img'));
        const cloneImages = Array.from(cloneRoot.querySelectorAll('img'));

        await Promise.all(cloneImages.map(async (img, idx) => {
            const sourceImg = sourceImages[idx];
            if (!sourceImg || sourceImg.style.visibility === 'hidden' || sourceImg.style.display === 'none') {
                img.remove();
                return;
            }

            const resolvedSrc = sourceImg.currentSrc || sourceImg.src || img.currentSrc || img.src;
            if (!resolvedSrc) {
                img.remove();
                return;
            }

            img.removeAttribute('loading');
            img.removeAttribute('crossorigin');
            img.loading = 'eager';
            img.decoding = 'sync';
            img.setAttribute('fetchpriority', 'high');

            const dataUrl = await imageToDataURL(resolvedSrc);
            if (!dataUrl) {
                img.remove();
                return;
            }
            img.src = dataUrl;

            if (typeof img.decode === 'function') {
                try { await img.decode(); return; } catch (_) { /* fall through */ }
            }
            if (img.complete && img.naturalHeight !== 0) return;
            await new Promise(resolve => {
                const done = () => {
                    img.removeEventListener('load', done);
                    img.removeEventListener('error', done);
                    resolve();
                };
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
                setTimeout(done, 3000);
            });
        }));
    };

    const canvasToPreviewUrl = async (canvas) => {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (blob && blob.size > 0) {
            return URL.createObjectURL(blob);
        }

        const dataUrl = canvas.toDataURL('image/png');
        if (!dataUrl || dataUrl === 'data:,') {
            throw new Error('Failed to create capture preview.');
        }
        return dataUrl;
    };

    // キャプチャ用CSSを注入
    // - CSS変数をデスクトップ固定値に強制（html2canvas向けの色崩れ防止）
    // - モバイルメディアクエリ（max-width:700px/480px）を !important で無効化し
    //   スマホ実機でも常にデスクトップ相当のレイアウトでキャプチャされるようにする
    const CAPTURE_STYLE_ID = 'capture-override-style';
    const injectCaptureCSS = () => {
        if (document.getElementById(CAPTURE_STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = CAPTURE_STYLE_ID;
        style.textContent = `
            .capture-target,
            .capture-target * {
                /* .char-detail-wrap の detailFadeIn (from{opacity:0}) が html2canvas の
                   内部 iframe 複製で最初から再生し直され、opacity<1 の瞬間を描画して
                   全体が暗い画像になる (特に iOS Safari)。キャプチャ時は全アニメを止める。 */
                animation: none !important;
                transition: none !important;
                /* webfont (Noto Sans JP) のロード差で iframe 内行高が縮み、下に余白が出るのを防ぐため
                   キャプチャ時はシステムフォントスタックに固定する。 */
                font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Meiryo", sans-serif !important;
                --bg-primary: #101016 !important;
                --bg-secondary: #16161f !important;
                --bg-card: #1a1a25 !important;
                --bg-card-hover: #222230 !important;
                --bg-input: #15151f !important;
                --bg-elevated: #242433 !important;
                --text-primary: #f0f2f8 !important;
                --text-secondary: #a4adc0 !important;
                --text-muted: #6b7590 !important;
                --accent: #8e7bff !important;
                --accent-glow: rgba(142, 123, 255, 0.12) !important;
                --accent-dim: #5d4fc0 !important;
                --accent-subtle: rgba(142, 123, 255, 0.06) !important;
                --gold: #d4af5e !important;
                --gold-dim: rgba(212, 175, 94, 0.10) !important;
                --orange: #e09558 !important;
                --attr-red: #e06158 !important;
                --attr-green: #46b878 !important;
                --attr-yellow: #d6af4a !important;
                --attr-blue: #4a8ad4 !important;
                --border: rgba(255, 255, 255, 0.04) !important;
                --border-light: rgba(255, 255, 255, 0.08) !important;
                --border-accent: rgba(91, 184, 214, 0.12) !important;
                --shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.2) !important;
                --shadow-md: 0 4px 20px rgba(0, 0, 0, 0.28) !important;
                --shadow-lg: 0 8px 32px rgba(0, 0, 0, 0.4) !important;
                --shadow-card: 0 2px 12px rgba(0, 0, 0, 0.22) !important;
                --tint-rgb: 255, 255, 255 !important;
                --accent-text: #b3a6ff !important;
                --hit-color: #ff8a80 !important;
                --hit-effect-color: #7fdbff !important;
                --diff-line: rgba(240, 242, 248, 0.6) !important;
                --error-color: #f88 !important;
                --text-placeholder: #7c87a0 !important;
                --brand-from: #c4b8ff !important;
                --brand-to: #6ea8e8 !important;
                color-scheme: dark;
            }

            /* モバイル時のメディアクエリを打ち消してデスクトップ見た目に固定 */
            .capture-target .char-image-container {
                flex-direction: row !important;
                align-items: flex-start !important;
            }
            .capture-target .char-image {
                max-width: 120px !important;
                max-height: 120px !important;
            }
            .capture-target .char-title {
                font-family: "Hiragino Mincho ProN", "Yu Mincho", "YuMincho", "Noto Serif CJK JP", serif !important;
                font-size: 1.75rem !important;
            }
            .capture-target .char-section-content {
                font-size: 0.875rem !important;
                padding: 12px 16px 16px 16px !important;
            }
            .capture-target .char-info-row-top {
                flex-wrap: nowrap !important;
                gap: 12px !important;
            }
            .capture-target .effect-row {
                flex-direction: row !important;
                gap: 12px !important;
            }
            .capture-target .effect-label {
                font-size: 0.75rem !important;
                padding: 2px 8px !important;
            }
            .capture-target .filter-pill {
                font-size: 0.75rem !important;
                padding: 2px 8px 2px 12px !important;
            }
            .capture-target .tabs-btn {
                padding: 8px 12px !important;
                font-size: 0.8125rem !important;
            }
            .capture-target .fav-star {
                font-size: 1rem !important;
                padding: 4px !important;
            }

            /* html2canvas は rgba 背景を濃く描画する傾向があり、左右 padding と合わさって
               周囲の文字まで巻き込んで見えるため、キャプチャ時は背景を消して文字色のみ残す。 */
            .capture-target .lv-highlight {
                background: transparent !important;
                padding: 0 !important;
            }

            /* html2canvas は下線を子要素に引き継がず、文字に重ねて描くため、枠線で引き直す
               （.diff-char は splitDiffForCapture が作る1文字ずつの要素） */
            .capture-target .diff-num,
            .capture-target .diff-add {
                text-decoration: none !important;
            }
            .capture-target .diff-num,
            .capture-target .diff-char {
                border-bottom: 1px solid var(--diff-line) !important;
            }

            /* 押せる目印はスクショには不要 */
            .capture-target .term {
                background: transparent !important;
            }

            /* 検索ワードのヒット色付け (.hit) はスクショには不要なため、
               通常テキストと同じ見た目に戻して色・背景・強調を解除する。
               (画面表示には影響せず、capture-target 配下のクローンのみ) */
            .capture-target .hit {
                color: inherit !important;
                font-weight: inherit !important;
                background: transparent !important;
                padding: 0 !important;
                border-radius: 0 !important;
            }

            /* 「似た性能のキャラ」と比較の案内は画面の操作用なのでスクショには入れない */
            .capture-target .similar-section,
            .capture-target .compare-hint {
                display: none !important;
            }

            /* スマホで撮っても2体を横に並べる */
            .capture-target .compare-wrap {
                display: grid !important;
            }
            .capture-target .compare-wrap .char-info-row-top {
                flex-wrap: wrap !important;
            }
        `;
        document.head.appendChild(style);
    };

    ELS.captureBtn.addEventListener('click', async () => {
        if (!ELS.detail) return;
        ELS.captureBtn.disabled = true;
        ELS.captureBtn.style.opacity = '0.5';

        // ファイル名生成
        const charNameElement = ELS.detail.querySelector('.char-title');
        const safeName = charNameElement ? charNameElement.textContent.trim().replace(CONFIG.REGEX.sanitize, '_') : 'detail';
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth()+1).padStart(2,'0')}${String(now.getDate()).padStart(2,'0')}`;
        const filename = `kage_${safeName}_${dateStr}.png`;

        let clone = null;
        let mountNode = null;
        try {
            await Promise.all([loadHtml2Canvas(), waitImagesLoaded(ELS.detail)]);

            clone = ELS.detail.cloneNode(true);
            clone.classList.add('capture-target');
            // 共通スタイル (配置スタイルは後段でマウント方式に応じて付与)
            Object.assign(clone.style, {
                width: '1100px', minWidth: '1100px', maxWidth: 'none',
                height: 'auto', padding: '20px', margin: '0',
                background: '#101016', color: '#f0f2f8',
                overflow: 'visible',
                borderRadius: '0', transform: 'none',
                pointerEvents: 'none'
            });
            clone.removeAttribute('id');
            splitDiffForCapture(clone);

            // visibility:hidden の画像を除去（レイアウトずれ防止）
            clone.querySelectorAll('img').forEach(img => {
                if (img.style.visibility === 'hidden') img.remove();
            });

            // モバイルのメディアクエリを打ち消す !important CSS を注入
            // (個別のインライン上書きではなく .capture-target 配下で一括で効かせる)
            injectCaptureCSS();

            // マウント前に画像を data URL 化して decode 完了まで待つ。
            // マウント→src差し替えの順だとレイアウトが途中で揺れて測定値がブレるため、
            // 画像準備を完了させてからマウントしてレイアウトを一発で確定させる。
            await inlineCloneImages(ELS.detail, clone);
            // decode 後に naturalWidth/Height をもとに明示サイズを焼き込み、
            // CSS の max-width:35% / max-height:150px と矛盾しない確定値で固定する。
            // これで画像 ON/OFF どちらでも同じ流れで測定できる。
            clone.querySelectorAll('img').forEach(img => {
                const nw = img.naturalWidth, nh = img.naturalHeight;
                if (!nw || !nh) return;
                const ratio = nw / nh;
                // 1100px幅クローンに対して max-width:35% = 385px、max-height:150px
                const maxW = 385, maxH = 150;
                let w = nw, h = nh;
                if (w > maxW) { w = maxW; h = w / ratio; }
                if (h > maxH) { h = maxH; w = h * ratio; }
                img.style.width = `${Math.round(w)}px`;
                img.style.height = `${Math.round(h)}px`;
            });

            // マウント方式（PC/iOS共通）:
            // 画面外に "横方向" でずらして配置する。
            // - top:-9999px や 1px wrapper(overflow:hidden) は iOS Safari がレイアウト計算を
            //   間引き、scrollHeight が過小報告されてキャプチャ下部が途切れる。
            // - 垂直方向はビューポート内 (top:0) に置き、水平方向 left:-20000px で画面外へ。
            //   絶対配置の負方向はスクロール領域を拡張しないため副作用も無し。
            Object.assign(clone.style, {
                position: 'absolute',
                top: '0',
                left: '-20000px',
                zIndex: '-9999'
            });
            mountNode = clone;
            document.body.appendChild(mountNode);

            // フォント反映 + レイアウト/ペイントを 1 サイクル跨いでから測定する。
            // (画像はマウント前に data URL 化＋明示サイズ付与済みなので追加待機は不要)
            if (document.fonts && document.fonts.ready) {
                try { await document.fonts.ready; } catch (_) { /* 無視 */ }
            }
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

            void clone.offsetHeight;
            const rectH = clone.getBoundingClientRect().height;
            // 画面外配置に変更したため scrollHeight / offsetHeight / rectH のいずれも
            // 同じ値に揃うはず。安全のため最大値を採用して下端の途切れを防ぐ。
            const cloneH = Math.ceil(Math.max(clone.scrollHeight, clone.offsetHeight, rectH, 100));

            const isMobile = window.innerWidth <= 700;
            // iOS Safari の canvas 上限は概ね 4096×4096。1100 * scale および cloneH * scale が
            // それを超えないよう、動的に scale を絞る（基本は 2 倍を狙う）。
            const MAX_DIM = 4000;
            const dynamicScaleCap = Math.min(MAX_DIM / 1100, MAX_DIM / Math.max(cloneH, 1));
            const captureScale = isIOS
                ? Math.max(1, Math.min(2, dynamicScaleCap))
                : (isMobile ? 1.5 : 2);
            // foreignObjectRendering は iOS Safari で深刻なフォント／色／画像崩壊を起こすため
            // 全環境で iframe 方式 (false) に統一する。
            // 高さ切れは clone.style.height + windowHeight: cloneH の組み合わせで対処。
            const canvas = await html2canvas(clone, {
                scale: captureScale,
                useCORS: true,
                allowTaint: false,
                logging: false,
                width: 1100,
                height: cloneH,
                windowWidth: 1100,
                windowHeight: cloneH,
                scrollX: 0,
                scrollY: 0,
                backgroundColor: '#101016',
                foreignObjectRendering: false,
                imageTimeout: 15000
            });

            const previewUrl = await canvasToPreviewUrl(canvas);
            showCaptureOverlay(previewUrl, filename);

        } catch (err) {
            console.error("Capture Failed:", err);
            alert(I18N.t('msg.captureFail') + '\n' + (err.message || err));
        } finally {
            if (mountNode && mountNode.parentNode) mountNode.parentNode.removeChild(mountNode);
            ELS.captureBtn.disabled = false;
            ELS.captureBtn.style.opacity = '';
        }
    });
}


/**
 * キャプチャ結果を表示するオーバーレイの生成
 */
function showCaptureOverlay(previewUrl, filename) {
    const isObjectUrl = typeof previewUrl === 'string' && previewUrl.startsWith('blob:');
    const existing = document.getElementById('capture-overlay');
    if (existing) {
        // 前回の blob URL を解放
        const prevImg = existing.querySelector('img');
        if (prevImg && prevImg.src.startsWith('blob:')) URL.revokeObjectURL(prevImg.src);
        existing.remove();
    }

    const overlay = document.createElement('div');
    overlay.id = 'capture-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    Object.assign(overlay.style, {
        position: 'fixed', top: '0', left: '0', width: '100%', height: '100%',
        backgroundColor: 'rgba(0,0,0,0.72)', zIndex: '10000', display: 'flex',
        flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        padding: '20px', boxSizing: 'border-box'
    });

    const status = document.createElement('div');
    status.textContent = I18N.t('msg.previewShow');
    Object.assign(status.style, {
        color: '#fff',
        fontSize: '14px',
        marginBottom: '12px',
        letterSpacing: '0.02em'
    });

    const img = document.createElement('img');
    img.alt = filename;
    Object.assign(img.style, {
        maxWidth: '90%', maxHeight: '80%',
        border: '2px solid #fff', marginBottom: '15px',
        boxShadow: '0 0 20px rgba(0,0,0,0.5)',
        imageRendering: 'auto',       // ★ ブラウザ最適な縮小アルゴリズムを使用
        objectFit: 'contain'           // ★ アスペクト比維持
    });

    // ★ blob URL のクリーンアップ関数
    img.onload = () => {
        status.remove();
    };
    img.onerror = () => {
        status.textContent = I18N.t('msg.previewFail');
        status.style.color = '#ffd6d6';
        img.remove();
    };
    img.src = previewUrl;
    img.style.display = 'block';

    const cleanup = () => {
        if (isObjectUrl) URL.revokeObjectURL(previewUrl);
        overlay.remove();
    };

    const btnArea = document.createElement('div');
    const createBtn = (text, bg, action, isLink) => {
        const el = document.createElement(isLink ? 'a' : 'button');
        el.textContent = text;
        Object.assign(el.style, {
            display: 'inline-block', padding: '10px 20px', background: bg, color: '#fff',
            textDecoration: 'none', borderRadius: '5px', fontSize: '16px',
            cursor: 'pointer', margin: '0 10px', border: 'none'
        });
        if(isLink) { el.href = previewUrl; el.download = filename; }
        else el.onclick = action;
        return el;
    };

    btnArea.appendChild(createBtn(I18N.t('msg.saveImage'), '#4CAF50', null, true));
    btnArea.appendChild(createBtn(I18N.t('msg.close'), '#f44336', cleanup, false));

    overlay.appendChild(status);
    overlay.appendChild(img);
    overlay.appendChild(btnArea);
    document.body.appendChild(overlay);

    // フォーカストラップ: Tab操作をオーバーレイ内に閉じ込める
    const focusableEls = overlay.querySelectorAll('a, button');
    if (focusableEls.length) focusableEls[0].focus();
    overlay.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const first = focusableEls[0];
        const last = focusableEls[focusableEls.length - 1];
        if (e.shiftKey) {
            if (document.activeElement === first) { e.preventDefault(); last.focus(); }
        } else {
            if (document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
    });
}

/**
 * 設定パネル（レベルスライダー等）の開閉制御
 */
function setupOptionPanel() {
    if (!ELS.panelBtn || !ELS.controlPanel) return;
    
    ELS.panelBtn.onclick = () => {
        const isHidden = ELS.controlPanel.classList.contains('is-hidden');
        ELS.controlPanel.classList.toggle('is-hidden', !isHidden);
        ELS.panelBtn.classList.toggle('active', isHidden);
        ELS.panelBtn.setAttribute('aria-expanded', String(isHidden));
    };

    // パネル外クリックで閉じる処理（名前付き関数で重複登録を防止）
    function handlePanelOutsideClick(e) {
        if (ELS.controlPanel.classList.contains('is-hidden')) return;
        if (!ELS.panelBtn.contains(e.target) && !ELS.controlPanel.contains(e.target)) {
            ELS.controlPanel.classList.add('is-hidden');
            ELS.panelBtn.classList.remove('active');
            ELS.panelBtn.setAttribute('aria-expanded', 'false');
        }
    }
    document.addEventListener('click', handlePanelOutsideClick);
}

/**
 * スマホで畳む「⚙ 表示設定」と「絞り込み」（属性とロール以外）の開閉。ボタンは CSS でスマホ幅のときだけ見せる
 */
function setupCompactMenus() {
    const settingsBtn = document.getElementById('settings-btn');
    const controls = document.getElementById('header-controls');
    const setSettingsOpen = (open) => {
        controls.classList.toggle('is-open', open);
        settingsBtn.classList.toggle('active', open);
        settingsBtn.setAttribute('aria-expanded', String(open));
    };
    if (settingsBtn && controls) {
        settingsBtn.onclick = () => setSettingsOpen(!controls.classList.contains('is-open'));
        document.addEventListener('click', (e) => {
            if (!controls.classList.contains('is-open')) return;
            if (!settingsBtn.contains(e.target) && !controls.contains(e.target)) setSettingsOpen(false);
        });
    }

    const filterBtn = document.getElementById('filter-area-btn');
    const filterArea = document.getElementById('filter-area');
    if (filterBtn && filterArea) {
        filterBtn.onclick = () => {
            const open = filterArea.classList.toggle('is-open');
            updateToggleBtnCounts();
            // 長いパネルの途中で閉じると一覧が画面の上へ外れるため、一覧の列の先頭へ戻す
            const side = document.getElementById('side');
            if (!open && side.getBoundingClientRect().top < 0) side.scrollIntoView({ block: 'start' });
        };
    }
    updateToggleBtnCounts();
}

/**
 * 文字サイズ切替制御（小/中/大）
 * 全フォントが rem トークン基準なので、ルート html の font-size を変えて
 * UI全体を比例拡縮する。設定は localStorage に永続化。
 */
const FONT_SCALE_MAP = { small: '90%', medium: '100%', large: '112%' };

/**
 * 言語切替セレクトの初期化
 * 実際の切替は I18N.setLocale() が担当（localStorage 保存 + ?lang= 付きリロード）
 */
function setupLangControl() {
    if (!ELS.langSelect) return;
    ELS.langSelect.value = I18N.locale;
    ELS.langSelect.addEventListener('change', () => {
        I18N.setLocale(ELS.langSelect.value);
    });
}

/**
 * ダーク / ライトの切り替え。初回の描画前の適用は index.html 先頭のスクリプトが行う
 */
function setupThemeControl() {
    const select = document.getElementById('theme-select');
    if (!select) return;
    const meta = document.querySelector('meta[name="theme-color"]');
    const apply = (theme) => {
        if (theme === 'light') document.documentElement.dataset.theme = 'light';
        else delete document.documentElement.dataset.theme;
        if (meta) meta.content = theme === 'light' ? '#f3f3f8' : '#0a0a0f';
    };
    const initial = safeGetItem('kage_theme') === 'light' ? 'light' : 'dark';
    select.value = initial;
    apply(initial);
    select.addEventListener('change', () => {
        safeSetItem('kage_theme', select.value);
        apply(select.value);
    });
}

function setupFontSizeControl() {
    if (!ELS.fontSizeSelect) return;

    const applyScale = (key) => {
        const scale = FONT_SCALE_MAP[key] || FONT_SCALE_MAP.medium;
        document.documentElement.style.fontSize = scale;
    };

    const saved = safeGetItem('kage_font_scale');
    const initial = FONT_SCALE_MAP[saved] ? saved : 'medium';
    ELS.fontSizeSelect.value = initial;
    applyScale(initial);

    ELS.fontSizeSelect.addEventListener('change', () => {
        const key = ELS.fontSizeSelect.value;
        safeSetItem('kage_font_scale', key);
        applyScale(key);
        // フォント変更で行高が変わるため、リスト高さ(固定件数)を再計算させる
        window.dispatchEvent(new Event('resize'));
    });
}

/**
 * リストの高さ自動調整制御 (Auto / 固定)
 */
function setupListHeightControl() {
    if (!ELS.listHeightSelect || !ELS.list) return;

    // 静的HTMLの件数表記（「10件」等）をロケールに合わせて解決
    ELS.listHeightSelect.querySelectorAll('option:not([value="auto"])').forEach(opt => {
        opt.textContent = I18N.t('level.heightUnit', { n: opt.value });
    });

    const saved = safeGetItem('kage_list_height');
    if (saved) ELS.listHeightSelect.value = saved;

    const updateHeight = () => {
        const val = ELS.listHeightSelect.value;
        safeSetItem('kage_list_height', val);
        
        if (val === 'auto') {
            // PC画面では残り高さを計算して埋める
            if (window.matchMedia('(min-width: 900px) and (min-height: 501px)').matches) {
                const rect = ELS.list.getBoundingClientRect();
                const available = window.innerHeight - rect.top - 20;
                ELS.list.style.setProperty('height', `${Math.max(available, 100)}px`, 'important');
                ELS.list.style.setProperty('max-height', 'none', 'important');
            } else {
                ELS.list.style.removeProperty('height');
                ELS.list.style.removeProperty('max-height');
            }
        } else {
            // 指定行数 x 1行の高さで固定
            const count = parseInt(val);
            const first = ELS.list.querySelector('li');
            const h = first ? first.getBoundingClientRect().height : 40;
            const style = window.getComputedStyle(ELS.list);
            const extra = (parseFloat(style.paddingTop)||0) + (parseFloat(style.paddingBottom)||0) + (parseFloat(style.borderTopWidth)||0) + (parseFloat(style.borderBottomWidth)||0) + 1;
            
            ELS.list.style.setProperty('height', `${(h * count) + extra}px`, 'important');
            ELS.list.style.setProperty('max-height', 'none', 'important');
        }
    };

    let heightRafId = 0;
    const debouncedUpdateHeight = () => {
        cancelAnimationFrame(heightRafId);
        heightRafId = requestAnimationFrame(updateHeight);
    };

    ELS.listHeightSelect.addEventListener('change', updateHeight);
    window.addEventListener('resize', debouncedUpdateHeight);
    
    // 他のUI展開時に高さを再計算（transitionendで正確なタイミングを取る）
    ['toggle-panel-btn', 'group-toggle-btn', 'name-toggle-btn', 'effect-toggle-btn'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) btn.addEventListener('click', () => {
            // transitionがあればその終了後、なければ即時（最大350msのフォールバック付き）
            const targetId = btn.id.replace('-toggle-btn', '-btns').replace('toggle-panel-btn', 'level-control-panel');
            const panel = document.getElementById(targetId);
            if (panel) {
                let done = false;
                const finish = () => { if (!done) { done = true; updateHeight(); } };
                panel.addEventListener('transitionend', finish, { once: true });
                setTimeout(finish, 350);
            } else {
                setTimeout(updateHeight, 50);
            }
        });
    });
    
    setTimeout(updateHeight, 100);
}


/* =========================================
   9. お気に入り機能
   ========================================= */

/**
 * 保存済みのお気に入りを読み込む（未保存・壊れている場合は今の内容のまま）
 */
function loadFavorites() {
    try {
        const saved = JSON.parse(localStorage.getItem('kage_favorites'));
        if (Array.isArray(saved)) favorites = new Set(saved);
    } catch (e) { /* ignore */ }
}

/**
 * お気に入りを変更して保存する。別のタブで付けた★を消さないよう、保存済みの内容を読み直してから変更する
 */
function changeFavorites(change) {
    loadFavorites();
    change(favorites);
    saveFavorites();
}

/**
 * 別のタブでお気に入りが変わったら、このタブの★にも反映する
 */
function setupFavoriteSync() {
    window.addEventListener('storage', (e) => {
        if (e.key !== 'kage_favorites') return;
        loadFavorites();
        if (characters.length) updateList(false);
    });
}

function toggleFavorite(charId) {
    const add = !favorites.has(charId);
    changeFavorites(favs => add ? favs.add(charId) : favs.delete(charId));
    const hadFocus = document.activeElement?.classList.contains('fav-star');
    updateList(false);
    // 一覧を作り直すとフォーカスが外れるため、キーボード操作中なら同じキャラの★へ戻す
    if (hadFocus) ELS.list.querySelector(`li[data-pos="${CSS.escape(charId)}"] .fav-star`)?.focus();
}

function saveFavorites() {
    try {
        localStorage.setItem('kage_favorites', JSON.stringify([...favorites]));
    } catch (e) { /* ignore */ }
}

/**
 * お気に入りのエクスポート/インポート（機種変更・ブラウザ移行用）
 * エクスポート: ID配列のJSONをクリップボードへコピー（不可の場合は prompt で手動コピー）
 * インポート: 貼り付けたデータを既存のお気に入りへマージ（上書きはしない）
 */
function setupFavoriteTransfer() {
    const exportBtn = document.getElementById('fav-export-btn');
    const importBtn = document.getElementById('fav-import-btn');
    if (!exportBtn || !importBtn) return;

    exportBtn.onclick = async () => {
        const data = JSON.stringify([...favorites]);
        try {
            await navigator.clipboard.writeText(data);
            alert(I18N.t('fav.exportDone', { count: favorites.size }));
        } catch (_) {
            // クリップボードAPI不可（非HTTPS等）の場合は手動コピー用に表示
            window.prompt(I18N.t('fav.exportManual'), data);
        }
    };

    importBtn.onclick = () => {
        const input = window.prompt(I18N.t('fav.importPrompt'), '');
        if (!input) return;

        // JSON配列・カンマ/空白区切りのどちらでも受け付ける
        let ids = null;
        try {
            const parsed = JSON.parse(input);
            if (Array.isArray(parsed)) ids = parsed;
        } catch (_) { /* JSONでなければ区切り文字で分割 */ }
        if (!ids) ids = input.split(/[,\s、]+/);

        ids = ids.map(v => String(v).trim()).filter(v => /^\d+$/.test(v));
        if (!ids.length) {
            alert(I18N.t('fav.importFail'));
            return;
        }

        changeFavorites(favs => ids.forEach(id => favs.add(id)));
        updateList(false);
        alert(I18N.t('fav.importDone', { count: ids.length }));
    };

    setupFavoriteShareButton();
}

/**
 * 「共有リンクをコピー」ボタンのセットアップ
 * 現在のお気に入り(position配列)を ?favs= に載せたURLを生成し、クリップボードへコピーする。
 * 開いた相手の画面では自分の favorites には触れず、閲覧専用の絞り込み(sharedFavorites)として表示される。
 */
function setupFavoriteShareButton() {
    const shareBtn = document.getElementById('fav-share-btn');
    if (!shareBtn) return;

    shareBtn.onclick = async () => {
        if (!favorites.size) {
            alert(I18N.t('fav.shareEmpty'));
            return;
        }
        const url = new URL(window.location.origin + window.location.pathname);
        url.searchParams.set('favs', [...favorites].join(','));
        const shareUrl = toDisplayUrl(url);

        try {
            await navigator.clipboard.writeText(shareUrl);
            alert(I18N.t('fav.shareDone', { count: favorites.size }));
        } catch (_) {
            window.prompt(I18N.t('fav.shareManual'), shareUrl);
        }
    };
}

/**
 * 共有お気に入り(?favs=)バナーの表示更新
 * sharedFavorites が null なら非表示。値があれば件数を表示し、
 * 「自分のお気に入りに追加」「解除」の操作を提供する。
 */
function updateSharedFavBanner() {
    const banner = ELS.sharedFavBanner;
    if (!banner) return;

    if (!sharedFavorites || !sharedFavorites.size) {
        banner.classList.add('is-hidden');
        banner.innerHTML = '';
        return;
    }

    const matchedCount = characters.filter(c => sharedFavorites.has(String(c.position))).length;
    const totalCount = sharedFavorites.size;
    const text = matchedCount < totalCount
        ? I18N.t('fav.sharedBannerPartial', { matched: matchedCount, total: totalCount })
        : I18N.t('fav.sharedBanner', { count: totalCount });

    banner.classList.remove('is-hidden');
    banner.innerHTML = `
        <span class="shared-favs-text">${escapeHtml(text)}</span>
        <button type="button" id="shared-favs-add-btn">${escapeHtml(I18N.t('fav.sharedAddBtn'))}</button>
        <button type="button" id="shared-favs-dismiss-btn">${escapeHtml(I18N.t('fav.sharedDismissBtn'))}</button>
    `;

    document.getElementById('shared-favs-add-btn').onclick = () => {
        changeFavorites(favs => sharedFavorites.forEach(id => favs.add(id)));
        const count = sharedFavorites.size;
        dismissSharedFavorites();
        alert(I18N.t('fav.sharedAddDone', { count }));
    };
    document.getElementById('shared-favs-dismiss-btn').onclick = () => {
        dismissSharedFavorites();
    };
}

/**
 * 共有お気に入り表示の解除。URLの ?favs= も除去して通常表示に戻す。
 */
function dismissSharedFavorites() {
    sharedFavorites = null;
    const url = new URL(window.location);
    url.searchParams.delete('favs');
    replaceUrl(url);
    updateSharedFavBanner();
    updateList(true, true);
}


/* =========================================
   10. キーボードナビゲーション
   ========================================= */

function setupKeyboardNavigation() {
    function handleKeyboardNav(e) {
        // 入力フィールドにフォーカス中は矢印キーを無視（Escapeは例外）
        const activeTag = document.activeElement?.tagName;
        const isInputFocused = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';

        if (e.key === 'Escape') {
            e.preventDefault();

            // 1. キャプチャオーバーレイを閉じる
            const overlay = document.getElementById('capture-overlay');
            if (overlay) {
                const img = overlay.querySelector('img');
                if (img && img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
                overlay.remove();
                return;
            }

            // 効果の説明を閉じる
            if (termTipAnchor) {
                hideTermTip();
                return;
            }

            // 2. レベルパネルを閉じる
            if (ELS.controlPanel && !ELS.controlPanel.classList.contains('is-hidden')) {
                ELS.controlPanel.classList.add('is-hidden');
                if (ELS.panelBtn) {
                    ELS.panelBtn.classList.remove('active');
                    ELS.panelBtn.setAttribute('aria-expanded', 'false');
                }
                return;
            }

            // 3. ドロップダウンパネルを閉じる
            const openPanels = document.querySelectorAll('#group-btns.is-open, #name-btns.is-open, #effect-btns.is-open, #gacha-btns.is-open, #rarity-btns.is-open');
            if (openPanels.length > 0) {
                openPanels.forEach(p => p.classList.remove('is-open'));
                updateToggleBtnCounts();
                return;
            }

            // 4. 検索フィールドをクリア or フォーカス解除
            if (isInputFocused) {
                document.activeElement.blur();
                return;
            }
            if (ELS.filter.value) {
                ELS.filter.value = '';
                updateSearchClearVisibility();
                updateList(true);
                return;
            }
            return;
        }

        // 入力中は矢印/Enterを無視
        if (isInputFocused) return;
        // Tab で詳細やボタンへ移っている間は、キャラを切り替えず矢印キーでページをスクロールできるようにする
        const focused = document.activeElement;
        if (usingKeyboard && focused && focused !== document.body && !ELS.list.contains(focused)) return;
        if (!lastFiltered.length) return;

        const highlightKeywords = getCurrentHighlightKeywords();

        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const next = selectedIdx + (e.key === 'ArrowDown' ? 1 : -1);
            if (next < 0 || next >= lastFiltered.length) return;
            const focusInList = ELS.list.contains(document.activeElement);
            selectedIdx = next;
            userPicked = true;
            tabMode = 0;
            showDetail(lastFiltered[selectedIdx], highlightKeywords);
            highlightSelected();
            scrollToSelected();
            if (focusInList) ELS.list.children[selectedIdx]?.focus({ preventScroll: true });
        } else if (e.key === 'Enter') {
            // ボタン・リンク・リスト項目にフォーカスがあるときは、その要素の動作に任せる
            const ae = document.activeElement;
            if (ae && ae !== document.body) return;
            e.preventDefault();
            if (lastFiltered[selectedIdx]) {
                tabMode = 0;
                showDetail(lastFiltered[selectedIdx], highlightKeywords);
                highlightSelected();
            }
        }
    }
    document.addEventListener('keydown', handleKeyboardNav);
    document.addEventListener('keydown', (e) => { if (e.key === 'Tab') usingKeyboard = true; }, true);
    document.addEventListener('pointerdown', () => { usingKeyboard = false; }, true);
}

function scrollToSelected() {
    const targetLi = ELS.list.children[selectedIdx];
    if (targetLi) {
        targetLi.scrollIntoView({ block: 'nearest', behavior: scrollMotion() });
    }
}


/* =========================================
   11. アクティブフィルタ ピル表示
   ========================================= */

function updateActiveFilterPills() {
    if (!ELS.activeFilters) return;
    const frag = document.createDocumentFragment();

    // 配列駆動のピル生成
    const pillDefs = [
        { set: selectedAttrs, label: I18N.t('label.attribute'), cat: 'attribute' },
        { set: selectedRoles, label: I18N.t('label.role'), cat: 'role' },
        { set: selectedGachas, label: I18N.t('label.gacha'), cat: 'gacha' },
        { set: selectedRarities, label: I18N.t('label.rarity'), cat: 'rarity' },
        { set: selectedGroups, label: I18N.t('label.group'), cat: null },
        { set: selectedNames, label: I18N.t('label.character'), cat: null },
        { set: selectedEffects, label: I18N.t('toggle.effect'), cat: null },
    ];

    if (isTargetOnly()) {
        frag.appendChild(createFilterPill(`${I18N.t('effect.target')}: ${I18N.t(EFFECT_TARGET_LABEL[effectTarget])}`, () => {
            effectTarget = '';
            setupEffectButtons();
            updateList(true, true);
        }));
    }

    // 解除後のボタンの見た目（active / aria-pressed）は状態から一括で作り直す
    pillDefs.forEach(({ set, label, cat }) => {
        set.forEach(value => {
            const target = set === selectedEffects && effectKeyTarget(value);
            const text = target
                ? `${I18N.t(EFFECT_TARGET_LABEL[target])}: ${effectTagName(value)}`
                : `${label}: ${cat ? tData(cat, value) : value}`;
            frag.appendChild(createFilterPill(text, () => {
                set.delete(value);
                applyFilterStateToButtons();
                updateList(true, true);
            }));
        });
    });

    // お気に入りフィルタ
    if (showFavoritesOnly) {
        frag.appendChild(createFilterPill(I18N.t('btn.favPill'), () => {
            showFavoritesOnly = false;
            applyFilterStateToButtons();
            updateList(true, true);
        }));
    }

    // 条件が検索語も含めて2つ以上あれば一括解除ボタンを表示
    if (countFilters() >= 2) {
        const clearAll = document.createElement('button');
        clearAll.type = 'button';
        clearAll.className = 'filter-pill filter-pill-clear';
        clearAll.textContent = I18N.t('btn.clearAll');
        clearAll.onclick = clearAllFilters;
        frag.appendChild(clearAll);
    }

    ELS.activeFilters.innerHTML = '';
    ELS.activeFilters.appendChild(frag);

    // トグルボタンのカウント表示を更新
    updateToggleBtnCounts();
}

function createFilterPill(text, onRemove) {
    const pill = document.createElement('span');
    pill.className = 'filter-pill';
    pill.textContent = text;

    const x = document.createElement('span');
    x.className = 'filter-pill-remove';
    x.textContent = '×';
    makeKeyboardButton(x, I18N.t('btn.ariaPillRemove', { name: text }));
    x.onclick = (e) => {
        e.stopPropagation();
        const index = [...ELS.activeFilters.children].indexOf(pill);
        onRemove();
        // ピルは作り直されるので、キーボード操作中なら同じ位置の×（無ければ検索窓）へフォーカスを移す
        if (!usingKeyboard) return;
        const rest = ELS.activeFilters.querySelectorAll('.filter-pill-remove');
        (rest[Math.min(index, rest.length - 1)] || ELS.filter).focus({ preventScroll: true });
    };
    pill.appendChild(x);
    return pill;
}

function updateToggleBtnCounts() {
    [
        ['name-toggle-btn', 'toggle.name', ELS.nameBtns, selectedNames],
        ['group-toggle-btn', 'toggle.group', ELS.groupBtns, selectedGroups],
        ['effect-toggle-btn', 'toggle.effect', ELS.effectBtns, selectedEffects],
        ['gacha-toggle-btn', 'toggle.gacha', ELS.gachaBtns, selectedGachas],
        ['rarity-toggle-btn', 'toggle.rarity', ELS.rarityBtns, selectedRarities],
    ].forEach(([id, key, panel, set]) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        const open = panel.classList.contains('is-open');
        btn.textContent = I18N.t(key) + (set.size > 0 ? ` (${set.size})` : '');
        btn.classList.toggle('is-open', open);
        btn.classList.toggle('has-selection', set.size > 0);
        btn.setAttribute('aria-expanded', String(open));
    });

    const filterBtn = document.getElementById('filter-area-btn');
    const filterArea = document.getElementById('filter-area');
    if (filterBtn && filterArea) {
        // 属性とロールはたたまず常に見えているので、件数には入れない
        const total = [selectedNames, selectedGroups, selectedEffects,
            selectedGachas, selectedRarities].reduce((n, s) => n + s.size, 0)
            + (isTargetOnly() ? 1 : 0);
        const open = filterArea.classList.contains('is-open');
        // 開いている間は一覧が画面の外にあるので、上端に残るこのボタンに件数を出す
        const hits = open && characters.length ? ' ' + I18N.t('msg.hitCountShort', { count: lastFiltered.length }) : '';
        filterBtn.textContent = I18N.t('btn.filters') + (total > 0 ? ` (${total})` : '') + hits;
        filterBtn.classList.toggle('is-open', open);
        filterBtn.classList.toggle('has-selection', total > 0);
        filterBtn.setAttribute('aria-expanded', String(open));
    }
}
