import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, Menu, nativeImage, powerMonitor, Tray, type MenuItemConstructorOptions } from 'electron';
import { batteryPercent } from './battery';
import { menuLines } from './menu';
import { stopLeftovers } from './processes';
import { powerEvents } from './power-events';
import type { MenuState, Platform } from './types';

export const mac = (assets: string): Platform => ({
  files: { dataDir: () => join(homedir(), 'Library', 'Application Support', 'OMA') },
  sandbox: {
    find({ sandboxRuntime }) {
      if (!existsSync('/usr/bin/sandbox-exec')) return { missing: 'this Mac has no sandbox-exec.' };
      if (!sandboxRuntime || !existsSync(join(sandboxRuntime, 'package.json'))) return { missing: 'the app was built without the sandbox runtime.' };
      return { settings: { OMA_DESKTOP_SRT: sandboxRuntime } };
    },
  },
  processes: {
    stopLeftovers: (dir, log) => stopLeftovers({ dir }, log),
  },
  login: {
    isOn: () => app.getLoginItemSettings().openAtLogin,
    // Only the installed app: not Electron itself from the source folder, and not a copy on a disk image that goes away.
    set(on) {
      if (!app.isPackaged || !app.isInApplicationsFolder()) return false;
      app.setLoginItemSettings({ openAtLogin: on });
      return true;
    },
    // Electron 45 has this from the event that started the app (keyAELaunchedAsLogInItem), not from the list of login items.
    startedAtLogin: () => app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin,
  },
  menuBar: {
    show(actions) {
      const icon = nativeImage.createFromPath(join(assets, 'menuTemplate.png'));
      icon.setTemplateImage(true);
      const tray = new Tray(icon);
      tray.setToolTip('OMA');
      return {
        update(state: MenuState) { tray.setContextMenu(Menu.buildFromTemplate(menuLines(state, actions) as MenuItemConstructorOptions[])); },
        remove() { tray.destroy(); },
      };
    },
  },
  power: {
    onBattery: () => powerMonitor.isOnBatteryPower(),
    batteryPercent,
    onChange: use => powerEvents(powerMonitor, use),
  },
  windowShown(shown) { if (shown) void app.dock?.show(); else app.dock?.hide(); },
});
