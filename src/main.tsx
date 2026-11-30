import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './sistema kombat ok.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';
import { KombatShopPublic } from './components/catalog/KombatShopPublic.tsx';
import './index.css';

function RootRouter() {
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  if (pathname.startsWith('/catalogo')) {
    const match = pathname.match(/^\/catalogo\/produto\/([^/]+)/);
    const initialSlug = match ? decodeURIComponent(match[1]) : null;
    return <KombatShopPublic initialSlug={initialSlug} />;
  }
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <RootRouter />
    </ErrorBoundary>
  </StrictMode>,
);
