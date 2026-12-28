// The drawing tools and pencil cursor are adapted from Dual Sketch by lvboy & 阿洋 (MIT).
export type Stroke = [color: number, width: number, path: number[]];
export const inkColors = ['#34363d', '#ef735f', '#ffba36', '#48a881', '#488dda', '#9970cc', '#9b5935', '#e873a6'];
export const inkNames = ['墨黑', '珊瑚红', '金黄', '草绿', '海蓝', '紫罗兰', '栗棕', '粉红'];
export const inkLimit = 6000;
export const strokeLimit = 240;
export const inkWidths = [4, 8, 15];

export function paintSegment(ctx: CanvasRenderingContext2D, stroke: Stroke, index: number) {
  const [color, width, points] = stroke;
  const x = ctx.canvas.width / 1000, y = ctx.canvas.height / 1000;
  const from = Math.max(0, index - 2);
  ctx.globalCompositeOperation = color < 0 ? 'destination-out' : 'source-over';
  ctx.strokeStyle = inkColors[color] ?? '#000';
  ctx.lineWidth = color < 0 ? 30 : inkWidths[width];
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(points[from] * x, points[from + 1] * y);
  ctx.lineTo(points[index] * x + .001, points[index + 1] * y);
  ctx.stroke();
}

export function drawInk(ctx: CanvasRenderingContext2D, stroke: Stroke) {
  for (let index = 0; index < stroke[2].length; index += 2) paintSegment(ctx, stroke, index);
}
