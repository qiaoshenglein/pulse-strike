// 服务器入口：先装好「假浏览器」，再加载游戏代码（动态导入保证顺序：游戏模块导入时就会碰 document / canvas）
import './dom-shim';

const argv = process.argv.slice(2);
if (argv.includes('--selftest') || !argv.length) await import('./selftest');
else { console.error('用法：node server/dist/boot.js --selftest [--chapters 1,2] [--hero anvil] [--hz 30] [--mirror] [--diff normal] [--mode human]'); process.exit(2); }
