import { app, BrowserWindow, ipcMain, nativeImage } from 'electron';
import fs from 'fs';
import path from 'path';
import Settings from './settings';

const store = new Settings('covenant');
const autostart = path.join(app.getPath('appData'), 'autostart', 'whatsapp-linux-covenant.desktop');
const marker = 'X-Covenant-Autostart=true';

function setStartup(enabled: boolean) {
    if (fs.existsSync(autostart) && !fs.readFileSync(autostart, 'utf8').includes(marker))
        throw new Error('Existing autostart entry');
    if (!enabled) return fs.rmSync(autostart, { force: true });
    fs.mkdirSync(path.dirname(autostart), { recursive: true });
    const command = app.isPackaged ? 'whatsapp-linux-covenant' :
        [process.execPath, app.getAppPath()].map(p => '"' + p.replace(/(["`$\\])/g, '\\$1').replace(/%/g, '%%') + '"').join(' ');
    fs.writeFileSync(autostart, [
        '[Desktop Entry]', 'Type=Application', 'Name=WhatsApp Covenant',
        'Exec=' + command + ' --start-hidden', marker, ''
    ].join('\n'));
}

export function quiet() {
    return store.get('until', 0) > Date.now();
}

export function registerCovenant(win: BrowserWindow) {
    const root = app.isPackaged ? process.resourcesPath : app.getAppPath();
    const icon = nativeImage.createFromPath(path.join(root, 'data', 'covenant.png'))
        .resize({width: 96}).toDataURL();
    let timer: NodeJS.Timeout;
    function apply() {
        win.setAlwaysOnTop(store.get('pin', false));
        win.webContents.setAudioMuted(quiet());
        clearTimeout(timer);
        if (quiet()) timer = setTimeout(() => {
            if (!win.isDestroyed()) {
                win.webContents.setAudioMuted(false);
                win.webContents.send('covenant-expired');
            }
        }, Math.max(1, store.get('until') - Date.now()));
    }
    apply();
    ipcMain.handle('covenant', (event, key?: string, value?: unknown) => {
        if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
            new URL(event.senderFrame.url).origin !== 'https://web.whatsapp.com') return null;
        if (key === 'startup' && typeof value === 'boolean') setStartup(value);
        if (key === 'minutes' && [0,30,60,480].includes(Number(value)))
            store.set('until', value ? Date.now() + Number(value) * 60000 : 0);
        if (key === 'accent' && ['#008069','#2563eb','#8754cf','#b56a04'].includes(String(value)))
            store.set(key, value);
        if (['pin','compact','privacy','avatars'].includes(key) && typeof value === 'boolean')
            store.set(key, value);
        if (key === 'pin' || key === 'minutes') apply();
        return {
            icon, version: app.getVersion(), startup: fs.existsSync(autostart),
            pin: store.get('pin',false), compact: store.get('compact',false),
            privacy: store.get('privacy',false), avatars: store.get('avatars',false),
            accent: store.get('accent','#008069'), until: quiet() ? store.get('until') : 0
        };
    });
}
