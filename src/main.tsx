import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { PanelApp } from './PanelApp';
import './index.css';

const panelTab = new URLSearchParams(window.location.search).get('panel');

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    {panelTab ? <PanelApp initialTab={panelTab} /> : <App />}
  </React.StrictMode>,
);
