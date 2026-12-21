import { createRoot } from 'react-dom/client'
import { DynamicWorkspace } from '../src/renderer/src/components/DynamicWorkspace'
import sunrise from './sunrise.png'

createRoot(document.getElementById('root')!).render(<DynamicWorkspace wallpaper={sunrise} />)
