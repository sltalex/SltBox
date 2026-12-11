import './appearance-settings.css';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { BUILTIN_WEB_CATS } from '../vendor/kurocat/src/builtinCats';
import { resolveFurPalette3D } from '../vendor/kurocat/src/furShader3d';
import schema from '../appearance-schema.json';
import { KuroCat } from './pet/kuroCat';
import { plushFurDefaults, resolveAppearance } from './pet/kuroAppearance';
import { createAppearanceDraft, editAppearanceDraft, copyAppearanceDraft, updateAppearanceDraft } from './appearanceDraft';
import { importPlazaAppearance, maxPlazaPackageBytes } from './plazaImport';
import { accessorySlots, equipPlazaAccessory, importPlazaAccessory, isAccessoryCode, removePlazaAccessory } from './plazaAccessory';
import { bindPlazaCatalog } from './plazaCatalogDialog';
import { getWardrobeItems, removeWardrobeItem, restoreWardrobe, saveWardrobeItem, slotNames } from './accessoryWardrobe';
import { exportAppearancePng } from './appearanceCapture';
import { defaultSettings } from './defaults';
import type { AppSettings, CustomCat } from './types';
import { onRuntime, performPetAction, togglePause } from './runtimeBridge';
import { runtimePaused, type PetEmotion } from './runtimePolicy';

