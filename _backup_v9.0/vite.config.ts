import { defineConfig } from 'vite';

export default defineConfig({
  base: './',                       // 相对路径，构建产物可放在任意子目录或直接双击 dist/index.html（需本地服务器）
  server: {
    host: true, port: 5173,         // host: true 让同一局域网的手机可以访问（终端里会显示局域网地址）
    // 允许通过内网穿透域名访问开发服务器。开头的点表示允许所有子域名（natapp 免费隧道每次分配的子域名都不一样）
    allowedHosts: ['.natappfree.cc'],
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
