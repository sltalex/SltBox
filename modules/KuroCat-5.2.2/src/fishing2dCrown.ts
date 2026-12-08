/**
 * Shared pure-2D jeweled 1% Golden Crown artwork used by both:
 *  - KuroCatEngine (persistent 2D crown outside fishing on Cats & DaFeiYu)
 *  - DesktopFishingController2D (in-fishing 2D crown wear & showcase)
 * Zero Three.js / WebGL dependencies.
 */
export function drawGoldenCrown2D(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  tilt: number,
  phase: number,
  scale = 1,
): void {
  c.save();
  c.translate(x, y);
  c.rotate(tilt);
  c.scale(scale, scale);

  // Subtle warm aura shimmer
  const shimmer = 0.25 + 0.12 * Math.sin(phase * 2.4);
  const aura = c.createRadialGradient(0, -14, 4, 0, -14, 34);
  aura.addColorStop(0, `rgba(255, 224, 96, ${shimmer.toFixed(3)})`);
  aura.addColorStop(1, 'rgba(255, 210, 60, 0)');
  c.fillStyle = aura;
  c.beginPath();
  c.arc(0, -14, 34, 0, Math.PI * 2);
  c.fill();

  // Soft crimson velvet inner lining peeking inside the crown
  c.fillStyle = '#991b1b';
  c.beginPath();
  c.ellipse(0, -2, 22, 6.2, 0, 0, Math.PI * 2);
  c.fill();

  // Golden 5-peak crown silhouette
  const goldGrad = c.createLinearGradient(-24, -26, 24, 2);
  goldGrad.addColorStop(0, '#fde047');
  goldGrad.addColorStop(0.5, '#facc15');
  goldGrad.addColorStop(1, '#ca8a04');
  c.fillStyle = goldGrad;
  c.strokeStyle = '#713f12';
  c.lineWidth = 2.0;
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(-24, 2);
  c.lineTo(-27, -18);
  c.lineTo(-14, -10);
  c.lineTo(-11, -24);
  c.lineTo(-4, -13);
  c.lineTo(0, -29);
  c.lineTo(4, -13);
  c.lineTo(11, -24);
  c.lineTo(14, -10);
  c.lineTo(27, -18);
  c.lineTo(24, 2);
  c.quadraticCurveTo(0, 8, -24, 2);
  c.closePath();
  c.fill();
  c.stroke();

  // Embossed base rim
  c.fillStyle = '#fef08a';
  c.beginPath();
  c.moveTo(-19.4, -4.5);
  c.arcTo(22, -4.5, 22, 0.7, 2.6);
  c.arcTo(22, 0.7, -22, 0.7, 2.6);
  c.arcTo(-22, 0.7, -22, -4.5, 2.6);
  c.arcTo(-22, -4.5, 22, -4.5, 2.6);
  c.closePath();
  c.fill();
  c.strokeStyle = '#854d0e';
  c.lineWidth = 1.2;
  c.stroke();

  // Tip pearls
  const tips: Array<[number, number]> = [
    [-27, -19],
    [-11, -25.5],
    [0, -30.5],
    [11, -25.5],
    [27, -19],
  ];
  for (const [tx, ty] of tips) {
    c.fillStyle = '#fef9c3';
    c.strokeStyle = '#854d0e';
    c.lineWidth = 1.2;
    c.beginPath();
    c.arc(tx, ty, 3.0, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }

  // Ruby, Sapphire, and Emerald jewels along the band
  const jewels: Array<{ jx: number; jy: number; col: string; r: number }> = [
    { jx: 0, jy: -2, col: '#ef4444', r: 3.6 },
    { jx: -12.5, jy: -1.6, col: '#38bdf8', r: 2.8 },
    { jx: 12.5, jy: -1.6, col: '#34d399', r: 2.8 },
  ];
  for (const j of jewels) {
    c.fillStyle = j.col;
    c.strokeStyle = '#713f12';
    c.lineWidth = 1.1;
    c.beginPath();
    c.arc(j.jx, j.jy, j.r, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.fillStyle = 'rgba(255, 255, 255, 0.72)';
    c.beginPath();
    c.arc(j.jx - j.r * 0.3, j.jy - j.r * 0.3, j.r * 0.32, 0, Math.PI * 2);
    c.fill();
  }

  // Twinkling starlight glint on center crown peak
  const glint = 0.55 + 0.45 * Math.sin(phase * 3.8);
  c.save();
  c.translate(10, -24);
  c.globalAlpha = glint;
  c.fillStyle = '#ffffff';
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? 5.2 : 1.5;
    if (i === 0) c.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
    else c.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
  }
  c.closePath();
  c.fill();
  c.restore();

  c.restore();
}
