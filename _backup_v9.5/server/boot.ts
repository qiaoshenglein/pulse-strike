// 服务器入口：先装好「假浏览器」，再加载游戏代码（动态导入保证顺序：游戏模块导入时就会碰 document / canvas）
//   --selftest  无画面跑自动测试员（M5a 验收）
//   --serve     联网服务器（M5b 起）
import './dom-shim';

const argv = process.argv.slice(2);
if (argv.includes('--serve')) { const m = await import('./net-server'); m.startServer(); }
else if (argv.includes('--selftest') || !argv.length) await import('./selftest');
else { console.error('用法：node server/dist/boot.js --serve [--port 8080] [--lag 0] [--jitter 0] [--loss 0] [--nogod]\n　　　node server/dist/boot.js --selftest [--chapters 1,2] [--hero anvil] [--hz 30] [--mirror]'); process.exit(2); }
