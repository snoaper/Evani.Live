declare module '*.css'
declare module '*?raw' { const data:string;export default data }
interface Window {studio:typeof import('./preload').bridge}
