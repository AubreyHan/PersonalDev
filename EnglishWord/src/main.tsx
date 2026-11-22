import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';
import { initPwaUpdater } from './services/pwaUpdater';

// 初始化 PWA Service Worker 注册与新版本自动检测
initPwaUpdater();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
