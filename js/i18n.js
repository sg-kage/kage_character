/**
 * ==============================================================================
 * i18n ローダー (多言語対応の土台)
 * ------------------------------------------------------------------------------
 * 役割:
 *   - index.html 先頭のスクリプトが決めた表示ロケール (window.kageLocale) を使う
 *   - i18n/<locale>.json を読み込み、t()/applyStaticDom() を提供する
 *   - 未訳キー (null / 空文字) は既定ロケール(ja)へ自動フォールバック
 *
 * 注意:
 *   - 切り替えUIはヘッダー右上の #lang-select（script.js の setupLangControl）。
 *   - キャラデータ(属性/ロール/グループ名など)の翻訳はUIリソースではなく
 *     キャラデータファイル(characters/all_characters_<locale>.bin)側で行う。
 *   - script.js は DOMContentLoaded 内で必ず `await I18N.ready` してから使うこと。
 * ==============================================================================
 */
(function () {
  const SUPPORTED = ['ja', 'en', 'tw'];
  const DEFAULT_LOCALE = 'ja';
  const STORAGE_KEY = 'kage_lang';
  // ロケール識別子はデータファイル名に合わせた短縮形。html の lang 属性には
  // BCP-47 の正しいタグが必要なため対応表を持つ。
  const HTML_LANG = { ja: 'ja', en: 'en', tw: 'zh-TW' };
  // og:locale は BCP-47 ではなく language_TERRITORY 形式
  const OG_LOCALE = { ja: 'ja_JP', en: 'en_US', tw: 'zh_TW' };

  // 表示言語は index.html 先頭のスクリプトが決める (?lang= > 前に選んだ言語 > 初回はブラウザの言語 > 既定)
  const locale = SUPPORTED.includes(window.kageLocale) ? window.kageLocale : DEFAULT_LOCALE;
  let dict = {};       // 表示ロケールの辞書
  let fallback = {};   // 既定(ja)辞書。常に読み込む

  // ドット区切りキーで辞書を引く ("section.ultimate" など)
  function dig(obj, key) {
    return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  }

  // 未訳(null/undefined/空文字)は既定ロケールへフォールバック
  function resolve(key) {
    let v = dig(dict, key);
    if (v == null || v === '') v = dig(fallback, key);
    return v;
  }

  /**
   * 文字列を取得する。vars があれば {name} を差し込む。
   * 見つからなければキー名をそのまま返す(壊さない)。
   */
  function t(key, vars) {
    let s = resolve(key);
    if (s == null || s === '') return key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
    return s;
  }

  /**
   * data-i18n 属性を持つ要素にテキストを流し込む。
   * 辞書に引けないキーは上書きしない。HTML 側の既定文言(ja)を残すことで、
   * 辞書の読み込みに失敗したクローラにキー名がインデックスされるのを防ぐ。
   *   data-i18n="key"           → textContent
   *   data-i18n-html="key"      → innerHTML (リンク等を含む文言用)
   *   data-i18n-attr="attr:key" → 指定属性 (";" 区切りで複数可)
   */
  function applyStaticDom(root) {
    const scope = root || document;
    scope.querySelectorAll('[data-i18n]').forEach(el => {
      const v = resolve(el.getAttribute('data-i18n'));
      if (v != null && v !== '') el.textContent = v;
    });
    scope.querySelectorAll('[data-i18n-html]').forEach(el => {
      const v = resolve(el.getAttribute('data-i18n-html'));
      if (v != null && v !== '') el.innerHTML = v;
    });
    scope.querySelectorAll('[data-i18n-attr]').forEach(el => {
      el.getAttribute('data-i18n-attr').split(';').forEach(pair => {
        const idx = pair.indexOf(':');
        if (idx < 0) return;
        const attr = pair.slice(0, idx).trim();
        const key = pair.slice(idx + 1).trim();
        if (!attr || !key) return;
        const v = resolve(key);
        if (v != null && v !== '') el.setAttribute(attr, v);
      });
    });
  }

  /**
   * 検索エンジン向けの正規URLを表示言語のものにする (ja は ?lang= なし。pos や q は付けない)
   */
  function applyLocaleUrl() {
    if (locale === DEFAULT_LOCALE) return;
    const canonical = document.querySelector('link[rel="canonical"]');
    if (!canonical) return;
    canonical.href += `?lang=${locale}`;
    const ogUrl = document.querySelector('meta[property="og:url"]');
    if (ogUrl) ogUrl.setAttribute('content', canonical.href);
  }

  async function fetchDict(loc) {
    const url = `i18n/${loc}.json`;
    // index.html の先頭で開始済みの取得があればそれを使う
    const pre = window.kagePrefetched && window.kagePrefetched(url);
    const resp = await (pre || fetch(url, { cache: 'no-cache' }));
    if (!resp.ok) throw new Error(`i18n load failed: ${loc} (${resp.status})`);
    return resp.json();
  }

  // --- 初期化 (script.js はこの ready を待つ) ---
  const ready = (async () => {
    // 既定辞書と表示ロケール辞書は並行して取得する
    const localePromise = locale === DEFAULT_LOCALE ? null : fetchDict(locale);
    if (localePromise) localePromise.catch(() => {});
    try {
      fallback = await fetchDict(DEFAULT_LOCALE);
    } catch (e) {
      console.error('[i18n] 既定辞書の読み込みに失敗:', e);
      fallback = {};
    }
    if (locale === DEFAULT_LOCALE) {
      dict = fallback;
    } else {
      try {
        dict = await localePromise;
      } catch (e) {
        console.warn(`[i18n] ${locale} の読み込みに失敗。ja へフォールバックします。`, e);
        dict = fallback;
      }
    }
    document.documentElement.setAttribute('lang', HTML_LANG[locale] || locale);
    const ogLocale = document.querySelector('meta[property="og:locale"]');
    if (ogLocale) ogLocale.setAttribute('content', OG_LOCALE[locale] || locale);
    applyLocaleUrl();
    applyStaticDom();
  })();

  window.I18N = {
    locale,            // 表示ロケール
    dataLocale: locale, // キャラデータの取得に使うロケール (将来 UI と分離する余地)
    DEFAULT_LOCALE,
    SUPPORTED,
    t,
    applyStaticDom,
    ready,
    /** 言語を切り替えて再読み込み (切り替えUIを付けるときの入口) */
    setLocale(loc) {
      if (!SUPPORTED.includes(loc)) return;
      try { localStorage.setItem(STORAGE_KEY, loc); } catch (_) {}
      // lang は共有URLの先頭に置く（他パラメータの順序は保つ）
      const url = new URL(location.href);
      // group/name/effect/q の値はロケールごとのデータ表記なので、別ロケールへは持ち越さない
      const LOCALE_DEPENDENT = ['lang', 'group', 'name', 'effect', 'q'];
      const rest = [...url.searchParams].filter(([k]) => !LOCALE_DEPENDENT.includes(k));
      url.search = new URLSearchParams([['lang', loc], ...rest]).toString();
      location.href = url.toString();
    }
  };
})();
