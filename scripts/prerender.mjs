// 构建后处理：把首屏渲染进 dist/index.html 并内联 CSS，打开页面不用等 JS 就能看到内容
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createElement, StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { createServer } from 'vite';

const file = 'dist/index.html';
const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const { App } = await vite.ssrLoadModule('/src/App.tsx');
const body = renderToString(createElement(StrictMode, null, createElement(App)));
await vite.close();

let html = readFileSync(file, 'utf8');
const css = html.match(/<link rel="stylesheet"[^>]*href="\/(assets\/[^"]+\.css)"[^>]*>/);
const root = '<div id="root"></div>';
if (!css || !html.includes(root)) throw new Error('dist/index.html 结构变了，无法预渲染');

html = html
  .replace(css[0], () => `<style>${readFileSync(`dist/${css[1]}`, 'utf8')}</style>`)
  .replace(root, () => `<div id="root">${body}</div>`);
writeFileSync(file, html);
rmSync(`dist/${css[1]}`);
console.log(`prerendered ${file}: ${(html.length / 1024).toFixed(1)} kB`);
