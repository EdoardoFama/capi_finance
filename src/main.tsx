import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import App from './App';
import { AuthProvider, ConfirmProvider, MonthProvider, PrivacyProvider, ToastProvider, ViewModeProvider } from './context';
import { initPwaInstallListeners } from './pwa';
import './index.css';

initPwaInstallListeners();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <ConfirmProvider>
          <ViewModeProvider>
            <PrivacyProvider>
              <AuthProvider>
                <MonthProvider>
                  <App />
                </MonthProvider>
              </AuthProvider>
            </PrivacyProvider>
          </ViewModeProvider>
        </ConfirmProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);

// Registra o Service Worker do PWA
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

