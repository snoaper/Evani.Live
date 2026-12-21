import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import './themeColors.css'
import './styles.css'
import LiveStreamPanel from './components/LiveStreamPanel'
import './studio.css'
import { attachWindowsProducer } from './windowsProducerBridge'

function Studio({ project }: { project: import('../../shared/types').Project }) {
  const [count, setCount] = useState(0)
  useEffect(() => window.studio.onRequests(setCount), [])
  return (
    <>
      {count > 0 && (
        <div role="status" id="pending">
          Waiting for {count === 1 ? 'a draft' : count + ' drafts'}. In Codex, ask “Handle pending Evani Live requests.”
        </div>
      )}
      <main>
        <LiveStreamPanel project={project} visible={true} />
      </main>
    </>
  )
}
const stopProducer = attachWindowsProducer(window.studio)
window.addEventListener('pagehide', stopProducer, { once: true })
window.studio.project().then((project) => {
  document.title = 'Evani Live · ' + project.name
  createRoot(document.getElementById('root')!).render(<Studio project={project} />)
})
