// Placeholder page: T6/T7 take this file over.
const canvas = document.getElementById('game') as HTMLCanvasElement;
const ctx = canvas.getContext('2d');
if (ctx) {
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#e6edf7';
  ctx.font = '24px sans-serif';
  ctx.fillText('Voxel Marina Bay', 24, 48);
}
