import * as THREE from './three.module.min.js';

export function weatherChoices(condition, isDay, month) {
  if (condition === 'Snow') return [12, 1, 2].includes(month) ? ['weather/snow'] : [];
  if (['Drizzle', 'Rain', 'Thunderstorm'].includes(condition)) return ['weather/storm'];
  if (condition === 'Cloudy') return [];
  if (!isDay) return ['weather/fireflies', 'weather/shooting-stars'];
  if (condition === 'Clear' && month >= 3 && month <= 5) return ['weather/cherry-blossoms'];
  if (condition === 'Clear' && month >= 9 && month <= 11) return ['weather/falling-leaves'];
  return [];
}

// Atlas pixels share the tree camera; ground residents remain on the island while the view orbits.
export async function createTreePixelEffects(scene, camera, invalidate) {
  const response = await fetch('../PixelFX/catalog.json');
  if (!response.ok) throw new Error(`Tree PixelFX catalog: ${response.status}`);
  const { effects } = await response.json();
  const loader = new THREE.TextureLoader();
  const ambient = new Map(), bursts = [], pending = new Set();
  let choices = [], currentWeather = '', night = false, nextWeather = 0, nextButterfly = 8, now = 0, disposed = false;
  scene.add(camera);
  function remove(item) {
    if (!item) return;
    item.sprite.removeFromParent(); item.sprite.material.dispose(); item.texture.dispose();
  }
  function create(id, x, y, scale, screen = false) {
    const spec = effects[id];
    if (!spec || disposed) return null;
    const texture = loader.load(`../PixelFX/${spec.file}`, () => {
      pending.delete(texture);
      if (disposed) texture.dispose(); else invalidate();
    }, undefined, () => { pending.delete(texture); remove(item); invalidate(); });
    pending.add(texture);
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    texture.generateMipmaps = false; texture.colorSpace = THREE.SRGBColorSpace;
    const rows = Math.ceil(spec.frames / spec.columns);
    texture.repeat.set(1 / spec.columns, 1 / rows);
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false,
      depthTest: false, toneMapped: false });
    const sprite = new THREE.Sprite(material);
    sprite.center.set(spec.origin[0] / spec.width, 1 - spec.origin[1] / spec.height);
    sprite.scale.set(spec.width * scale, spec.height * scale, 1);
    sprite.renderOrder = screen ? 100 : 101;
    (screen ? camera : scene).add(sprite);
    if (screen) { sprite.center.set(.5,.5); sprite.position.set(0,0,-700); }
    else sprite.position.set(x, 260-y, 75);
    const item = {id, spec, texture, sprite, start:now, screen};
    draw(item); return item;
  }
  function set(key, id, x, y, scale, screen = false) {
    remove(ambient.get(key));
    const item = create(id,x,y,scale,screen);
    if (item) ambient.set(key,item); else ambient.delete(key);
  }
  function draw(item) {
    const {spec, texture, sprite} = item;
    const age = Math.max(0,now-item.start);
    const frame = spec.loop ? Math.floor(age*spec.fps)%spec.frames : Math.min(spec.frames-1,Math.floor(age*spec.fps));
    const rows = Math.ceil(spec.frames/spec.columns);
    texture.offset.set(frame%spec.columns/spec.columns, 1-(Math.floor(frame/spec.columns)+1)/rows);
    if(item.screen) {
      const height = camera.top - camera.bottom;
      const width = Math.max(camera.right - camera.left, spec.width * height / spec.height);
      sprite.scale.set(width, height, 1);
    }
  }
  function changeWeather() {
    if (!choices.length) {
      remove(ambient.get('weather'));
      ambient.delete('weather');
      currentWeather = '';
      return;
    }
    const other = choices.filter(id => id !== currentWeather);
    const available = other.length ? other : choices;
    currentWeather = available[Math.floor(Math.random()*available.length)];
    set('weather', currentWeather, 0,0,1,true);
    nextWeather = now+35+Math.random()*20;
  }
  function setWeather(condition, isDay, month) {
    const next = weatherChoices(condition,isDay,month);
    if(next.join() !== choices.join()) { choices=next; changeWeather(); }
    if(!ambient.has('frog')) set('frog','critters/frog',79,238,.68);
    if(night === !isDay) return;
    night=!isDay;
    if(night) set('ghost','critters/ghost',192,230,.55);
    else { remove(ambient.get('ghost')); ambient.delete('ghost'); }
  }
  function update(time) {
    now=time;
    if(choices.length>1 && now>=nextWeather) changeWeather();
    if(now>=nextButterfly) {
      set('butterfly','critters/butterfly',102+Math.random()*70,208,.65);
      nextButterfly=now+35+Math.random()*40;
    }
    const butterfly=ambient.get('butterfly');
    if(butterfly && now-butterfly.start>=9.6) { remove(butterfly); ambient.delete('butterfly'); }
    ambient.forEach(draw);
    for(let i=bursts.length-1;i>=0;i--) {
      if(now-bursts[i].start>=bursts[i].spec.duration) remove(bursts.splice(i,1)[0]);
      else draw(bursts[i]);
    }
  }
  function clearBursts() { bursts.splice(0).forEach(remove); }
  return {
    setWeather, update, clearBursts,
    play(id,x,y,scale=1) {
      if(!['holy/feather-burst','spawn/coin-drop'].includes(id)) return;
      if(bursts.length>=8) remove(bursts.shift());
      const item=create(id,x,y,scale); if(item)bursts.push(item);
      invalidate();
    },
    dispose() {
      disposed=true; clearBursts(); ambient.forEach(remove); ambient.clear();
      pending.forEach(texture=>texture.dispose()); pending.clear();
    }
  };
}
