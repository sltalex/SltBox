import seeds from './plazaSeedSkins.json' with { type: 'json' };
import { asRecord, plazaOrigin } from './plazaAppearance';
import { STANDALONE_ACCESSORY_CATALOG } from './plazaAccessoryCatalog';
import { accessoryShortCode } from './plazaAccessorySpec';

export type PlazaCatalogKind = 'skins' | 'accessories';
export type PlazaCatalogSort = 'default' | 'usage-desc' | 'usage-asc';

export interface PlazaCatalogEntry {
  kind: PlazaCatalogKind;
  id: string;
  name: string;
  code: string;
  codes: readonly string[];
  category: string;
  usage: number | null;
  previewVersion: string;
  raw?: Record<string, unknown>;
  builtinAccessoryId?: string;
}

// The plaza adds these bundled entries to the public API results in the browser.
const plazaSeedCodes = new Set(['KC-WITCH1', 'KC-RGD202', 'KC-ANGL88', 'KC-CHEF99']);

function usageCount(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

function previewVersion(raw: Record<string, unknown>) {
  // Ignore downloads, likes and other metadata when deciding whether to reuse an image.
  const source = JSON.stringify([
    raw.skin, raw.accessories, raw.customParts2D, raw.customParts3D, raw.sprite2d,
    raw.procedural3d, raw.glb3d, raw.accessory,
  ]);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16);
}

function skinEntry(raw: Record<string, unknown>, name: string, code: string): PlazaCatalogEntry | undefined {
  const match = /^KC(?:2D|3D)?-([A-Z0-9]{1,16})$/.exec(code);
  if (!match || raw.kind === 'accessory') return;
  const kind = raw.kind ?? 'parametric_cat';
  const parametric = kind === 'parametric_cat' || kind === 'kurocat_skin_package';
  const dimensions = Array.isArray(raw.dimensions) && raw.dimensions.length ? raw.dimensions : ['3d', '2d'];
  const codes = parametric
    ? ['3d', '2d'].filter(mode => dimensions.includes(mode)).map(mode => `KC${mode.toUpperCase()}-${match[1].slice(0, 10)}`)
    : [code];
  if (!codes.length) return;
  return {
    kind: 'skins', id: typeof raw.id === 'string' ? raw.id : code, name, code: codes[0], codes, raw,
    usage: usageCount(raw.adopts), previewVersion: previewVersion(raw),
    category: typeof raw.characterType === 'string' ? raw.characterType : parametric ? 'cat' : 'mascot',
  };
}

function accessoryEntry(raw: Record<string, unknown>, name: string, code: string): PlazaCatalogEntry | undefined {
  const slot = asRecord(raw.accessory)?.slot;
  if (!accessoryShortCode.test(code) || (slot !== 'headTop' && slot !== 'face' && slot !== 'neck')) return;
  return {
    kind: 'accessories', id: typeof raw.id === 'string' ? raw.id : code, name, code, codes: [code],
    raw, category: slot, usage: usageCount(raw.adopts), previewVersion: previewVersion(raw),
  };
}

const pageSize = 4;

export function plazaCatalogPage(
  entries: readonly PlazaCatalogEntry[], category: string, query: string, sort: PlazaCatalogSort, requestedPage: number,
) {
  const term = query.trim().normalize('NFKC').toLocaleLowerCase();
  const matches = entries.filter(entry =>
    (category === 'all' || entry.category === category) &&
    (!term || entry.name.normalize('NFKC').toLocaleLowerCase().includes(term)),
  );
  if (sort !== 'default') {
    matches.sort((left, right) => {
      if (left.usage === null) return right.usage === null ? 0 : 1;
      if (right.usage === null) return -1;
      return sort === 'usage-desc' ? right.usage - left.usage : left.usage - right.usage;
    });
  }
  const pageCount = Math.ceil(matches.length / pageSize);
  const page = Math.max(1, Math.min(requestedPage, pageCount));
  const first = (page - 1) * pageSize;
  return { rows: matches.slice(first, first + pageSize), page, pageCount, count: matches.length };
}

export async function loadPlazaCatalog(kind: PlazaCatalogKind): Promise<readonly PlazaCatalogEntry[]> {
  const response = await fetch(`${plazaOrigin}/api/v1/${kind}?pageSize=10000&sort=featured`, {
    credentials: 'omit', redirect: 'error', cache: 'no-cache', signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('无法读取广场列表');
  const data = asRecord(await response.json());
  if (!data || data.ok !== true || !Array.isArray(data.items)) throw new Error('广场列表格式无效');

  const entries = new Map<string, PlazaCatalogEntry>();
  for (const value of data.items) {
    const raw = asRecord(value);
    if (!raw || (raw.status && raw.status !== 'published') ||
        typeof raw.title !== 'string' || typeof raw.shortCode !== 'string') continue;
    const name = raw.title.trim();
    const code = raw.shortCode.trim();
    if (!name) continue;
    const entry = kind === 'skins' ? skinEntry(raw, name, code) : accessoryEntry(raw, name, code);
    if (entry) entries.set(entry.code, entry);
  }

  if (kind === 'skins') {
    for (const seed of seeds) {
      if (!plazaSeedCodes.has(seed.shortCode)) continue;
      const entry = skinEntry(seed, seed.title, seed.shortCode);
      if (entry && !entries.has(entry.code)) entries.set(entry.code, entry);
    }
  } else {
    const builtinUsage = asRecord(data.builtinAdopts);
    for (const [code, item] of Object.entries(STANDALONE_ACCESSORY_CATALOG)) {
      if (!entries.has(code)) {
        entries.set(code, {
          kind, id: item.accessoryId, code, codes: [code], name: item.name, category: item.slot,
          usage: usageCount(builtinUsage?.[item.accessoryId]), previewVersion: 'builtin', builtinAccessoryId: item.accessoryId,
        });
      }
    }
  }
  return [...entries.values()];
}
