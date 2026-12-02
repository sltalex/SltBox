interface Hsv { h: number; s: number; v: number }
const clamp = (value: number) => Math.max(0, Math.min(1, value));

function fromHex(hex: string, previous: Hsv): Hsv {
  const [r, g, b] = [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const v = Math.max(r, g, b), delta = v - Math.min(r, g, b);
  let h = previous.h;
  if (delta) {
    h = v === r ? (g - b) / delta : v === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: v ? delta / v : previous.s, v };
}

function toHex({ h, s, v }: Hsv): string {
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  const rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${rgb.map(value => Math.round((value + m) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** An inline picker avoids a native dialog closing the floating settings window. */
export function createColorPicker(host: HTMLElement, preview: (hex: string) => void, commit: (hex: string) => void) {
  host.innerHTML = `<div class="color-sv" role="slider" tabindex="0" aria-label="调色盘：左右调饱和度，上下调明度" aria-valuemin="0" aria-valuemax="100"><span class="color-cursor"></span></div>
    <label class="color-hue-label">色相<input class="color-hue" type="range" min="0" max="359" value="0" aria-label="色相" /></label>`;
  const plane = host.querySelector<HTMLDivElement>(".color-sv")!;
  const cursor = host.querySelector<HTMLSpanElement>(".color-cursor")!;
  const hue = host.querySelector<HTMLInputElement>(".color-hue")!;
  let hsv: Hsv = { h: 0, s: 1, v: 1 };
  let pointer: number | null = null;

  function render(notify = false) {
    const hex = toHex(hsv);
    plane.style.setProperty("--picker-hue", String(hsv.h));
    cursor.style.left = `${hsv.s * 100}%`;
    cursor.style.top = `${(1 - hsv.v) * 100}%`;
    cursor.style.background = hex;
    plane.setAttribute("aria-valuenow", String(Math.round(hsv.s * 100)));
    plane.setAttribute("aria-valuetext", `饱和度 ${Math.round(hsv.s * 100)}%，明度 ${Math.round(hsv.v * 100)}%，${hex}`);
    hue.value = String(Math.round(hsv.h));
    if (notify) preview(hex);
    return hex;
  }

  function move(event: PointerEvent) {
    const rect = plane.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    hsv.s = clamp((event.clientX - rect.left) / rect.width);
    hsv.v = clamp(1 - (event.clientY - rect.top) / rect.height);
    render(true);
  }
  plane.addEventListener("pointerdown", event => {
    if (pointer !== null || event.button !== 0) return;
    event.preventDefault();
    plane.focus({ preventScroll: true });
    pointer = event.pointerId;
    plane.setPointerCapture(pointer);
    move(event);
  });
  plane.addEventListener("pointermove", event => { if (pointer === event.pointerId) move(event); });
  function finish(event: PointerEvent) {
    if (pointer !== event.pointerId) return;
    stop();
    commit(render());
  }
  function stop() {
    const captured = pointer;
    pointer = null;
    if (captured !== null && plane.hasPointerCapture(captured)) plane.releasePointerCapture(captured);
  }
  plane.addEventListener("pointerup", finish);
  plane.addEventListener("pointercancel", finish);
  plane.addEventListener("lostpointercapture", finish);
  plane.addEventListener("keydown", event => {
    const step = event.shiftKey ? 0.1 : 0.01;
    if (event.key === "ArrowLeft") hsv.s = clamp(hsv.s - step);
    else if (event.key === "ArrowRight") hsv.s = clamp(hsv.s + step);
    else if (event.key === "ArrowUp") hsv.v = clamp(hsv.v + step);
    else if (event.key === "ArrowDown") hsv.v = clamp(hsv.v - step);
    else return;
    event.preventDefault();
    commit(render(true));
  });
  hue.addEventListener("input", () => { hsv.h = Number(hue.value); render(true); });
  hue.addEventListener("change", () => commit(render()));
  render();
  return {
    stop,
    setHex(hex: string) {
      if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
      hsv = fromHex(hex, hsv);
      render();
    },
  };
}