const native = '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const presets = BUILTIN_WEB_CATS.filter(p => p.id !== 'dafeiyu');
let settings: AppSettings = { ...defaultSettings, renderMode: '3d' };
let cats: CustomCat[] = [];
let draft: CustomCat;
let baseline = '';
let preview: KuroCat | undefined;
let busy = false;
let importedDraft = false;
let deleting = '';
let queue = Promise.resolve();
const labels: Record<string, string> = {furColor:'主毛色',stripeColor:'条纹 / 副色',maskColor:'面罩 / 色块',calicoPatchColor:'三花深色',bellyBibColor:'胸口',pawColor:'爪子',eyeColorTop:'左眼',rightEyeColorTop:'右眼',earInnerColor:'耳朵内侧',noseColor:'鼻子',pattern:'花纹',faceShape:'脸型',earShape:'耳形',pupilShape:'瞳孔',mouthShape:'嘴型',headWidth:'脸部宽度',bodyChubbiness:'圆润程度',earScale:'耳朵大小',eyeScale:'眼睛大小',collar:'项圈',headphones:'佩戴耳机',character:'桌面角色（奶蛙仅支持 3D）',eyeCatchlightStyle:'眼睛高光',tailStyle:'尾巴样式'};
const furLabels = {
  plushFurAmount: '绒毛强度',
  plushFurRadius: '绒毛厚度',
  plushFurSilver: '银色光泽',
  plushFurGhost: '暗纹强度',
  plushFurBelly: '胸腹霜色',
  plushFurToeColor: '爪尖颜色',
};
const names: Record<string,string> = {solid:'纯色',bicolor:'双色',tuxedo:'奶牛 / 燕尾服',tabby:'虎斑',calico:'三花',siamese:'重点色',round:'圆形',square:'方脸',wide:'宽形',fox:'小狐狸',oval:'椭圆',cat:'猫耳',tall:'高耳',small:'小耳',folded:'折耳',floppy:'垂耳',slit:'竖瞳',dot:'小圆点',star:'星星',w:'猫咪嘴',smile:'微笑',flat:'平嘴',open:'张嘴',blep:'吐舌头',none:'不佩戴 / 隐藏',red:'珊瑚红',blue:'晴空蓝',pink:'樱花粉',green:'薄荷绿'};
const appearanceNames: Record<string, Record<string,string>> = {
  character: { cat: '猫咪', naiwa: '奶蛙' },
  faceShape: { yuumi: '布偶脸（脸颊尖毛、颈部围毛）' },
  eyeCatchlightStyle: { auto: '沿用皮肤', none: '无高光', single: '单点', double: '双点', star: '星形' },
  tailStyle: { classic: '沿用皮肤', plume: '蓬松' },
};
function status(text: string) { $('status').textContent = text; }
function dirty() { return importedDraft || JSON.stringify(draft) !== baseline; }
function option(value: string, label: string) { const o=document.createElement('option');o.value=value;o.textContent=label;return o; }
function currentPreset() { return presets.find(p=>p.id===draft?.kuro?.preset) ?? presets[0]; }
function controlsEnabled() {
  document.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLButtonElement>('#catName,[data-appearance],[data-setting],#modes button,#brush,#brushSize,#undo,#clearSpots').forEach(input=>input.disabled=busy);
  $('paint').style.pointerEvents=busy?'none':'';
  for(const id of ['save','saveCopy','addCat','deleteCat','catList','revert','resetFur','resetFurToe']) ($<HTMLButtonElement>(id)).disabled=busy;
  $<HTMLButtonElement>('addCat').disabled=busy || cats.length>=16;
  for (const id of ['togglePlazaImport', 'openPlazaCatalog', 'readPlaza', 'plazaInput', 'plazaFile', 'openAccessoryWardrobe', 'copyAppearancePng', 'saveAppearancePng']) {
    $<HTMLButtonElement | HTMLTextAreaElement | HTMLInputElement>(id).disabled = busy;
  }
  document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#plazaAccessories input, #plazaAccessories button')
    .forEach(control => control.disabled = busy);
  $<HTMLButtonElement>('saveCopy').disabled=busy || cats.length>=16;
  $<HTMLButtonElement>('save').disabled=busy || (!cats.some(c=>c.id===draft.id) && cats.length>=16);
  $<HTMLButtonElement>('deleteCat').disabled=busy || !cats.some(c=>c.id===draft.id);
}
function collection() {
  const list=$<HTMLSelectElement>('catList');list.replaceChildren();
  for(const cat of cats) list.add(option(cat.id,cat.name+(settings.coat===cat.id?' · 正在使用':'')));
  if(!cats.some(c=>c.id===draft.id))list.add(option(draft.id,draft.name+' · 未保存'));
  list.value=draft.id;controlsEnabled();
}
function renderPreview() {
  const sample={...settings,coat:draft.id,purrPet:false,purrSleep:false,privacyMode:false,idleActions:false};
  if(preview)preview.configure(sample,[draft]);else preview=new KuroCat($('scene'),sample,[draft]);
  $('previewName').textContent=draft.name || '小猫预览';
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===(settings.renderMode??'3d'))));
  drawPaint();
  renderPlazaAccessories();
  syncFurToe();
}
function syncFurToe() {
  const input = document.querySelector<HTMLInputElement>('[data-appearance="plushFurToeColor"]');
  if (!input) return;
  const color = draft.kuro?.plushFurToeColor;
  input.value = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)
    ? color : resolveFurPalette3D(resolveAppearance(draft.id, [draft]).skin, '3d').toe;
  document.querySelector<HTMLElement>('[data-output="plushFurToeColor"]')!.textContent = color ? input.value : '跟随皮肤';
}
function renderPlazaAccessories() {
  const panel = $('plazaAccessories');
  panel.replaceChildren();
  const loadout = draft.plaza?.accessories;
  if (!loadout) return;
  const names = slotNames;
  for (const slot of accessorySlots) {
    const community = slot !== 'headset' && loadout.communitySlotAccessories?.[slot];
    if (!loadout[slot] && !community && !loadout.customSlotAccessories?.[slot]) continue;
    const row = document.createElement('fieldset');
    row.className = 'plaza-accessory';
    const title = document.createElement('legend');
    const accessoryName = community ? community.name : loadout.customSlotAccessories?.[slot]?.name;
    title.textContent = names[slot] + (accessoryName ? ' · ' + accessoryName : '');
    row.append(title);
    for (const [key, caption, min, max, initial] of [
      ['x', '水平位置', -2, 2, 0],
      ['y', '垂直位置', -2, 2, 0],
      ['scale', '大小', .2, 3, 1],
    ] as const) {
      const label = document.createElement('label');
      label.textContent = caption;
      const input = document.createElement('input');
      input.type = 'number';
      input.min = String(min);
      input.max = String(max);
      input.step = '.05';
      input.value = String(loadout.transforms?.[slot]?.[key] ?? initial);
      input.disabled = busy;
      input.onchange = () => {
        const transform = ((loadout.transforms ??= {})[slot] ??= { x: 0, y: 0, scale: 1 });
        const value = input.valueAsNumber;
        transform[key] = Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : initial;
        changed();
      };
      label.append(input);
      row.append(label);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '取下';
    remove.setAttribute('aria-label', '取下' + names[slot]);
    remove.disabled = busy;
    remove.onclick = () => {
      removePlazaAccessory(draft, slot);
      changed();
    };
    row.append(remove);
    panel.append(row);
  }
}
function changed() { deleting='';$('deleteCat').textContent='删除';renderPreview();status('外观有未保存的修改'); }
function effective() {return resolveAppearance(draft.id,[draft]).skin as unknown as Record<string,string|number|boolean>;}
function setDraft(cat: CustomCat) {
  importedDraft = false;
  draft=editAppearanceDraft(cat);baseline=JSON.stringify(draft);deleting='';$('deleteCat').textContent='删除';
  $<HTMLInputElement>('catName').value=draft.name;collection();syncAppearance();renderPreview();
}
function syncAppearance() {
  const skin=effective();
  document.querySelectorAll<HTMLInputElement|HTMLSelectElement>('[data-appearance]').forEach(input=>{
    const key=input.dataset.appearance!;
    if(key==='plushFurToeColor')return;
    const v=draft.kuro?.[key] ?? plushFurDefaults[key as keyof typeof plushFurDefaults] ?? skin[key];
    if(input instanceof HTMLInputElement && input.type==='checkbox')input.checked=v===true;
    else if(input instanceof HTMLInputElement && input.type==='color')input.value=typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)?v:(key==='rightEyeColorTop'?String(skin.eyeColorTop):key==='noseColor'?'#ee8e9e':'#d0a1a7');
    else input.value=String(v ?? (input instanceof HTMLSelectElement ? input.options[0]?.value : 1));
    const output=document.querySelector(`[data-output="${key}"]`);if(output)output.textContent=input.value;
  });
  syncFurToe();
}
function buildAppearance() {
  for(const [key,rule] of Object.entries(schema)) {
    const furLabel = furLabels[key as keyof typeof furLabels];
    const caption = furLabel ?? labels[key];
    if(!caption)continue;
    const label=document.createElement('label'); const input=document.createElement(rule.kind==='enum'?'select':'input') as HTMLInputElement|HTMLSelectElement;
    input.dataset.appearance=key;
    if(rule.kind==='color') {
      label.className='color-field';(input as HTMLInputElement).type='color';const span=document.createElement('span');span.textContent=caption;const hex=document.createElement('small');hex.dataset.output=key;span.append(hex);label.append(input,span);$(furLabel?'furColor':'colors').append(label);
    } else if(rule.kind==='enum') {
      label.textContent=labels[key];for(const value of (rule as {values:string[]}).values)(input as HTMLSelectElement).add(option(value,appearanceNames[key]?.[value]??names[value]??value));label.append(input);$(key==='pattern'?'patterns':key==='collar'?'accessories':'shapes').append(label);
    } else if(rule.kind==='number') {
      label.className='range-row';const span=document.createElement('span');span.textContent=caption;const out=document.createElement('output');out.dataset.output=key;span.append(out);const range=input as HTMLInputElement;range.type='range';range.min=String((rule as {min:number}).min);range.max=String((rule as {max:number}).max);range.step=key==='plushFurRadius'?'.001':'.01';label.append(span,input);$(furLabel?'furRanges':'sizes').append(label);
    } else { label.className='check';(input as HTMLInputElement).type='checkbox';label.append(input,document.createTextNode(labels[key]));$('accessories').append(label); }
    input.addEventListener('input',()=>{
      updateAppearanceDraft(draft,key,rule.kind==='bool'?(input as HTMLInputElement).checked:rule.kind==='number'?Number(input.value):input.value);
      const out=document.querySelector(`[data-output="${key}"]`);if(out)out.textContent=input.value;changed();
    });
  }
  $('resetFurToe').onclick = () => { delete draft.kuro!.plushFurToeColor; changed(); };
  $('resetFur').onclick = () => {
    for (const key of Object.keys(furLabels)) delete draft.kuro![key];
    syncAppearance();
    changed();
  };
}
function patchSettings(patch: Partial<AppSettings>) {
  if(busy)return Promise.resolve();
  settings={...settings,...patch};syncDesktop();renderPreview();
  queue=queue.then(async()=>{
    if(native) { const result=await invoke<AppSettings>('update_settings',{patch:{...settings,...patch}}); settings={...result,...settings}; }
    else localStorage.setItem('sevenpaws-panel-settings',JSON.stringify(settings));
  }).catch(error=>status('设置保存失败：'+String(error)));
  return queue;
}
function buildDesktop() {
  const actions=document.createElement('div');actions.className='interaction-actions';
  for(const [emotion,title] of [['happy','开心'],['angry','生气'],['boop','点鼻子'],['chin','挠下巴'],['dizzy','晕乎乎'],['sleep','睡觉'],['wake','叫醒'],['callName','叫名字']] as const) {
    const button=document.createElement('button');button.textContent=title;button.dataset.emotion=emotion;
    button.onclick=()=>void (native?performPetAction(emotion):Promise.resolve(preview?.performLocal(emotion as PetEmotion))).then(()=>status('已播放互动动作')).catch(error=>status(String(error)));
    actions.append(button);
  }
  $('interactionActions').append(actions);
  $('pausePet').onclick=()=>void togglePause().catch(error=>status(String(error)));
  const unsubscribe=onRuntime(current=>{
    $('pausePet').textContent=current.manual?'恢复小猫':'暂停小猫';
    $('runtimeStatus').textContent=[runtimePaused(current)?'已暂停':'正在陪伴', current.manual?'手动暂停':'',current.locked?'已锁屏':'',current.displaySleeping?'屏幕已关闭':'',current.suspended?'系统休眠':'',native&&!current.monitoring?'系统通知未就绪':'',settings.pauseHotkey!==false?(current.hotkeyAvailable?'Alt + Shift + P 可用':native?'暂停快捷键不可用或被占用':'预览不注册全局快捷键'):'暂停快捷键已关闭'].filter(Boolean).join(' · ');
    for(const button of actions.querySelectorAll('button'))button.disabled=runtimePaused(current);
    preview?.setInputEnabled(!runtimePaused(current));
  });
  window.addEventListener('beforeunload',unsubscribe,{once:true});
  for(const [key,title,min,max,step] of [['scale','桌面大小',.1,1.5,.05],['opacity','不透明度',.1,1,.05],['sleepMinutes','入睡等待（分钟，0 为关闭）',0,120,1]] as const) {
    const label=document.createElement('label');label.className='range-row';const span=document.createElement('span');span.textContent=title;const out=document.createElement('output');out.dataset.desktopOutput=key;span.append(out);
    const input=document.createElement('input');input.type='range';input.min=String(min);input.max=String(max);input.step=String(step);input.dataset.setting=key;input.oninput=()=>void patchSettings({[key]:Number(input.value)});label.append(span,input);$('desktopRanges').append(label);
  }
  const label=document.createElement('label');label.textContent='键盘布局';const select=document.createElement('select');select.dataset.setting='keyboardLayout';select.add(option('65','65 键'));select.add(option('87','87 键（TKL）'));select.add(option('98','98 键（紧凑）'));select.add(option('104','104 键'));select.onchange=()=>void patchSettings({keyboardLayout:select.value as AppSettings['keyboardLayout']});label.append(select);$('desktopSelects').append(label);
  const performanceLabel=document.createElement('label');performanceLabel.textContent='渲染帧率';const fps=document.createElement('select');fps.dataset.setting='frameRate';fps.add(option('auto','自动（多人共享预算）'));fps.add(option('30','省电 · 30 帧'));fps.add(option('60','流畅 · 60 帧'));fps.onchange=()=>void patchSettings({frameRate:fps.value as 'auto'|'30'|'60'});performanceLabel.append(fps);$('desktopSelects').append(performanceLabel);
  const mouseLabel=document.createElement('label');
  mouseLabel.textContent='3D 鼠标样式';
  const mouseStyle=document.createElement('select');
  mouseStyle.dataset.setting='mouseStyle';
  mouseStyle.add(option('classic','经典'));
  mouseStyle.add(option('critter','小老鼠'));
  mouseStyle.onchange=()=>void patchSettings({mouseStyle:mouseStyle.value==='critter'?'critter':'classic'});
  mouseLabel.append(mouseStyle);
  $('desktopSelects').append(mouseLabel);
  for(const [key,title] of [['alwaysOnTop','始终置顶'],['clickThroughLocked','锁定穿透（Alt 解锁）'],['pauseHotkey','Alt + Shift + P 暂停快捷键'],['privacyMode','隐私输入'],['leftMouse','鼠标在左侧'],['purrPet','抚摸声音'],['purrSleep','睡眠声音'],['idleActions','闲时动作'],['showKeyLabels','按键提示'],['reminderEnabled','定时提醒']] as const) {
    const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.dataset.setting=key;input.onchange=()=>void patchSettings({[key]:input.checked});label.append(input,document.createTextNode(title));$('desktopToggles').append(label);
  }
  for(const [key,title,type] of [['reminderText','提醒文字','text'],['reminderIntervalMinutes','提醒间隔（分钟）','number']] as const) {
    const label=document.createElement('label'),input=document.createElement('input');label.textContent=title;input.type=type;input.dataset.setting=key;if(type==='number'){input.min='1';input.max='1440';}else input.maxLength=200;
    input.onchange=()=>void patchSettings({[key]:type==='number'?Math.min(1440,Math.max(1,Number(input.value)||30)):input.value});label.append(input);$('desktopSelects').append(label);
  }
}
function syncDesktop() {
  document.querySelectorAll<HTMLInputElement|HTMLSelectElement>('[data-setting]').forEach(input=>{
    const key=input.dataset.setting as keyof AppSettings;
    if(input instanceof HTMLInputElement && input.type==='checkbox')input.checked=settings[key]===true;else input.value=String(settings[key]??defaultSettings[key]??'');
    const out=document.querySelector(`[data-desktop-output="${key}"]`);if(out)out.textContent=key==='sleepMinutes'?input.value:Math.round(Number(input.value)*100)+'%';
  });
}
async function save(copy=false) {
  if(busy)return;if(!draft.name.trim()){status('请填写外观名字。');return;}
  const editing=copy?copyAppearanceDraft(draft):structuredClone(draft);editing.name=editing.name.trim();
  if(!cats.some(c=>c.id===editing.id)&&cats.length>=16){status('最多保存 16 只我的猫。');return;}
  busy=true;controlsEnabled();
  try {
    await queue;
    const saved=native?await invoke<CustomCat>('save_custom_cat',{cat:editing,activate:true}):editing;
    if(native){cats=await invoke<CustomCat[]>('get_custom_cats');settings=await invoke<AppSettings>('get_settings');}
    else {cats=[...cats.filter(c=>c.id!==saved.id),saved];settings.coat=saved.id;localStorage.setItem('sevenpaws-panel-cats',JSON.stringify(cats));localStorage.setItem('sevenpaws-panel-settings',JSON.stringify(settings));}
    setDraft(saved);status('已保存并应用到桌面小猫');
  }catch(error){status('保存失败：'+String(error));}finally{busy=false;controlsEnabled();}
}
function drawPaint() {
  if(!draft)return;const canvas=$<HTMLCanvasElement>('paint'),ctx=canvas.getContext('2d')!;ctx.clearRect(0,0,288,180);const skin=effective();
  ctx.fillStyle=String(skin.furColor);ctx.beginPath();ctx.ellipse(144,94,110,72,0,0,Math.PI*2);ctx.fill();
  for(const spot of draft.spots.slice(0,16).filter(s=>s.part==='head')){ctx.save();ctx.globalAlpha=spot.opacity;ctx.fillStyle=spot.color;ctx.translate(34+spot.x*220,22+spot.y*144);ctx.rotate(spot.rotation*Math.PI/180);ctx.beginPath();ctx.ellipse(0,0,spot.rx*110,spot.ry*72,0,0,Math.PI*2);ctx.fill();ctx.restore();}
  for(const [x,key] of [[103,'eyeColorTop'],[185,'rightEyeColorTop']] as const){ctx.fillStyle=String(skin[key]??skin.eyeColorTop);ctx.beginPath();ctx.ellipse(x,84,12,18,0,0,Math.PI*2);ctx.fill();}
  $('spotCount').textContent=`${draft.spots.length} 笔`;
}
function bindPlazaImport() {
  const panel = $<HTMLFormElement>('plazaImport');
  const toggle = $<HTMLButtonElement>('togglePlazaImport');
  const input = $<HTMLTextAreaElement>('plazaInput');
  const file = $<HTMLInputElement>('plazaFile');
  const message = $('plazaMessage');
  const show = (visible: boolean) => {
    panel.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
  };
  toggle.onclick = () => {
    show(panel.hidden);
    if (!panel.hidden) input.focus();
  };
  file.onchange = async () => {
    const selected = file.files?.[0];
    file.value = '';
    if (!selected || busy) return;
    if (selected.size > maxPlazaPackageBytes) { message.textContent = '皮肤文件过大。'; return; }
    try {
      busy = true;
      controlsEnabled();
      input.value = await selected.text();
      message.textContent = '已读取文件，点击导入预览。';
    } catch {
      message.textContent = '无法读取这个皮肤文件。';
    } finally {
      busy = false;
      controlsEnabled();
    }
  };
  panel.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const accessory = isAccessoryCode(input.value);
    if (!accessory && cats.length >= 16) { message.textContent = '最多保存 16 只我的猫。'; return; }
    try {
      busy = true;
      controlsEnabled();
      message.textContent = accessory ? '正在读取饰品…' : '正在读取皮肤…';
      if (accessory) {
        if (!cats.some(cat => cat.id === draft.id) && cats.length >= 16) {
          message.textContent = '请先选择一只已保存的猫咪。';
          return;
        }
        const item = await importPlazaAccessory(input.value);
        const equipped = equipPlazaAccessory(draft, item);
        const offline = await saveWardrobeItem(item);
        draft = equipped;
        input.value = '';
        show(false);
        changed();
        const mode = settings.renderMode ?? '3d';
        const modeHint = item.dimensions.includes(mode) ? '' : `切换到 ${item.dimensions[0].toUpperCase()} 可查看效果。`;
        $('tab-extras').click();
        status(`已收入衣橱并预览「${item.name}」。${modeHint}${offline ? '' : '离线资源暂未缓存。'}点击「保存并使用」应用到桌面。`);
        return;
      }
      const {cat, omissions} = await importPlazaAppearance(input.value);
      if (cats.length >= 16) { message.textContent = '最多保存 16 只我的猫。'; return; }
      if (dirty() && !confirm('放弃当前未保存的外观修改，预览导入的新猫？')) {
        message.textContent = '已保留当前外观草稿。';
        return;
      }
      setDraft(cat);
      importedDraft = true;
      input.value = '';
      show(false);
      status(omissions.length
        ? `已导入预览。当前 Box 未收录${omissions.join('、')}，确认效果后保存为新猫。`
        : '已导入预览，点击「保存并使用」保存为新猫。');
    } catch (error) {
      message.textContent = error instanceof SyntaxError
        ? '无法解析皮肤内容，请确认导出码或 JSON 完整。'
        : error instanceof Error ? error.message : '无法导入皮肤。';
    } finally {
      busy = false;
      controlsEnabled();
    }
  };
}
function bindAccessoryWardrobe() {
  const dialog = $<HTMLDialogElement>('accessoryWardrobe');
  const list = $('accessoryWardrobeItems');
  const message = $('accessoryWardrobeStatus');
  const restore = $<HTMLButtonElement>('restoreWardrobe');
  let loading = false;
  const refresh = async () => {
    const items = await getWardrobeItems();
    list.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li');
      if (item.thumbnail) {
        const image = new Image(42, 42);
        image.src = item.thumbnail;
        image.alt = '';
        row.append(image);
      }
      const label = document.createElement('span');
      label.textContent = `${item.name} · ${slotNames[item.slot]}`;
      const wear = document.createElement('button');
      wear.textContent = '佩戴';
      wear.setAttribute('aria-label', '佩戴' + item.name);
      wear.onclick = () => {
        try {
          draft = equipPlazaAccessory(draft, item);
          changed();
          $('tab-extras').click();
          dialog.close();
          status(`已预览「${item.name}」，保存后应用到桌面。`);
        } catch (error) { message.textContent = String(error); }
      };
      const remove = document.createElement('button');
      remove.textContent = '移出衣橱';
      remove.setAttribute('aria-label', '移出衣橱：' + item.name);
      remove.onclick = async () => {
        remove.disabled = true;
        try { await removeWardrobeItem(item); await refresh(); }
        catch { message.textContent = '移出衣橱失败，请重试。'; remove.disabled = false; }
      };
      row.append(label, wear, remove);
      list.append(row);
    }
    $('accessoryWardrobeEmpty').hidden = items.length > 0;
  };
  $('openAccessoryWardrobe').onclick = () => {
    if (busy) return;
    message.textContent = '';
    dialog.showModal();
    void refresh().catch(() => { message.textContent = '无法读取衣橱，请重试。'; });
  };
  restore.onclick = async () => {
    if (loading) return;
    loading = true;
    restore.disabled = true;
    message.textContent = '正在读取已保存外观中的饰品…';
    try {
      const { saved, unavailable } = await restoreWardrobe([draft, ...cats]);
      await refresh();
      message.textContent = `已收入 ${saved} 件饰品。${unavailable ? `有 ${unavailable} 件资源需要联网重试。` : ''}`;
    } catch { message.textContent = '读取已有饰品失败，请重试。'; }
    finally { loading = false; restore.disabled = false; }
  };
}

