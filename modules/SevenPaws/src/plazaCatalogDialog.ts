import { loadPlazaCatalog, plazaCatalogPage, type PlazaCatalogEntry, type PlazaCatalogKind, type PlazaCatalogSort } from './plazaCatalog';
import { renderCatalogPreview } from './plazaCatalogPreview';

type CatalogTab = PlazaCatalogKind | 'favorites';
const kinds: ReadonlyArray<readonly [CatalogTab, string]> = [
  ['skins', '皮肤'], ['accessories', '饰品'], ['favorites', '已收藏'],
];
const categories: Record<PlazaCatalogKind, ReadonlyArray<readonly [string, string]>> = {
  skins: [['all', '全部形象'], ['cat', '猫咪'], ['animal', '萌宠动物'], ['anime', '二次元'], ['mascot', '原创吉祥物'], ['meme', '趣味整活']],
  accessories: [['all', '全部'], ['headTop', '头顶'], ['face', '脸部'], ['neck', '颈部']],
};
const favoritesKey = 'sevenpaws-plaza-favorites-v1';
const favoriteId = (entry: PlazaCatalogEntry) => `${entry.kind}:${entry.id}`;
const countFormat = new Intl.NumberFormat('zh-CN');

function readFavorites(): Map<string, PlazaCatalogEntry> {
  const favorites = new Map<string, PlazaCatalogEntry>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
    if (!Array.isArray(saved)) return favorites;
    for (const entry of saved) {
      if ((entry?.kind === 'skins' || entry?.kind === 'accessories') &&
          typeof entry.id === 'string' && typeof entry.name === 'string' && typeof entry.code === 'string' &&
          typeof entry.previewVersion === 'string' && Array.isArray(entry.codes) && entry.codes.every((code: unknown) => typeof code === 'string') &&
          (entry.usage === null || Number.isFinite(entry.usage))) {
        favorites.set(favoriteId(entry), entry);
      }
    }
  } catch { /* A missing or invalid local collection is treated as empty. */ }
  return favorites;
}

function bindTabs<Value extends string>(
  nav: HTMLElement, panel: HTMLElement, labels: ReadonlyArray<readonly [Value, string]>,
  initial: Value, onSelect: (value: Value) => void,
) {
  const tabs = labels.map(([value, label], index) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `${nav.id}-${value}`;
    tab.textContent = label;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    tab.onclick = () => select(value);
    tab.onkeydown = event => {
      const nextIndex = {
        ArrowLeft: (index - 1 + labels.length) % labels.length,
        ArrowRight: (index + 1) % labels.length,
        Home: 0,
        End: labels.length - 1,
      }[event.key];
      if (nextIndex === undefined) return;
      event.preventDefault();
      select(labels[nextIndex][0]);
      tabs[nextIndex].focus();
    };
    return tab;
  });
  nav.replaceChildren(...tabs);
  function select(value: Value) {
    tabs.forEach((tab, index) => {
      const selected = labels[index][0] === value;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) panel.setAttribute('aria-labelledby', tab.id);
    });
    onSelect(value);
  }
  select(initial);
}

async function copyCode(dialog: HTMLDialogElement, button: HTMLButtonElement, code: string) {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(code);
      return true;
    }
  } catch {
    // Some WebView configurations cannot use the Clipboard API.
  }
  if (!dialog.open) return false;
  const input = document.createElement('textarea');
  input.className = 'plaza-catalog-clipboard';
  input.value = code;
  input.readOnly = true;
  input.tabIndex = -1;
  dialog.append(input);
  try {
    input.select();
    return document.execCommand('copy');
  } finally {
    input.remove();
    button.focus();
  }
}

