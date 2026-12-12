import { createCanvas } from "@napi-rs/canvas";
import { spawn } from "node:child_process";
import ff from "ffmpeg-static";
const W = 1920, H = 1080, FPS = 30, SEC = 8, N = FPS * SEC, TAU = Math.PI * 2;
const out = process.argv[2] ?? "raw.mp4";
const p = spawn(ff, ["-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "-",
  "-filter_complex", "[0]format=gbrp,split[a][b];[b]gblur=sigma=18[g];[a][g]blend=all_mode=screen:all_opacity=0.85,format=yuv420p",
  "-c:v", "libx264", "-preset", "slow", "-crf", "22", "-movflags", "+faststart", out], { stdio: ["pipe", "inherit", "inherit"] });
const c = createCanvas(W, H), g = c.getContext("2d");
// ribbons: base y (fraction of H), amplitudes, wave numbers, width, twist speed, edge tint
const R = [
  { y: .66, a: .07, k: 1.3, w: 70, tw: 1, ph: 0, edge: [150, 120, 255] },
  { y: .74, a: .09, k: 0.9, w: 95, tw: -1, ph: 2.1, edge: [80, 220, 210] },
  { y: .58, a: .05, k: 1.7, w: 45, tw: 2, ph: 4.0, edge: [200, 200, 220] },
  { y: .84, a: .06, k: 1.1, w: 120, tw: 1, ph: 1.2, edge: [130, 110, 240] },
  { y: .70, a: .04, k: 2.2, w: 35, tw: -2, ph: 5.3, edge: [90, 210, 230] },
];
const STR = 70, PTS = 140;
for (let f = 0; f < N; f++) {
  const t = (f / N) * TAU; // one full period over the clip: seamless loop
  g.globalCompositeOperation = "source-over"; g.fillStyle = "#000"; g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = "lighter"; g.lineWidth = 1.3;
  for (const r of R) {
    for (let s = 0; s < STR; s++) {
      const u = (s / (STR - 1)) * 2 - 1, edge = Math.abs(u) > .86;
      const col = edge ? r.edge : [235, 238, 245];
      g.beginPath();
      for (let i = 0; i <= PTS; i++) {
        const x01 = i / PTS, x = -100 + x01 * (W + 200), X = x01 * TAU;
        const cy = H * (r.y + r.a * Math.sin(r.k * X + r.ph + t) + r.a * .5 * Math.sin(2 * r.k * X - r.ph + 2 * t));
        const twist = Math.cos(1.6 * X + r.ph + r.tw * t);
        const wid = r.w * (0.6 + 0.4 * Math.sin(X + r.ph - t));
        const y = cy + u * wid * twist;
        i ? g.lineTo(x, y) : g.moveTo(x, y);
      }
      const a = edge ? .16 : .055 * (1 - .5 * Math.abs(u));
      g.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},${a})`; g.stroke();
    }
  }
  // fade the top so the upper half stays pure black
  g.globalCompositeOperation = "source-over";
  const gr = g.createLinearGradient(0, 0, 0, H * .5); gr.addColorStop(0, "rgba(0,0,0,1)"); gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr; g.fillRect(0, 0, W, H * .5);
  const buf = g.getImageData(0, 0, W, H).data;
  if (!p.stdin.write(Buffer.from(buf.buffer))) await new Promise((r) => p.stdin.once("drain", r));
  if (f % 40 === 0) console.error("frame", f);
}
p.stdin.end();
