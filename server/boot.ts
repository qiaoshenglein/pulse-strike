// 服务器入口：先装好「假浏览器」，再加载游戏代码（动态导入保证顺序：游戏模块导入时就会碰 document / canvas）
//   --serve        联网服务器（网关）：一个端口，多房间，每个房间一个进程（M5e）
//   --room-child   房间进程（由网关启动，不要手动用）
//   --single       老的单房间联网服务器（不经过网关，调试用）
//   --selftest     无画面跑自动测试员（M5a 验收）
import './dom-shim';

const argv = process.argv.slice(2);
if (argv.includes('--serve')) { const m = await import('./gateway'); m.startGateway(); }
else if (argv.includes('--room-child') || argv.includes('--single')) { const m = await import('./net-server'); m.startServer(); }
else if (argv.includes('--selftest') || !argv.length) await import('./selftest');
else { console.error('用法：node server/dist/boot.js --serve [--port 8080] [--max-rooms 4] [--lag 0] [--jitter 0] [--loss 0] [--god]\n   node server/dist/boot.js --selftest [--chapters 1,2] [--hero anvil] [--hz 30] [--mirror]'); process.exit(2); }
