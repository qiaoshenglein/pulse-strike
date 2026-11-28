// 入口（v9.9）：加载页已经在 index.html 里显示了；这里先把界面样式装上，再下载游戏本体（app.ts），然后分阶段启动
// 游戏本体很大（生成贴图、模型、着色器），分开下载才能在下载期间显示进度；启动过程中每一段都会更新加载页
import './style.css';

const boot = (globalThis as any).__boot as { set(p: number, t: string): void; fail(msg: string): void } | undefined;
const progress = (p: number, t: string) => boot?.set(p, t);

async function main() {
  progress(0.05, '下载游戏代码…');
  let app: typeof import('./app');
  try { app = await import('./app'); }
  catch (e) { boot?.fail('游戏代码下载失败：' + String((e as Error)?.message || e) + ' —— 检查网络后刷新重试'); throw e; }
  await app.start(progress);
}
main().catch((e) => { console.error(e); boot?.fail('启动失败：' + String((e as Error)?.message || e)); });
