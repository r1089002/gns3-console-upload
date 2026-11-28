const palette = ['#087c70', '#26c99a', '#2b9ded', '#6c55d9', '#e54882', '#ffad37', '#e3bf25'];
const duration = 2200;
const between = (min, max) => min + Math.random() * (max - min);

function cannon(width, height, direction) {
  const x = direction > 0 ? width * .035 : width * .965;
  return Array.from({length:56}, () => ({
    x: x + between(-9, 9),
    y: height * .94 + between(-8, 8),
    vx: direction * width * between(.19, .50),
    vy: -height * between(.77, 1.43),
    delay: between(0, 90),
    width: between(5, 11),
    height: between(3, 7),
    angle: between(0, Math.PI * 2),
    spin: between(-10, 10),
    color: palette[Math.floor(Math.random() * palette.length)],
  }));
}

export function celebrateUpload() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const {innerWidth:width, innerHeight:height} = window;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const canvas = document.createElement('canvas');
  canvas.id = 'upload-confetti';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  Object.assign(canvas.style, {
    position:'fixed', inset:'0', width:'100%', height:'100%', pointerEvents:'none', zIndex:'1000',
  });
  const context = canvas.getContext('2d');
  if (!context) return;
  context.scale(scale, scale);

  const confetti = [...cannon(width, height, 1), ...cannon(width, height, -1)];
  document.getElementById(canvas.id)?.remove();
  document.body.append(canvas);
  const start = performance.now();

  function frame(now) {
    if (!canvas.isConnected) return;
    const elapsed = now - start;
    if (elapsed >= duration) {
      canvas.remove();
      return;
    }
    context.clearRect(0, 0, width, height);
    context.globalAlpha = Math.min(1, (duration - elapsed) / 650);
    for (const piece of confetti) {
      if (elapsed < piece.delay) continue;
      const time = (elapsed - piece.delay) / 1000;
      const turn = piece.angle + piece.spin * time;
      context.save();
      context.translate(piece.x + piece.vx * time, piece.y + piece.vy * time + .62 * height * time ** 2);
      context.rotate(turn);
      context.scale(.35 + .65 * Math.abs(Math.cos(turn)), 1);
      context.fillStyle = piece.color;
      context.fillRect(-piece.width / 2, -piece.height / 2, piece.width, piece.height);
      context.restore();
    }
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}
