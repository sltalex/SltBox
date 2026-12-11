import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlazaCatalog, plazaCatalogPage, type PlazaCatalogEntry } from '../src/plazaCatalog.ts';

test('the skin catalog uses the codes shown in the trial dialog for each supported dimension', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, items: [
    { title: '双模式布偶', shortCode: 'KC-RAG123', kind: 'parametric_cat', characterType: 'cat', dimensions: ['2d', '3d'] },
    { title: '二维角色', shortCode: 'KC2D-CEL123', kind: 'sprite_2d', characterType: 'anime', dimensions: ['2d'] },
    { title: '未上架', shortCode: 'KC-HIDDEN', kind: 'parametric_cat', status: 'pending_review' },
  ] }));

  const rows = await loadPlazaCatalog('skins');
  assert.deepEqual(rows.slice(0, 2).map(({ name, codes, category }) => ({ name, codes, category })), [
    { name: '双模式布偶', codes: ['KC3D-RAG123', 'KC2D-RAG123'], category: 'cat' },
    { name: '二维角色', codes: ['KC2D-CEL123'], category: 'anime' },
  ]);
  assert.ok(rows.some(row => row.codes.includes('KC3D-WITCH1')));
  assert.ok(!rows.some(row => row.name === '未上架'));
  assert.equal(request.mock.calls[0].arguments[0], 'http://cat.2leaves.cn/api/v1/skins?pageSize=10000&sort=featured');
});

test('the accessories catalog includes both community entries and the built-in plaza cards', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, builtinAdopts: { 'witch-hat': 12 }, items: [
    { title: '社区领结', shortCode: 'KCA-BOW123', adopts: 251, accessory: { slot: 'neck' } },
    { title: '未知部位', shortCode: 'KCA-UNK123', accessory: { slot: 'unknown' } },
  ] }));

  const rows = await loadPlazaCatalog('accessories');
  const [community] = rows;
  assert.equal(community.name, '社区领结');
  assert.equal(community.category, 'neck');
  assert.equal(community.usage, 251);
  assert.deepEqual(community.codes, ['KCA-BOW123']);
  assert.equal(rows.find(row => row.builtinAccessoryId === 'witch-hat')?.usage, 12);
  assert.ok(!rows.some(row => row.code === 'KCA-UNK123'));
});

test('search filters the full category by name before sorting and paginating four rows', () => {
  const entries: PlazaCatalogEntry[] = [100, 15, null, 1000, 70, 8, 0].map((usage, index) => ({
    kind: 'skins', id: String(index), name: index === 0 ? '别的角色' : `布偶 CAT ${index}`,
    category: index === 1 ? 'animal' : 'cat', code: `KC-${index}`, codes: [`KC-${index}`], usage, previewVersion: '',
  }));
  const read = (sort: 'usage-desc' | 'usage-asc', page: number) => plazaCatalogPage(entries, 'cat', '布偶 ｃａｔ', sort, page);
  const first = read('usage-desc', 1);
  assert.equal(first.count, 5);
  assert.equal(first.pageCount, 2);
  assert.deepEqual(first.rows.map(row => row.usage), [1000, 70, 8, 0]);
  const last = read('usage-desc', 3);
  assert.equal(last.page, 2);
  assert.deepEqual(last.rows.map(row => row.usage), [null]);
  assert.deepEqual(read('usage-asc', 1).rows.map(row => row.usage), [0, 8, 70, 1000]);
  assert.equal(plazaCatalogPage(entries, 'all', 'KC-6', 'default', 1).count, 0);
});

test('download updates keep the same thumbnail revision and appearance updates refresh it', async t => {
  let adopts = 3;
  let furColor = '#123456';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ok: true, items: [
    { title: '布偶', shortCode: 'KC-RAG123', adopts, skin: { furColor } },
  ] }));
  const [first] = await loadPlazaCatalog('skins');
  adopts++;
  const [afterDownload] = await loadPlazaCatalog('skins');
  assert.equal(afterDownload.usage, 4);
  assert.equal(afterDownload.previewVersion, first.previewVersion);
  furColor = '#789abc';
  const [afterEdit] = await loadPlazaCatalog('skins');
  assert.notEqual(afterEdit.previewVersion, first.previewVersion);
});
