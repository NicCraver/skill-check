import { StrictMode } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { App } from './App.tsx';
import './styles/main.css';

const root = document.getElementById('root')!;
const app = (
  <StrictMode>
    <App />
  </StrictMode>
);

// 构建产物里 #root 已有预渲染的 HTML，本地开发时是空的
if (root.firstElementChild) hydrateRoot(root, app);
else createRoot(root).render(app);
