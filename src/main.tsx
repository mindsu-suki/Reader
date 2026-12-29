import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { PanelApp } from './PanelApp';
import { getInitialPanelTab } from './store/useReaderStore';
import './index.css';

const panelTab = getInitialPanelTab();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {panelTab ? <PanelApp initialTab={panelTab} /> : <App />}
  </React.StrictMode>,
);
