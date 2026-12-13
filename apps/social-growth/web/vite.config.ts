import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// 社媒运营独立应用前端。依赖复用主仓 web/node_modules（junction），不单独安装。
// 产物输出到 ../public，由零依赖 node:http 服务器托管。
export default defineConfig({
  root: __dirname,
  // 219 §9：相对资源路径 —— 8903 直连与平台 /app/<slug>/ 反代下同一份产物都能跑
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: {
    outDir: path.resolve(__dirname, '..', 'public'),
    emptyOutDir: false,
  },
});