function bind() {
  bindPlazaImport();
  bindPlazaCatalog();
  bindAccessoryWardrobe();
  const capture = async (copy: boolean) => {
    try {
      await exportAppearancePng(preview?.capturePoseDataUrl() ?? '', draft.name, copy);
      status(copy ? '已复制透明 PNG。' : '已开始保存透明 PNG。');
    } catch (error) { status(error instanceof Error ? error.message : '截图导出失败，请重试。'); }
  };
  $('copyAppearancePng').onclick = () => void capture(true);
  $('saveAppearancePng').onclick = () => void capture(false);
  $('save').onclick=()=>void save();$('saveCopy').onclick=()=>void save(true);
  $('addCat').onclick=()=>{if(dirty()&&!confirm('放弃当前未保存的修改，新增一只猫？'))return;setDraft(createAppearanceDraft(currentPreset()));status('新猫尚未保存');};
  $<HTMLSelectElement>('catList').onchange=()=>{const id=$<HTMLSelectElement>('catList').value;if(dirty()&&!confirm('放弃当前未保存的修改？')){$<HTMLSelectElement>('catList').value=draft.id;return;}const cat=cats.find(c=>c.id===id);if(cat){setDraft(cat);status('已载入外观');}};
  $('revert').onclick=()=>{setDraft(JSON.parse(baseline));status('已还原未保存的修改');};
  $<HTMLInputElement>('catName').oninput=()=>{draft.name=$<HTMLInputElement>('catName').value;changed();};
  $('deleteCat').onclick=async()=>{
    if(busy)return;if(deleting!==draft.id){deleting=draft.id;$('deleteCat').textContent='再次点击删除';status('再次点击删除此猫，操作不可撤销');return;}
    busy=true;controlsEnabled();try{if(native){await invoke('delete_custom_cat',{id:draft.id});cats=await invoke('get_custom_cats');settings=await invoke('get_settings');}else{cats=cats.filter(c=>c.id!==draft.id);if(settings.coat===draft.id)settings.coat='tuxedo';localStorage.setItem('sevenpaws-panel-cats',JSON.stringify(cats));localStorage.setItem('sevenpaws-panel-settings',JSON.stringify(settings));}setDraft(cats.find(c=>c.id===settings.coat)??cats[0]??createAppearanceDraft(currentPreset()));status('已删除');}catch(error){status(String(error));}finally{busy=false;controlsEnabled();}
  };
  const close=async()=>{if(busy)return;if(dirty()&&!confirm('有未保存的外观修改，确定关闭？'))return;await queue;if(native)await invoke('close_settings');else status('预览模式：请关闭此标签页');};
  $('closeBtn').onclick=()=>void close();window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!document.querySelector('dialog[open]'))void close();});
  $('socialBtn').onclick=()=>{if(native)void invoke('open_social');};
  $('resetPos').onclick=()=>{if(native)void invoke('reset_position').catch(error=>status(String(error)));};
  $('titlebar').onpointerdown=e=>{if(native&&e.button===0&&!(e.target as HTMLElement).closest('button'))void getCurrentWindow().startDragging();};
  document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(b=>b.onclick=()=>void patchSettings({renderMode:b.dataset.mode as '2d'|'3d'}));
  document.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach(b=>b.onclick=()=>{
    for(const el of document.querySelectorAll<HTMLButtonElement>('[data-tab]'))el.setAttribute('aria-selected',String(el===b));
    for(const el of document.querySelectorAll<HTMLElement>('.pages > [role=tabpanel]'))el.hidden=el.id!==b.dataset.tab;
  });
  const paint=$<HTMLCanvasElement>('paint');let last=0;
  const stroke=(e:PointerEvent)=>{if(!(e.buttons&1)||performance.now()-last<70)return;const r=paint.getBoundingClientRect();const x=((e.clientX-r.left)*288/r.width-144)/110,y=((e.clientY-r.top)*180/r.height-94)/72;if(x*x+y*y>1)return;if(draft.spots.length>=16){status('已到 16 笔显示上限；旧斑点完整保留。');return;}last=performance.now();const radius=Number($<HTMLInputElement>('brushSize').value);draft.spots.push({part:'head',x:(x+1)/2,y:(y+1)/2,rx:radius,ry:radius,rotation:0,opacity:1,color:$<HTMLInputElement>('brush').value});changed();};
  paint.onpointerdown=e=>{last=0;paint.setPointerCapture(e.pointerId);stroke(e);};paint.onpointermove=stroke;paint.onpointerup=e=>paint.releasePointerCapture(e.pointerId);
  $('undo').onclick=()=>{draft.spots.pop();changed();};$('clearSpots').onclick=()=>{draft.spots=[];changed();};
  window.addEventListener('beforeunload',()=>preview?.destroy());
}
async function boot() {
  if(native){[settings,cats]=await Promise.all([invoke<AppSettings>('get_settings'),invoke<CustomCat[]>('get_custom_cats')]);$('socialBtn').hidden=!(await invoke<boolean>('is_deskbox_managed'));}
  else {try{settings={...settings,...JSON.parse(localStorage.getItem('sevenpaws-panel-settings')??'{}')};cats=JSON.parse(localStorage.getItem('sevenpaws-panel-cats')??'[]');}catch{status('预览数据无法读取');}}
  buildAppearance();buildDesktop();setDraft(cats.find(c=>c.id===settings.coat)??createAppearanceDraft(presets.find(p=>p.id===settings.coat)??presets[0]));syncDesktop();bind();status(native?'修改外观后点击保存并使用':'浏览器预览 · 数据仅保存于此浏览器');
  if(native){await listen<AppSettings>('cat-settings',e=>{if(busy)return;settings=e.payload;syncDesktop();renderPreview();collection();});await listen<CustomCat[]>('cat-cats',e=>{cats=e.payload;if(!busy)collection();});}
}
void boot().catch(error=>status('面板加载失败：'+String(error)));
