import { lazy, Suspense } from 'react'
import Landing from './Landing'
import { usePath } from './shared'

const Console = lazy(() => import('./console/Console'))

export default function App() {
  const path = usePath()
  if (path === '/app' || path.startsWith('/app/'))
    return (
      <Suspense fallback={null}>
        <Console path={path} />
      </Suspense>
    )
  return <Landing />
}
