import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// fonts are bundled (no CDN) so the page renders the same on a venue network that drops
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/plus-jakarta-sans'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource/instrument-serif/400-italic.css'
import '@fontsource-variable/anek-bangla'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
