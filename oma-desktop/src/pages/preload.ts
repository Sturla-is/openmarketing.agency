/** The app's own two pages may hear how the start goes and ask for another try. The Console gets nothing from the app. */
import { contextBridge, ipcRenderer } from 'electron';

if (location.protocol === 'file:') {
  contextBridge.exposeInMainWorld('oma', {
    retry: () => { ipcRenderer.send('oma:retry'); },
    onState: (use: (state: unknown) => void) => { ipcRenderer.on('oma:state', (_, state) => use(state)); },
  });
}
