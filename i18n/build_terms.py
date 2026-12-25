"""公式ヘルプ「状態異常・特殊効果」から、『効果名』の説明（i18n の terms）を3言語とも作り直す。

使い方（どのフォルダから実行してもよい）:
    python build_terms.py          ja.json / en.json / tw.json を更新する
    python build_terms.py --check  変わる内容を表示するだけで、書き込まない

書き換えるのは各 JSON の "terms" だけで、載せるのは今ある見出しと、
キャラデータに出てくる効果だけ。
公式の表に無い効果（オーバーヒールなど）は、JSON に手で書いた説明をそのまま残す。
新しい効果が増えたら、キャラデータを更新してからこれを実行する。
HELP_URLS の from=ingame を外すと、公式サイトは空のページを返す。
"""

import gzip
import json
import re
import sys
import unicodedata
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

SITE = 'https://www.shadow-garden-mog.jp'
HELP_URLS = {
    'ja': f'{SITE}/help/battlesystem0/battlesystem10/?cat=battle&from=ingame',
    'en': f'{SITE}/en/help/battlesystem0/battlesystem10/?cat=battle&from=ingame',
    'tw': f'{SITE}/tw/tw-help/battlesystem10/?cat=battle&from=ingame',
}

I18N_DIR = Path(__file__).resolve().parent
ROOT = I18N_DIR.parent

# 公式の表とキャラデータで名称の書き方が違うもの（公式: データ）
ALIASES = {'Steel Threads': 'Steel Thread', 'Blind': 'Dark'}

# "terms" の中身。JSON の字下げが2つの前提で、閉じカッコの行までを取る
TERMS_BLOCK = re.compile(r'^  "terms": \{\n.*?^  \}', re.M | re.S)

# 公式ページの誤字の直し（英語版 Wrath の改行が「n」と表示されている）
TYPOS = {'10000.n* ': '10,000.\n* '}


class EffectTableParser(HTMLParser):
    """「名称」「アイコン」「種類」「解除可能」「説明」の表を行ごとに読む。

    繁体字のページには <tr> や </tr> が抜けた行があるため、ブラウザと同じように補って読む。
    """

    def __init__(self):
        super().__init__()
        self.rows = []
        self._row = None
        self._cell = None

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self._end_row()
            self._row = []
        elif tag in ('td', 'th'):
            if self._row is None:
                self._row = []
            self._cell = {'tag': tag, 'text': [], 'img': False}
        elif self._cell is not None:
            if tag == 'br':
                self._cell['text'].append('\n')
            elif tag == 'img':
                self._cell['img'] = True

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self._cell is not None:
            self._row.append(self._cell)
            self._cell = None
        elif tag == 'tr':
            self._end_row()
        elif tag in ('p', 'li', 'div') and self._cell is not None:
            self._cell['text'].append('\n')

    def handle_data(self, data):
        if self._cell is not None:
            # HTML の中の改行は、表示上はただの空白（改行は <br> だけ）
            self._cell['text'].append(re.sub(r'\s+', ' ', data))

    def _end_row(self):
        if self._row is not None:
            self.rows.append(self._row)
        self._row = None


def clean_text(parts):
    lines = ''.join(parts).split('\n')
    return '\n'.join(line.strip() for line in lines if line.strip())


def normalize(name):
    """全角と半角、空白、引用符（’と'）の違いを無視して、名称を突き合わせるための形にする。"""
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', name)).replace('’', "'").lower()


def parse_help(html):
    """公式の表を {突き合わせ用の名称: 説明} で返す。"""
    parser = EffectTableParser()
    parser.feed(html)
    descs = {}
    for row in parser.rows:
        cells = [c for c in row if c['tag'] == 'td']
        if len(cells) != 5 or not cells[1]['img']:
            continue
        name = clean_text(cells[0]['text']).replace('\n', ' ')
        desc = clean_text(cells[4]['text'])
        for wrong, right in TYPOS.items():
            desc = desc.replace(wrong, right)
        if name and desc:
            descs[normalize(ALIASES.get(name, name))] = desc
    return descs


