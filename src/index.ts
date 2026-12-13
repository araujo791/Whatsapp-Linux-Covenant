import { app } from 'electron';
import WhatsApp from './whatsapp';

// Enable native Wayland support on Linux with seamless fallback to X11
if (process.platform === 'linux') {
    // Match the installed desktop entry on both Wayland and X11.
    app.setDesktopName("whatsapp-linux-covenant.desktop");
    app.commandLine.appendSwitch("class", "whatsapp-linux-covenant");
    app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
    process.exit();
}

app.whenReady().then(() => new WhatsApp().init());
