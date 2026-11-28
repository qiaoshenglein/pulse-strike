// 打包服务器要用的文件（M5e）：npm run pack:server
//   先构建游戏页面（dist/）和服务器（server/dist/），再把服务器上需要的东西放进 release/pulse-strike-server/，并尽量打成一个 .tar.gz
//   服务器上只需要：dist/（游戏页面）、server/dist/（联网服务器，three.js 已经打进去了）、一个精简的 package.json（只依赖 ws）
//   上传到服务器后：npm install --omit=dev → npm start（或者用 pm2，见 docs/DEPLOY.md）
import { cpSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'release', 'pulse-strike-server');
const must = (p, hint) => { if (!existsSync(join(ROOT, p))) { console.error(`缺少 ${p}：${hint}`); process.exit(2); } };
must('dist/index.html', '先运行 npm run build');
must('server/dist/boot.js', '先运行 npm run server:build');

rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
cpSync(join(ROOT, 'dist'), join(OUT, 'dist'), { recursive: true });
cpSync(join(ROOT, 'server', 'dist'), join(OUT, 'server', 'dist'), { recursive: true, filter: (s) => !s.endsWith('.map') });   // 不带 sourcemap（小一半）
if (existsSync(join(ROOT, 'docs', 'DEPLOY.md'))) cpSync(join(ROOT, 'docs', 'DEPLOY.md'), join(OUT, 'DEPLOY.md'));
cpSync(join(ROOT, 'server', 'admin'), join(OUT, 'server', 'admin'), { recursive: true });   // 后台管理页面（v9.9）
mkdirSync(join(OUT, 'data'), { recursive: true });   // 账号等数据存在这里：更新版本时不要删

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
writeFileSync(join(OUT, 'package.json'), JSON.stringify({
  name: 'pulse-strike-server', private: true, version: pkg.version, type: 'module',
  description: '脉冲突击联网服务器（打包版）',
  scripts: { start: 'node server/dist/boot.js --serve --port 8080' },   // 后台密码：--admin-pass 或环境变量 PULSE_ADMIN_PASS
  dependencies: { ws: pkg.dependencies?.ws || '^8.18.0' },
  engines: pkg.engines,
}, null, 2) + '\n', 'utf8');
// pm2 配置：进程挂了自动重启；内存超过 1.5GB 也重启（每个房间一个子进程，子进程不算在这里面）
writeFileSync(join(OUT, 'ecosystem.config.cjs'), `module.exports = {
  apps: [{
    name: 'pulse-strike',
    script: 'server/dist/boot.js',
    args: '--serve --port 8080 --max-rooms 4',
    cwd: __dirname,
    autorestart: true,
    max_memory_restart: '1500M',
    time: true,
  }],
};
`, 'utf8');
writeFileSync(join(OUT, 'start.sh'), '#!/bin/sh\n# 直接前台运行（测试用）；长期运行用 pm2，见 DEPLOY.md\ncd "$(dirname "$0")"\nexec node server/dist/boot.js --serve --port "${PORT:-8080}" "$@"\n', 'utf8');
writeFileSync(join(OUT, 'start.bat'), '@echo off\r\nrem 直接前台运行（测试用）\r\ncd /d "%~dp0"\r\nnode server\\dist\\boot.js --serve --port 8080 %*\r\n', 'utf8');

const size = (p) => { const s = statSync(p); if (!s.isDirectory()) return s.size; let n = 0; for (const f of readdirSync(p)) n += size(join(p, f)); return n; };
const mb = (b) => (b / 1048576).toFixed(1) + ' MB';
console.log(`已打包到 release/pulse-strike-server/（${mb(size(OUT))}）`);
// 尽量打成一个压缩包（Windows 10 起自带 tar；Linux / macOS 都有）
const tgz = join(ROOT, 'release', 'pulse-strike-server.tar.gz');
rmSync(tgz, { force: true });
const r = spawnSync('tar', ['-czf', 'pulse-strike-server.tar.gz', 'pulse-strike-server'], { cwd: join(ROOT, 'release'), stdio: 'inherit' });
if (r.status === 0 && existsSync(tgz)) console.log(`压缩包：release/pulse-strike-server.tar.gz（${mb(statSync(tgz).size)}）—— 上传到服务器后 tar -xzf pulse-strike-server.tar.gz`);
else console.log('没能打压缩包（找不到 tar 命令）：直接把 release/pulse-strike-server 整个文件夹传到服务器也一样');
console.log('下一步：见 release/pulse-strike-server/DEPLOY.md');
