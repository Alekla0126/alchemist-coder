import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { stepAnimationsWhileAway } from './away-animations';
import './styles.css';

stepAnimationsWhileAway();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
