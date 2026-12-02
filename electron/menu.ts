/** 应用菜单：数据目录与网络代理统一在「系统设置」，菜单只放备份/日志/关于/退出。 */
import { app, dialog, Menu, shell, type BrowserWindow } from 'electron';

export interface MenuActions {
  exportBackup(): Promise<void>;
  restoreBackup(): Promise<void>;
  openDataDir(): Promise<void>;
  openLogsDir(): Promise<void>;
}

export function buildMenu(win: BrowserWindow, actions: MenuActions): Menu {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: '文件',
      submenu: [
        {
          label: '导出备份…',
          click: () => {
            void actions.exportBackup();
          },
        },
        {
          label: '从备份恢复…',
          click: () => {
            void actions.restoreBackup();
          },
        },
        {
          label: '打开数据目录',
          click: () => {
            void actions.openDataDir();
          },
        },
        {
          label: '打开日志目录',
          click: () => {
            void actions.openLogsDir();
          },
        },
        { type: 'separator' },
        {
          label: '系统设置',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            void win.webContents.executeJavaScript(
              "document.querySelector('[data-action=\"settings\"]')?.click();",
            );
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close' as const } : { role: 'quit' as const, label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' as const, label: '撤销' },
        { role: 'redo' as const, label: '重做' },
        { type: 'separator' },
        { role: 'cut' as const, label: '剪切' },
        { role: 'copy' as const, label: '复制' },
        { role: 'paste' as const, label: '粘贴' },
        { role: 'selectAll' as const, label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload' as const, label: '重新加载' },
        { role: 'resetZoom' as const, label: '实际大小' },
        { role: 'zoomIn' as const, label: '放大' },
        { role: 'zoomOut' as const, label: '缩小' },
        { type: 'separator' },
        { role: 'togglefullscreen' as const, label: '全屏' },
        ...(process.env.ECOM_DEVTOOLS === '1' || !app.isPackaged
          ? [{ role: 'toggleDevTools' as const, label: '开发者工具' }]
          : []),
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于套图工坊',
          click: () => {
            void dialog.showMessageBox(win, {
              type: 'info',
              title: '关于套图工坊',
              message: `套图工坊 ec-listing-foundry ${app.getVersion()}`,
              detail: [
                '单机版：内置本地服务与 SQLite，不依赖 PostgreSQL。',
                app.isPackaged ? '发行构建（未签名）' : '开发构建',
                `Electron ${process.versions.electron} / Node ${process.versions.node}`,
              ].join('\n'),
            });
          },
        },
        {
          label: '打开帮助页',
          click: () => {
            void shell.openExternal('https://github.com/wk2422/ec-listing-foundry');
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  // 必须显式设为应用菜单，否则 Windows 会回退到 Electron 默认的英文 File/Edit/View。
  Menu.setApplicationMenu(menu);
  return menu;
}
