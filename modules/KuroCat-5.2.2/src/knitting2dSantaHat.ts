/**
 * Pure-2D handmade plush Santa Hat artwork matching `WearableSantaHat3D` in `knitting3d.ts`.
 * Used by KuroCatEngine (2D Classic mode) on all 2D Cats & DaFeiYu.
 * Zero Three.js / WebGL dependencies.
 */
export function drawSantaHat2D(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  tilt: number,
  phase: number,
  scale = 1,
): void {
  c.save();
  c.translate(x, y);
  c.rotate(tilt - 0.08);
  c.scale(scale, scale);

  const sway = Math.sin(phase) * 2.4;
  const bob = Math.cos(phase * 1.5) * 1.1;

  // 1) Soft contact shadow under the white fleece cuff
  c.fillStyle = 'rgba(20, 12, 18, 0.22)';
  c.beginPath();
  c.ellipse(0, 4.5, 29, 7.2, 0, 0, Math.PI * 2);
  c.fill();

  // 2) Velvet crimson curved conical Santa cap folding gently to the right (+X)
  const capGrad = c.createLinearGradient(-22, -38, 34, 4);
  capGrad.addColorStop(0, '#f03e52');
  capGrad.addColorStop(0.45, '#d11e34');
  capGrad.addColorStop(1, '#7d0f20');

  c.fillStyle = capGrad;
  c.strokeStyle = '#5c0a16';
  c.lineWidth = 2.0;
  c.lineJoin = 'round';
  c.lineCap = 'round';

  const tipX = 36 + sway;
  const tipY = -12 + bob;

  c.beginPath();
  c.moveTo(-24, -1);
  // Left crown curve rising into the cozy fold peak
  c.bezierCurveTo(-22, -26, -4, -44, 15, -36);
  // Drooping tail sweeping cleanly toward the right pom-pom
  c.bezierCurveTo(28, -31, 34, -22, tipX, tipY);
  // Inner underside crease returning snugly into the white cuff
  c.bezierCurveTo(26, -15, 22, -21, 13, -18);
  c.bezierCurveTo(18, -11, 22, -5, 24, -1);
  c.closePath();
  c.fill();
  c.stroke();

  // Subtle plush cloth fold crease shadow & warm top highlight
  c.save();
  c.strokeStyle = 'rgba(92, 10, 22, 0.34)';
  c.lineWidth = 1.6;
  c.beginPath();
  c.moveTo(9, -23);
  c.quadraticCurveTo(16, -21, 20, -15);
  c.stroke();

  c.strokeStyle = 'rgba(255, 196, 204, 0.38)';
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(-15, -13);
  c.quadraticCurveTo(-8, -31, 8, -32);
  c.stroke();
  c.restore();

  // 3) Thick, smooth pillowy cream-white fleece rolled cuff hugging the head crown
  const cuffGrad = c.createLinearGradient(0, -10, 0, 8);
  cuffGrad.addColorStop(0, '#fffdf9');
  cuffGrad.addColorStop(0.62, '#f1ebe4');
  cuffGrad.addColorStop(1, '#cfc5ce');

  c.fillStyle = cuffGrad;
  c.strokeStyle = '#8b7f8c';
  c.lineWidth = 1.8;
  c.beginPath();
  c.moveTo(-27, -2);
  c.bezierCurveTo(-29, -10, -16, -11, 0, -9.5);
  c.bezierCurveTo(16, -11, 29, -10, 27, -2);
  c.bezierCurveTo(29, 5.5, 16, 7.5, 0, 6.2);
  c.bezierCurveTo(-16, 7.5, -29, 5.5, -27, -2);
  c.closePath();
  c.fill();
  c.stroke();

  // Soft sunlit rim highlight along upper cuff
  c.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  c.lineWidth = 1.8;
  c.beginPath();
  c.moveTo(-20, -5.5);
  c.quadraticCurveTo(0, -8.0, 20, -5.5);
  c.stroke();

  // 4) Plump velvety white fleece pom-pom at the folded right tip
  const pomX = tipX + 2.5;
  const pomY = tipY + 2.5;
  const pomGrad = c.createRadialGradient(pomX - 2.6, pomY - 2.8, 1.4, pomX, pomY, 9.2);
  pomGrad.addColorStop(0, '#ffffff');
  pomGrad.addColorStop(0.68, '#f0eae3');
  pomGrad.addColorStop(1, '#c8bec9');

  c.fillStyle = pomGrad;
  c.strokeStyle = '#8b7f8c';
  c.lineWidth = 1.7;
  c.beginPath();
  c.arc(pomX, pomY, 8.2, 0, Math.PI * 2);
  c.fill();
  c.stroke();

  c.restore();
}