def fetch(url):
    with urllib.request.urlopen(url, timeout=30) as resp:
        return resp.read().decode(resp.headers.get_content_charset() or 'utf-8')


def load_characters(locale):
    """characters/*.bin を読む。鍵は js/kage-data.js と同じものを使う。"""
    source = (ROOT / 'js' / 'kage-data.js').read_text(encoding='utf-8')
    key = [int(n) for n in re.search(r'Uint8Array\(\[([\d,\s]+)\]\)', source)[1].split(',')]
    raw = (ROOT / 'characters' / f'all_characters_{locale}.bin').read_bytes()
    return json.loads(gzip.decompress(bytes(b ^ key[i % len(key)] for i, b in enumerate(raw))))


def used_effects(locale):
    """キャラデータに出てくる効果名を、出てくる順に返す。"""
    names = {}
    for char in load_characters(locale):
        names.update(dict.fromkeys(char.get('effects') or []))
    return list(names)


def build_terms(names, official, current):
    """効果名ごとの説明を作る。戻り値は (terms, 手書きを残した名称, 説明が無い名称)"""
    terms, kept, missing = {}, [], []
    for name in names:
        # 『闘気(ダメージ)』は、そのままの名称で無ければ ( ) を除いた『闘気』の説明を使う。
        # script.js の termKeyOf と揃えること
        candidates = [name, re.sub(r'\s*\([^()]*\)$', '', name)]
        key = next((c for c in candidates if normalize(c) in official), None)
        if key:
            terms[key] = official[normalize(key)]
            continue
        key = next((c for c in candidates if c in current), None)
        if key:
            terms[key] = current[key]
            kept.append(key)
        else:
            missing.append(name)
    # いまの並びを保ち、新しい効果は後ろに足す（差分を小さくするため）
    order = [k for k in current if k in terms] + [k for k in terms if k not in current]
    return {k: terms[k] for k in order}, list(dict.fromkeys(kept)), missing


def update_json(path, terms):
    """"terms" だけを書き換えた全文を返す。ほかの行と改行コードは変えない。"""
    raw = path.read_bytes().decode('utf-8')
    text = raw.replace('\r\n', '\n')
    block = '  "terms": ' + json.dumps(terms, ensure_ascii=False, indent=2).replace('\n', '\n  ')
    new_text, count = TERMS_BLOCK.subn(lambda _: block, text)
    if count != 1:
        sys.exit(f'{path.name} の "terms" が見つかりませんでした。')
    if json.loads(new_text) != {**json.loads(text), 'terms': terms}:
        sys.exit(f'{path.name} の書き換えに失敗しました。ファイルは変えていません。')
    return new_text.replace('\n', '\r\n') if '\r\n' in raw else new_text


def main():
    # 文字コードが cp932 の画面でも、中国語の名称で止まらないようにする
    sys.stdout.reconfigure(errors='replace')
    check_only = '--check' in sys.argv[1:]

    outputs = {}
    for locale, url in HELP_URLS.items():
        official = parse_help(fetch(url))
        if not official:
            sys.exit(f'[{locale}] 効果の表が見つかりませんでした。{url} の内容を確認してください。')

        path = I18N_DIR / f'{locale}.json'
        current = json.loads(path.read_text(encoding='utf-8')).get('terms', {})
        terms, kept, missing = build_terms([*current, *used_effects(locale)], official, current)
        outputs[path] = update_json(path, terms)

        added = [k for k in terms if k not in current]
        changed = [k for k in terms if k in current and terms[k] != current[k]]
        print(f'[{locale}] {len(terms)} 件（公式の表: {len(official)} 件）')
        for label, items in (('追加', added), ('説明を変更', changed),
                             ('公式の表に無く、手書きのまま', kept), ('説明が無い（手で足してください）', missing)):
            if items:
                print(f'  {label}: {" / ".join(items)}')

    if check_only:
        print('確認だけなので、書き込んでいません。')
        return
    # 3言語とも読めてから書く（途中で失敗したときに、一部の言語だけ変わるのを防ぐ）
    for path, text in outputs.items():
        path.write_bytes(text.encode('utf-8'))
    print('ja.json / en.json / tw.json を更新しました。')


if __name__ == '__main__':
    main()
