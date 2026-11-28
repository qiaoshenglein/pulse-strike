// 服务器构建（M5）：把游戏代码原样打包成 Node 程序，只把「画面 / 声音 / HUD」模块换成 server/stubs/ 里的空壳
//   npm run server:build      → server/dist/boot.js
//   npm run server:selftest   → 构建后在 Node 里无画面跑自动测试员（报告写到 tools/reports/server-selftest-*.md）
import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** 真模块 → 服务器空壳（路径相对项目根目录） */
const STUBS: Record<string, string> = {
  'src/core/render.ts': 'server/stubs/render.ts',   // WebGL 渲染器、后处理、环境贴图
  'src/core/audio.ts': 'server/stubs/audio.ts',     // Web Audio 音效 → 音效事件
  'src/core/music.ts': 'server/stubs/music.ts',     // 配乐
  'src/fx/effects.ts': 'server/stubs/effects.ts',   // 粒子 / 曳光 / 弹孔 → 特效事件
  'src/ui/hud.ts': 'server/stubs/hud.ts',           // HUD → 击杀信息 / 横幅事件
};
function serverStubs(): Plugin {
  return {
    name: 'pulse-server-stubs', enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer) return null;
      const r = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!r || r.external) return r;
      const rel = path.relative(ROOT, r.id.split('?')[0]).split(path.sep).join('/');
      const stub = STUBS[rel];
      return stub ? path.join(ROOT, stub) : r;
    },
  };
}

export default defineConfig({
  root: ROOT,
  publicDir: false,
  plugins: [serverStubs()],
  // three.js 一起打进包里；ws（WebSocket 库，Node 专用）不打包，运行时从 node_modules 加载
  ssr: { noExternal: true, external: ['ws'], target: 'node' },
  build: {
    ssr: 'server/boot.ts', outDir: 'server/dist', emptyOutDir: true,
    target: 'node20', minify: false, sourcemap: true, copyPublicDir: false,
  },
  logLevel: 'warn',
});