export function bindPlazaCatalog() {
  const dialog = document.querySelector<HTMLDialogElement>('#plazaCatalog')!;
  const open = document.querySelector<HTMLButtonElement>('#openPlazaCatalog')!;
  const kindNav = dialog.querySelector<HTMLElement>('#plazaCatalogKinds')!;
  const kindPanel = dialog.querySelector<HTMLElement>('#plazaCatalogKind')!;
  const categoryNav = dialog.querySelector<HTMLElement>('#plazaCatalogCategories')!;
  const results = dialog.querySelector<HTMLElement>('#plazaCatalogCategory')!;
  const table = dialog.querySelector<HTMLTableElement>('#plazaCatalogTable')!;
  const empty = dialog.querySelector<HTMLElement>('#plazaCatalogEmpty')!;
  const loadStatus = dialog.querySelector<HTMLElement>('#plazaCatalogLoadStatus')!;
  const copyStatus = dialog.querySelector<HTMLElement>('#plazaCatalogCopyStatus')!;
  const retry = dialog.querySelector<HTMLButtonElement>('#retryPlazaCatalog')!;
  const search = dialog.querySelector<HTMLInputElement>('#plazaCatalogSearch')!;
  const sort = dialog.querySelector<HTMLSelectElement>('#plazaCatalogSort')!;
  const pagination = dialog.querySelector<HTMLElement>('#plazaCatalogPagination')!;
  const previous = dialog.querySelector<HTMLButtonElement>('#plazaCatalogPrevious')!;
  const next = dialog.querySelector<HTMLButtonElement>('#plazaCatalogNext')!;
  const pageLabel = dialog.querySelector<HTMLElement>('#plazaCatalogPage')!;
  const entries = new Map<PlazaCatalogKind, readonly PlazaCatalogEntry[]>();
  const loading = new Set<PlazaCatalogKind>();
  const errors = new Set<PlazaCatalogKind>();
  const favorites = readFavorites();
  const selectedCategory: Record<PlazaCatalogKind, string> = { skins: 'all', accessories: 'all' };
  let kind: CatalogTab = 'skins';
  let page = 1;
  let previews: AbortController | undefined;
  let observer: IntersectionObserver | undefined;

  function stopPreviews() {
    observer?.disconnect();
    previews?.abort();
    observer = undefined;
    previews = undefined;
  }

  function favoriteRows() {
    const live = new Map<string, PlazaCatalogEntry>();
    for (const list of entries.values()) {
      for (const entry of list) live.set(favoriteId(entry), entry);
    }
    return [...favorites].reverse().map(([id, entry]) => live.get(id) ?? entry);
  }

  function updateFavorite(button: HTMLButtonElement, entry: PlazaCatalogEntry) {
    const selected = favorites.has(favoriteId(entry));
    button.textContent = selected ? '取消收藏' : '收藏';
    button.setAttribute('aria-label', `${button.textContent}「${entry.name}」`);
    button.setAttribute('aria-pressed', String(selected));
  }

  function toggleFavorite(button: HTMLButtonElement, entry: PlazaCatalogEntry) {
    const id = favoriteId(entry);
    const selected = favorites.has(id);
    const updated = new Map(favorites);
    if (selected) updated.delete(id);
    else updated.set(id, entry);
    try {
      // The list only needs the display metadata and cached thumbnail key when offline.
      const saved = [...updated.values()].map(({ raw: _raw, ...metadata }) => metadata);
      localStorage.setItem(favoritesKey, JSON.stringify(saved));
    } catch {
      copyStatus.textContent = '收藏保存失败，请重试。';
      return;
    }
    if (selected) favorites.delete(id);
    else favorites.set(id, entry);
    copyStatus.textContent = selected ? '已取消收藏' : '已收藏';
    if (kind === 'favorites') {
      const rowIndex = button.closest('tr')!.rowIndex - 1;
      render();
      const buttons = table.tBodies[0].querySelectorAll<HTMLButtonElement>('.plaza-catalog-favorite');
      (buttons[Math.min(rowIndex, buttons.length - 1)] ?? results).focus();
    } else updateFavorite(button, entry);
  }

  function createRow(entry: PlazaCatalogEntry, images: Map<Element, PlazaCatalogEntry>) {
    const { name, codes } = entry;
    const row = document.createElement('tr');
    row.insertCell().textContent = name;
    const codeCell = row.insertCell();
    const codeButtons = document.createElement('div');
    codeButtons.className = 'plaza-catalog-codes';
    for (const code of codes) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = code;
      button.setAttribute('aria-label', `复制「${name}」的编码 ${code}`);
      button.onclick = async () => {
        const copied = await copyCode(dialog, button, code).catch(() => false);
        if (dialog.open && button.isConnected) {
          copyStatus.replaceChildren(document.createTextNode(copied ? `复制成功 · ${code}` : '复制失败，请重试。'));
        }
      };
      codeButtons.append(button);
    }
    codeCell.append(codeButtons);
    const preview = document.createElement('div');
    preview.className = 'plaza-catalog-preview';
    preview.textContent = '加载中…';
    row.insertCell().append(preview);
    images.set(preview, entry);
    const usage = row.insertCell();
    usage.className = 'plaza-catalog-usage';
    usage.textContent = entry.usage === null ? '—' : countFormat.format(entry.usage);
    if (entry.usage === null) usage.title = '广场暂无公开使用量';
    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = 'plaza-catalog-favorite';
    updateFavorite(favorite, entry);
    favorite.onclick = () => toggleFavorite(favorite, entry);
    row.insertCell().append(favorite);
    return row;
  }

  function render() {
    stopPreviews();
    const category = kind === 'favorites' ? 'all' : selectedCategory[kind];
    const list = kind === 'favorites' ? favoriteRows() : entries.get(kind) ?? [];
    const current = plazaCatalogPage(list, category, search.value, sort.value as PlazaCatalogSort, page);
    const { rows, pageCount, count } = current;
    page = current.page;
    const isLoading = kind !== 'favorites' && loading.has(kind) && !entries.has(kind);
    const failed = kind !== 'favorites' && errors.has(kind) && !entries.has(kind);
    results.scrollTop = 0;
    empty.hidden = rows.length > 0;
    table.hidden = !empty.hidden;
    retry.hidden = !failed;
    pagination.hidden = !count;
    previous.disabled = page <= 1;
    next.disabled = page >= pageCount;
    pageLabel.textContent = `第 ${page} / ${pageCount} 页 · 共 ${count} 条`;
    loadStatus.textContent = isLoading ? '正在加载广场列表…'
      : failed ? '暂时无法加载广场列表。'
        : kind === 'favorites' && !list.length ? '还没有收藏。'
          : search.value.trim() ? '没有找到匹配的名称。' : '此分类暂无内容。';
    const images = new Map<Element, PlazaCatalogEntry>();
    table.tBodies[0].replaceChildren(...rows.map(entry => createRow(entry, images)));
    if (!dialog.open || !images.size) return;
    previews = new AbortController();
    const signal = previews.signal;
    observer = new IntersectionObserver((changes, view) => {
      for (const { target, isIntersecting } of changes) {
        if (!isIntersecting || signal.aborted) continue;
        view.unobserve(target);
        const entry = images.get(target)!;
        void renderCatalogPreview(target as HTMLElement, entry, signal).catch(() => {
          if (!signal.aborted) target.textContent = '暂无图例';
        });
      }
    }, { root: results, rootMargin: '56px 0px' });
    for (const target of images.keys()) observer.observe(target);
  }

  async function load(nextKind: PlazaCatalogKind, refresh = false) {
    if (!dialog.open || (!refresh && entries.has(nextKind)) || loading.has(nextKind)) return;
    loading.add(nextKind);
    errors.delete(nextKind);
    if (kind === nextKind && !entries.has(nextKind)) render();
    try {
      entries.set(nextKind, await loadPlazaCatalog(nextKind));
    } catch {
      errors.add(nextKind);
    } finally {
      loading.delete(nextKind);
      if (dialog.open && (nextKind === kind || (kind === 'favorites' && favorites.size))) render();
    }
  }

  function loadCurrent(refresh = false) {
    if (kind !== 'favorites') void load(kind, refresh);
    else for (const source of new Set([...favorites.values()].map(entry => entry.kind))) void load(source, refresh);
  }

  function resetPage() {
    page = 1;
    copyStatus.textContent = '';
    render();
  }

  bindTabs(kindNav, kindPanel, kinds, kind, selected => {
    kind = selected;
    categoryNav.hidden = selected === 'favorites';
    if (selected === 'favorites') {
      results.removeAttribute('aria-labelledby');
      results.removeAttribute('role');
      resetPage();
    } else {
      results.setAttribute('role', 'tabpanel');
      bindTabs(categoryNav, results, categories[selected], selectedCategory[selected], category => {
        selectedCategory[selected] = category;
        resetPage();
      });
    }
    loadCurrent();
  });
  open.onclick = () => {
    copyStatus.textContent = '';
    dialog.showModal();
    render();
    kindNav.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
    loadCurrent(true);
  };
  retry.onclick = () => loadCurrent();
  search.oninput = resetPage;
  sort.onchange = resetPage;
  previous.onclick = () => { page--; render(); };
  next.onclick = () => { page++; render(); };
  dialog.addEventListener('close', () => {
    if (!dialog.open) stopPreviews();
  });
}
