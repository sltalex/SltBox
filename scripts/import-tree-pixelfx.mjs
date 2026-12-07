// Usage: node scripts/import-tree-pixelfx.mjs <checkout of the pinned PixelFX revision>
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

const revision = '5294518ce7c72e48b6100a744596e0acf57f2826';
const source = path.resolve(process.argv[2] || '');
if (!process.argv[2] || execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding:'utf8'}).trim() !== revision)
  throw new Error(`Provide a PixelFX checkout at ${revision}`);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'src/DeskBox/Assets/Tree/PixelFX');
// Work on an isolated source copy so existing consumers of the pinned checkout stay unchanged.
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'deskbox-tree-pixelfx-'));
fs.cpSync(path.join(source,'src'),path.join(staging,'src'),{recursive:true});
fs.cpSync(path.join(source,'tools'),path.join(staging,'tools'),{recursive:true});
fs.copyFileSync(path.join(source,'package.json'),path.join(staging,'package.json'));
function adapt(file, before, after) {
  const target=path.join(staging,'src/fx/weather',file+'.js');
  const code=fs.readFileSync(target,'utf8');
  if(!code.includes(before))throw new Error(`PixelFX adapter no longer matches ${file}`);
  fs.writeFileSync(target,code.replace(before,after));
}
// The gallery adds full rectangular dusk backdrops inside these effects. Keep particles and beams;
// let DeskBox's own tree/grass show through instead of importing those demonstration sky washes.
for(const name of ['falling-leaves','cherry-blossoms','fireflies']) {
  const file=path.join(staging,'src/fx/weather',name+'.js');
  let code=fs.readFileSync(file,'utf8');
  const begin=code.indexOf('  rows(p, meta, -170, 9,');
  const end=code.indexOf('\n  });',begin);
  if(begin<0 || end<0)throw new Error(`Missing ${name} backdrop`);
  code=code.slice(0,begin)+code.slice(end+6);
  fs.writeFileSync(file,code);
}
adapt('god-rays','R.a.fill(air);','R.a.fill(0);');
adapt('god-rays','R.c.fill(C[0]);','R.c.fill(0);');
adapt('storm','  veil(p, t, S, C, V, f);','  // DeskBox supplies the sky behind the storm.');
const { loadEffect, renderFrames, spriteSheet } = await import(pathToFileURL(path.join(staging, 'tools/lib/fxlib.mjs')));
const { encodePNG } = await import(pathToFileURL(path.join(staging, 'tools/lib/png.mjs')));
const ids = ['weather/fireflies', 'weather/shooting-stars',
  'weather/god-rays', 'weather/falling-leaves', 'weather/cherry-blossoms', 'weather/storm', 'weather/snow',
  'holy/feather-burst', 'spawn/coin-drop', 'critters/frog', 'critters/ghost', 'critters/butterfly'];
fs.mkdirSync(output, {recursive:true});
const effects = {};
for (const id of ids) {
  const fx = await loadEffect(id);
  // Bake only the effect, at 15 fps for the small desktop tile. Simulation still substeps at 120 Hz.
  const rendered = renderFrames(fx, {fps:15, seed:fx.meta.options.seed ?? 1, actor:false, bg:'none'});
  const name = id.replace('/', '-');
  const sheet = spriteSheet(fx, rendered, name);
  // Copy straight RGBA pixels directly: the upstream preview canvas paste premultiplies RGB.
  const cols=sheet.json.meta.pixelfx.columns, rows=Math.ceil(rendered.n/cols);
  const width=cols*rendered.w, height=rows*rendered.h;
  const pixels=new Uint8ClampedArray(width*height*4);
  rendered.frames.forEach((frame,index)=>{
    for(let y=0;y<rendered.h;y++) {
      const start=((Math.floor(index/cols)*rendered.h+y)*width+(index%cols)*rendered.w)*4;
      pixels.set(frame.clear.subarray(y*rendered.w*4,(y+1)*rendered.w*4),start);
    }
  });
  const png=encodePNG(width,height,pixels);
  fs.writeFileSync(path.join(output, `${name}.png`), png);
  effects[id] = {file:`${name}.png`, width:rendered.w, height:rendered.h,
    columns:sheet.json.meta.pixelfx.columns, frames:rendered.n, fps:rendered.fps,
    duration:fx.meta.duration, loop:fx.meta.loop, origin:fx.meta.origin};
  console.log(`${id}: ${rendered.n} frames, ${png.length} bytes`);
}
fs.writeFileSync(path.join(output,'catalog.json'), JSON.stringify({revision,effects},null,2)+'\n');
for (const file of ['LICENSE','NOTICE.md']) fs.copyFileSync(path.join(source,file),path.join(output,file));
fs.writeFileSync(path.join(output,'UPSTREAM.md'), `# PixelFX tree effects\n\nSource: https://github.com/patch-gg/pixelfx/tree/${revision}\n\n12 RGBA atlases sampled at 15 fps, without preview backgrounds or actors. DeskBox removes the full-sky dusk wash from falling-leaves, cherry-blossoms and fireflies, the base dark air from god-rays, and the storm veil; all particle/motion code is retained. Atlas pixels are copied as straight RGBA.\nRegenerate with: node scripts/import-tree-pixelfx.mjs <pinned upstream checkout>\n\nCode and effects are MIT; see LICENSE and NOTICE.md. No gallery fonts are included.\n`);
