import React from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

const App = React.lazy(() => import('./App.tsx'));
const MobileWarehouseView = React.lazy(() => import('./components/MobileWarehouseView.tsx'));

const isMobileRoute =
  window.location.pathname === '/mobile' ||
  window.location.pathname.startsWith('/mobile/') ||
  window.location.hash.startsWith('#mobile');

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <React.Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-xs text-slate-500">
          {isMobileRoute ? '加载移动端物料仓库…' : '加载工作台…'}
        </div>
      }
    >
      {isMobileRoute ? <MobileWarehouseView /> : <App />}
    </React.Suspense>
  </ErrorBoundary>
);
