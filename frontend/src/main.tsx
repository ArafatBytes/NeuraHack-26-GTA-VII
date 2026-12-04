import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// fonts are bundled (no CDN) so the page renders the same on a venue network that drops
import '@fontsource-variable/inter'
import '@fontsource/instrument-serif/400-italic.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/hind-siliguri/400.css'
import '@fontsource/hind-siliguri/500.css'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
