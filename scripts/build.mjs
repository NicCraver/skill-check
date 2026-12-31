// 构建入口：类型检查（tsc --noEmit）和 Vite 打包并行跑——Vite 用 esbuild 转译，不依赖 tsc 的输出——
// 两者都成功后再预渲染首屏。等价于原来的 "tsc --noEmit && vite build && node scripts/prerender.mjs"，只是省掉了串行等待。
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function run(label, args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('error', (err) => resolve({ label, code: -1, out: String(err) }));
    p.on('exit', (code) => resolve({ label, code: code ?? -1, out }));
  });
}

const steps = await Promise.all([
  run('tsc --noEmit', ['node_modules/typescript/bin/tsc', '--noEmit']),
  run('vite build', ['node_modules/vite/bin/vite.js', 'build']),
]);

for (const s of steps) if (s.out.trim()) console.log(s.out.trim());

const failed = steps.filter((s) => s.code !== 0);
if (failed.length) {
  for (const s of failed) console.error(`✗ ${s.label} 失败（退出码 ${s.code}）`);
  process.exit(1);
}

const prerender = await run('prerender', ['scripts/prerender.mjs']);
if (prerender.out.trim()) console.log(prerender.out.trim());
if (prerender.code !== 0) {
  console.error(`✗ 预渲染失败（退出码 ${prerender.code}）`);
  process.exit(prerender.code);
}
