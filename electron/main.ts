import { mergeEnvironmentVariables } from './environment-variables.js'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, shell, Tray } from 'electron'
import { execFile, spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { AppUpdater } from 'electron-updater'
import { decryptAccessToken, encryptAccessToken, getInstanceRuntimeDuration, getInstanceVersion, getLocalAccessToken, getWebuiSessionToken, readJson, requestWithTimeout, verifyCloudProject } from './cloud.js'
import { checkEnvironment, initializeEnvironment, installEnvironmentTool, resolveProjectEnvironment, uninstallEnvironmentTool } from './environment.js'
import { getLocalProject, getLocalWebuiUrl, normalizeLocalWebuiHost, saveLocalWebuiSettings } from './local-project.js'
import { readProjectLog } from './project-logs.js'
import { registerProjectLogSubscriptions } from './project-log-subscriptions.js'
import { clearLauncherLog, initializeLauncherLog, readLauncherLog, writeLauncherLog } from './logger.js'
import { downloadAndRegisterProject as downloadProject } from './project-download.js'
import { listProjectReleases } from './project-releases.js'
import { checkManagedProjectUpgrade, invalidateProjectUpgradeCheck, upgradeProject, type ProjectUpgradeTarget } from './project-upgrade.js'
import { loadProjects, registerProject, sanitizeEnvironmentVariables, sanitizeLaunchArgs, saveProjects, toManagedProject } from './project-store.js'
import { loadProjectSession, saveProjectSession, type ProjectSession } from './project-session.js'
import { defaultSettings, loadSettings, sanitizeSettings, saveSettings } from './settings.js'
import { getLaunchAtLogin, isStartupSupported, setLaunchAtLogin, shouldStartInTray, LOGIN_START_ARGUMENT } from './startup.js'
import type { CloseAction, LauncherSettings, LauncherUpdateCheck, ManagedProject, OverviewData, ProjectProgressReporter, StoredProject } from './types.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
// electron-updater is CommonJS, so ESM named imports are not reliable at runtime.
const { autoUpdater } = require('electron-updater') as { autoUpdater: AppUpdater }
const isDev = !app.isPackaged
app.setName('KiraAI Launcher')

function isPortableBuild(): boolean {
  if (process.env.PORTABLE_EXECUTABLE_DIR || process.env.APPIMAGE) return true
  try {
    const metadata = require(path.join(app.getAppPath(), 'package.json')) as { kiraPortable?: unknown }
    return metadata.kiraPortable === true
  } catch {
    return false
  }
}

function canUseAutoUpdater(): boolean {
  return !isDev && !isPortableBuild()
}

type GitHubReleaseResponse = {
  tag_name?: unknown
  html_url?: unknown
  body?: unknown
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) app.quit()

let mainWindowRequested = false
app.on('second-instance', (_event, argv) => {
  if (argv.includes(LOGIN_START_ARGUMENT)) return
  mainWindowRequested = true
  if (mainWindow) showMainWindow()
})

let settingsSaveQueue: Promise<unknown> = Promise.resolve()
let currentSettings = defaultSettings
let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let isQuitting = false
let stoppingLocalProjects = false
let environmentUninstalling = false
let localProjectsStopPromise: Promise<void> | null = null
let closePromptInProgress = false
let updateCheckPromise: Promise<LauncherUpdateCheck> | null = null
let latestUpdateCheck: LauncherUpdateCheck | null = null
let latestUpdateDownloadPromise: Promise<string[]> | null = null
let updateDownloaded = false

const LAUNCHER_RELEASES_API_URL = 'https://api.github.com/repos/KiraAI-Dev/KiraAI-Launcher/releases/latest'
const LAUNCHER_RELEASES_URL = 'https://github.com/KiraAI-Dev/KiraAI-Launcher/releases/latest'
const LAUNCHER_REPOSITORY_URL = 'https://github.com/KiraAI-Dev/KiraAI-Launcher/'
const PROJECT_SETUP_TIMEOUT_MS = 5 * 60 * 1000
const LOCAL_STARTUP_TIMEOUT_MS = 60 * 1000
const LOCAL_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 10 * 1000
const LOCAL_FORCE_STOP_TIMEOUT_MS = 10 * 1000
const PACKAGE_INDEX_PROBE_TIMEOUT_MS = 5000
const PACKAGE_INDEX_PROBE_SIZE_BYTES = 32 * 1024
const PYTHON_PACKAGE_INDEX_URLS = [
  'https://pypi.org/simple/',
  'https://pypi.tuna.tsinghua.edu.cn/simple/',
  'https://mirrors.aliyun.com/pypi/simple/',
  'https://mirrors.cloud.tencent.com/pypi/simple/',
] as const
const DEFAULT_PYTHON_PACKAGE_INDEX_URL = PYTHON_PACKAGE_INDEX_URLS[0]
type PackageIndexProbe = {
  url: (typeof PYTHON_PACKAGE_INDEX_URLS)[number]
  speedBytesPerSecond: number
}

function applicationIconPath() {
  return isDev
    ? path.join(process.cwd(), 'public', 'icon.png')
    : path.join(__dirname, '../dist/icon.png')
}

function trayText(settings: LauncherSettings) {
  return settings.language === 'zh-CN'
    ? { show: '显示启动器', quit: '退出' }
    : { show: 'Show Launcher', quit: 'Quit' }
}

function closeReminderText(action: CloseAction, activeProjectCount: number) {
  const isChinese = currentSettings.language === 'zh-CN'
  const isQuittingApp = action === 'quit'
  if (isChinese) {
    return {
      title: isQuittingApp ? '退出 KiraAI Launcher' : '最小化到托盘',
      message: isQuittingApp ? '确定要退出 KiraAI Launcher 吗？' : '确定要将 KiraAI Launcher 最小化到托盘吗？',
      detail: isQuittingApp && activeProjectCount > 0
        ? `由启动器启动的 ${activeProjectCount} 个 KiraAI 实例也将一并关闭。`
        : undefined,
      confirm: isQuittingApp ? '退出并关闭实例' : '最小化到托盘',
      cancel: '取消',
    }
  }
  return {
    title: isQuittingApp ? 'Quit KiraAI Launcher' : 'Minimize to tray',
    message: isQuittingApp ? 'Do you want to quit KiraAI Launcher?' : 'Do you want to minimize KiraAI Launcher to the tray?',
    detail: isQuittingApp && activeProjectCount > 0
      ? `${activeProjectCount} KiraAI instance${activeProjectCount === 1 ? '' : 's'} started by the launcher will also be stopped.`
      : undefined,
    confirm: isQuittingApp ? 'Quit and stop instances' : 'Minimize to tray',
    cancel: 'Cancel',
  }
}

async function confirmApplicationClose(action: CloseAction): Promise<boolean> {
  const text = closeReminderText(action, launchedProjects.size)
  const options = {
    type: 'question' as const,
    title: text.title,
    message: text.message,
    detail: text.detail,
    buttons: [text.confirm, text.cancel],
    defaultId: 0,
    cancelId: 1,
  }
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options)
  return result.response === 0
}

async function quitApplication(): Promise<void> {
  await stopLocalProjectsForExit()
  isQuitting = true
  app.quit()
}

async function requestApplicationClose(action: CloseAction): Promise<void> {
  if (isQuitting || closePromptInProgress) return
  closePromptInProgress = true
  try {
    if (currentSettings.closeReminder && !await confirmApplicationClose(action)) return
    if (action === 'minimize') {
      if (tray) mainWindow?.hide()
      else mainWindow?.minimize()
      return
    }
    await quitApplication()
  } finally {
    if (!isQuitting) closePromptInProgress = false
  }
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function updateTrayMenu(settings: LauncherSettings) {
  if (!tray) return
  const text = trayText(settings)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: text.show, click: showMainWindow },
    { type: 'separator' },
    { label: text.quit, click: () => { void requestApplicationClose('quit') } },
  ]))
}

function createTray() {
  if (tray) return
  const icon = nativeImage.createFromPath(applicationIconPath())
  tray = new Tray(icon)
  tray.setToolTip('KiraAI Launcher')
  updateTrayMenu(currentSettings)
  tray.on('click', showMainWindow)
}

function configureAutoUpdater() {
  if (!canUseAutoUpdater()) return
  // Windows update metadata has no architecture suffix. Keep ARM64 on a dedicated channel
  // so it cannot download the x64 installer from the shared GitHub release.
  if (process.platform === 'win32' && process.arch === 'arm64') autoUpdater.channel = 'latest-arm64'
  // Start downloads after publishing update metadata, so even cached downloads have visible state.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('update-available', () => {
    updateDownloaded = false
  })
  autoUpdater.on('download-progress', (progress) => {
    if (!latestUpdateCheck?.downloading) return
    publishLauncherUpdate({ ...latestUpdateCheck, downloadProgress: Math.min(100, Math.max(0, progress.percent)) })
  })
  autoUpdater.on('update-downloaded', () => {
    updateDownloaded = true
    if (!latestUpdateCheck?.updateAvailable) return
    publishLauncherUpdate({ ...latestUpdateCheck, downloaded: true, downloading: false, downloadProgress: 100, downloadFailed: false })
  })
}

const launchedProjects = new Map<string, ReturnType<typeof spawn>>()
const startingProjects = new Map<string, Promise<void>>()
const removingProjects = new Set<string>()
const pendingProjectRestores = new Set<string>()
const projectSessionStates = new Map<string, boolean>()
let projectSessionSaveQueue: Promise<void> = Promise.resolve()

function projectSessionSnapshot(): ProjectSession {
  return Object.fromEntries([...projectSessionStates.entries()].map(([id, running]) => [id, { running }]))
}

function saveProjectSessionSnapshot(): Promise<void> {
  const snapshot = projectSessionSnapshot()
  const save = projectSessionSaveQueue.then(() => saveProjectSession(snapshot))
  projectSessionSaveQueue = save.catch(() => undefined)
  return save
}

function setProjectSessionState(id: string, running: boolean): void {
  projectSessionStates.set(id, running)
  if (stoppingLocalProjects) return
  void saveProjectSessionSnapshot().catch(() => {
    void writeLauncherLog('WARN', 'Unable to save the local project session')
  })
}

function ensureProjectSessionState(id: string): void {
  if (projectSessionStates.has(id)) return
  setProjectSessionState(id, false)
}

function removeProjectSessionState(id: string): void {
  projectSessionStates.delete(id)
  if (stoppingLocalProjects) return
  void saveProjectSessionSnapshot().catch(() => {
    void writeLauncherLog('WARN', 'Unable to save the local project session')
  })
}

async function prepareProjectRestore(): Promise<void> {
  try {
    const savedStates = await loadProjectSession()
    const projects = await loadProjects()
    const restorableIds: string[] = []
    projectSessionStates.clear()
    for (const project of projects) {
      const running = currentSettings.persistInstanceState
        && project.type === 'local'
        && savedStates[project.id]?.running === true
      projectSessionStates.set(project.id, running)
      if (running) restorableIds.push(project.id)
    }
    await saveProjectSessionSnapshot()
    for (const id of restorableIds) pendingProjectRestores.add(id)
  } catch {
    void writeLauncherLog('WARN', 'Unable to load the previous local project session')
  }
}

async function restoreLocalProjects(): Promise<void> {
  for (const id of pendingProjectRestores) {
    if (stoppingLocalProjects) break
    try {
      await startLocalProject(id, () => undefined)
    } catch {
      await stopLocalProject(id).catch(() => undefined)
      void writeLauncherLog('WARN', 'Unable to restore a local project')
    } finally {
      pendingProjectRestores.delete(id)
      publishProjectChange()
    }
  }
}

function stopLocalProjectsForExit(): Promise<void> {
  localProjectsStopPromise ??= persistAndStopLocalProjects()
  return localProjectsStopPromise
}

async function persistAndStopLocalProjects(): Promise<void> {
  stoppingLocalProjects = true
  // Honor a settings save already accepted from the renderer.
  await settingsSaveQueue
  try {
    for (const id of new Set([...launchedProjects.keys(), ...startingProjects.keys(), ...pendingProjectRestores])) {
      projectSessionStates.set(id, currentSettings.persistInstanceState)
    }
    if (!currentSettings.persistInstanceState) {
      for (const id of projectSessionStates.keys()) projectSessionStates.set(id, false)
    }
    await saveProjectSessionSnapshot()
  } catch {
    void writeLauncherLog('WARN', 'Unable to save the local project session')
  }
  await Promise.allSettled([...launchedProjects.keys()].map((id) => stopLocalProject(id)))
}

function publishProjectChange(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('projects:changed')
}

async function loadOverview(): Promise<OverviewData> {
  const projects = await loadProjects()
  const projectIds = new Set(projects.map((project) => project.id))
  return {
    launcherVersion: app.getVersion(),
    projects: await Promise.all(projects.map(async (project) => ({
      ...toManagedProject(project),
      ...await getProjectRuntimeDetails(project),
    }))),
    activeLocalProjectIds: [...launchedProjects.keys()].filter((id) => projectIds.has(id)),
  }
}

async function getProjectRuntimeDetails(project: StoredProject): Promise<Pick<ManagedProject, 'version' | 'runtimeStartedAt'>> {
  let target: string | undefined
  let accessToken: string | undefined
  let localVersion: string | undefined
  try {
    if (project.type === 'local') {
      if (!project.projectPath) return {}
      const localProject = await getLocalProject(project.projectPath)
      localVersion = localProject.version
      if (!launchedProjects.has(project.id)) return localVersion ? { version: localVersion } : {}
      target = getLocalWebuiUrl(localProject.host, localProject.port ?? 5267)
      accessToken = await getLocalAccessToken(project.projectPath)
    } else {
      target = project.url
      accessToken = decryptAccessToken(project)
    }
    if (!target) return {}
    const sessionToken = await getWebuiSessionToken(target, accessToken)
    if (!sessionToken) return {}
    const [runtimeDuration, version] = await Promise.all([
      getInstanceRuntimeDuration(target, sessionToken),
      getInstanceVersion(target, sessionToken),
    ])
    return { runtimeStartedAt: Date.now() - runtimeDuration * 1000, version }
  } catch {
    return localVersion ? { version: localVersion } : {}
  }
}

async function getProjectUpgradeTarget(id: string): Promise<ProjectUpgradeTarget> {
  const project = (await loadProjects()).find((item) => item.id === id)
  if (!project) throw new Error('PROJECT_NOT_FOUND')
  if (project.type === 'cloud') {
    if (!project.url) throw new Error('CLOUD_URL_INVALID')
    return { url: project.url, accessToken: decryptAccessToken(project) }
  }
  if (!project.projectPath) throw new Error('LOCAL_PROJECT_NOT_FOUND')
  const localProject = await getLocalProject(project.projectPath)
  const child = launchedProjects.get(id)
  if (!child || startingProjects.has(id)) return { installedVersion: localProject.version }
  return { url: getLocalWebuiUrl(localProject.host, localProject.port ?? 5267), accessToken: await getLocalAccessToken(project.projectPath), processId: child.pid }
}

async function fetchWithTimeout(url: string, timeoutMs: number, init?: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await net.fetch(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

function isNewerVersion(latestVersion: string, currentVersion: string): boolean {
  const toParts = (value: string) => value.replace(/^v/i, '').split(/[.+-]/).map(Number)
  const latestParts = toParts(latestVersion)
  const currentParts = toParts(currentVersion)
  if (latestParts.some(Number.isNaN) || currentParts.some(Number.isNaN)) return false
  const length = Math.max(latestParts.length, currentParts.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (latestParts[index] ?? 0) - (currentParts[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return false
}

function normalizeReleaseNotes(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  return value
    .map((item) => typeof item === 'object' && item !== null && typeof (item as { note?: unknown }).note === 'string'
      ? (item as { note: string }).note.trim()
      : '')
    .filter(Boolean)
    .join('\n\n')
}

async function checkLauncherRelease(): Promise<LauncherUpdateCheck> {
  let response: Response
  try {
    response = await fetchWithTimeout(LAUNCHER_RELEASES_API_URL, 15_000, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'KiraAI-Launcher' },
    })
  } catch {
    throw new Error('LAUNCHER_UPDATE_CHECK_FAILED')
  }
  if (!response.ok) throw new Error('LAUNCHER_UPDATE_CHECK_FAILED')
  const release = await readJson(response) as GitHubReleaseResponse | null
  if (typeof release?.tag_name !== 'string' || !release.tag_name || typeof release.html_url !== 'string' || !release.html_url) {
    throw new Error('LAUNCHER_UPDATE_CHECK_FAILED')
  }
  const currentVersion = app.getVersion()
  return {
    currentVersion,
    latestVersion: release.tag_name,
    updateAvailable: isNewerVersion(release.tag_name, currentVersion),
    downloaded: false,
    downloading: false,
    downloadProgress: null,
    downloadFailed: false,
    releaseUrl: release.html_url,
    releaseNotes: typeof release.body === 'string' ? release.body.trim() : '',
  }
}

function publishLauncherUpdate(updateCheck: LauncherUpdateCheck): void {
  latestUpdateCheck = updateCheck
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:status', updateCheck)
}

async function downloadLauncherUpdate(): Promise<void> {
  if (!canUseAutoUpdater() || !latestUpdateCheck?.updateAvailable || updateDownloaded) return
  if (latestUpdateDownloadPromise) {
    await latestUpdateDownloadPromise
    return
  }
  publishLauncherUpdate({ ...latestUpdateCheck, downloading: true, downloadProgress: 0, downloadFailed: false })
  latestUpdateDownloadPromise = (async () => {
    try {
      return await autoUpdater.downloadUpdate()
    } catch {
      if (latestUpdateCheck) publishLauncherUpdate({ ...latestUpdateCheck, downloading: false, downloadFailed: true })
      throw new Error('LAUNCHER_UPDATE_DOWNLOAD_FAILED')
    }
  })()
  try {
    await latestUpdateDownloadPromise
  } finally {
    latestUpdateDownloadPromise = null
  }
}

function applyLauncherUpdateSettings(previousSettings: LauncherSettings): void {
  if (!previousSettings.autoDownloadUpdate && currentSettings.autoDownloadUpdate) {
    void downloadLauncherUpdate().catch(() => undefined)
  }
}

async function checkLauncherUpdate(): Promise<LauncherUpdateCheck> {
  if (updateCheckPromise) return updateCheckPromise
  if (latestUpdateCheck?.downloading || latestUpdateCheck?.downloaded) return latestUpdateCheck
  updateCheckPromise = (async () => {
    let updateCheck: LauncherUpdateCheck
    if (!canUseAutoUpdater()) {
      updateCheck = await checkLauncherRelease()
    } else {
      try {
        const result = await autoUpdater.checkForUpdates()
        const latestVersion = result?.updateInfo.version
        if (typeof latestVersion !== 'string' || !latestVersion) throw new Error('INVALID_RESPONSE')
        const currentVersion = app.getVersion()
        const updateAvailable = isNewerVersion(latestVersion, currentVersion)
        const release = updateAvailable ? await checkLauncherRelease().catch(() => null) : null
        updateDownloaded = false
        updateCheck = {
          currentVersion,
          latestVersion,
          updateAvailable,
          downloaded: false,
          downloading: false,
          downloadProgress: null,
          downloadFailed: false,
          releaseUrl: release?.releaseUrl ?? LAUNCHER_RELEASES_URL,
          releaseNotes: release?.releaseNotes || normalizeReleaseNotes(result?.updateInfo.releaseNotes),
        }
      } catch {
        throw new Error('LAUNCHER_UPDATE_CHECK_FAILED')
      }
    }
    publishLauncherUpdate(updateCheck)
    if (updateCheck.updateAvailable && currentSettings.autoDownloadUpdate) {
      void downloadLauncherUpdate().catch(() => undefined)
    }
    return latestUpdateCheck ?? updateCheck
  })()
  try {
    return await updateCheckPromise
  } finally {
    updateCheckPromise = null
  }
}

async function installLauncherUpdate(): Promise<void> {
  if (!latestUpdateCheck?.updateAvailable) throw new Error('LAUNCHER_UPDATE_NOT_AVAILABLE')
  if (!canUseAutoUpdater()) {
    await shell.openExternal(latestUpdateCheck.releaseUrl || LAUNCHER_RELEASES_URL)
    return
  }
  try {
    await downloadLauncherUpdate()
    await stopLocalProjectsForExit()
    isQuitting = true
    autoUpdater.quitAndInstall(true, true)
  } catch {
    throw new Error('LAUNCHER_UPDATE_INSTALL_FAILED')
  }
}

async function openLauncherReleaseLink(value: unknown): Promise<void> {
  if (typeof value !== 'string' || !value.trim()) throw new Error('LAUNCHER_RELEASE_LINK_INVALID')
  let target: URL
  try {
    target = new URL(value, LAUNCHER_REPOSITORY_URL)
  } catch {
    throw new Error('LAUNCHER_RELEASE_LINK_INVALID')
  }
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('LAUNCHER_RELEASE_LINK_INVALID')
  await shell.openExternal(target.toString())
}

function createProjectProgressReporter(event: Electron.IpcMainInvokeEvent, requestId: unknown): ProjectProgressReporter {
  if (typeof requestId !== 'string' || !requestId || requestId.length > 128) throw new Error('DOWNLOAD_INPUT_INVALID')
  let lastStage = ''
  let lastSentAt = 0
  return (progress) => {
    if (event.sender.isDestroyed()) return
    const now = Date.now()
    const finished = progress.total !== undefined && progress.completed === progress.total
    if (progress.stage === lastStage && !finished && now - lastSentAt < 100) return
    lastStage = progress.stage
    lastSentAt = now
    event.sender.send('projects:progress', { ...progress, requestId })
  }
}

function runCommand(command: string, args: string[], timeout = 8000, env = process.env): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, timeout, env }, (error, stdout, stderr) => {
      if (error) reject(error)
      else resolve({ stdout: stdout.trim(), stderr: stderr.trim() })
    })
  })
}

async function startLocalProject(id: string, report: ProjectProgressReporter): Promise<void> {
  if (stoppingLocalProjects || removingProjects.has(id)) throw new Error('LOCAL_START_FAILED')
  if (environmentUninstalling) throw new Error('ENVIRONMENT_IN_USE')
  const existing = startingProjects.get(id)
  if (existing) return existing
  const task = launchLocalProject(id, report)
  startingProjects.set(id, task)
  try {
    await task
  } finally {
    startingProjects.delete(id)
  }
}

async function launchLocalProject(id: string, report: ProjectProgressReporter): Promise<void> {
  report({ stage: 'validate' })
  if (launchedProjects.has(id)) return
  const project = (await loadProjects()).find((item) => item.id === id)
  if (!project || project.type !== 'local' || !project.projectPath) throw new Error('LOCAL_PROJECT_NOT_FOUND')
  void writeLauncherLog('INFO', 'Preparing local project', { project: project.name })
  const localProject = await getLocalProject(project.projectPath)
  const localTarget = getLocalWebuiUrl(localProject.host, localProject.port ?? 5267)
  await ensureLocalPortAvailable(localProject.port ?? 5267, localProject.host)
  const venvPythonPath = path.join(project.projectPath, 'venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  report({ stage: 'packageIndex' })
  const detectedPackageIndex = await selectFastestPackageIndex()
  const packageIndex = detectedPackageIndex ?? DEFAULT_PYTHON_PACKAGE_INDEX_URL
  report({ stage: 'venv' })
  const runtime = await resolveProjectEnvironment()
  let useUv = Boolean(runtime.uv)
  if (!runtime.python) throw new Error('PYTHON_UNAVAILABLE')
  if (!await projectVenvMatchesPython(venvPythonPath, runtime.python, runtime.env)) {
    if (useUv && detectedPackageIndex) {
      try {
        await runProjectCommand(runtime.uv!, ['venv', 'venv', '--clear', '--python', runtime.python, '--no-python-downloads', '--seed', '--index-url', packageIndex], project.projectPath, 'VENV_CREATE_FAILED', runtime.env)
      } catch {
        useUv = false
        await runProjectCommand(runtime.python, ['-m', 'venv', '--clear', 'venv'], project.projectPath, 'VENV_CREATE_FAILED', runtime.env)
      }
    } else {
      useUv = false
      await runProjectCommand(runtime.python, ['-m', 'venv', '--clear', 'venv'], project.projectPath, 'VENV_CREATE_FAILED', runtime.env)
    }
  }

  report({ stage: 'dependencies' })
  if (useUv) {
    await runProjectCommand(runtime.uv!, ['pip', 'install', '--python', venvPythonPath, '--upgrade', 'pip', '--index-url', packageIndex], project.projectPath, 'DEPENDENCY_INSTALL_FAILED', runtime.env)
    await runProjectCommand(runtime.uv!, ['pip', 'install', '--python', venvPythonPath, '-r', 'requirements.txt', '--index-url', packageIndex], project.projectPath, 'DEPENDENCY_INSTALL_FAILED', runtime.env)
  } else {
    await runProjectCommand(venvPythonPath, ['-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade', 'pip', '--index-url', packageIndex], project.projectPath, 'DEPENDENCY_INSTALL_FAILED', runtime.env)
    await runProjectCommand(venvPythonPath, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt', '--index-url', packageIndex], project.projectPath, 'DEPENDENCY_INSTALL_FAILED', runtime.env)
  }

  if (stoppingLocalProjects) throw new Error('LOCAL_START_FAILED')
  report({ stage: 'launch' })
  const child = spawn(venvPythonPath, ['main.py', ...project.launchArgs ?? []], {
    cwd: project.projectPath,
    env: {
      ...mergeEnvironmentVariables(runtime.env, currentSettings.environmentVariables, project.environmentVariables),
      KIRA_LAUNCH_SOURCE: 'launcher',
    },
    windowsHide: true,
    stdio: 'ignore',
  })
  launchedProjects.set(id, child)
  setProjectSessionState(id, true)
  child.once('exit', (code, signal) => {
    launchedProjects.delete(id)
    setProjectSessionState(id, false)
    publishProjectChange()
    void writeLauncherLog(code === 0 ? 'INFO' : 'WARN', 'Local project process exited', { project: project.name, code, signal })
  })
  child.on('error', () => {
    // A failed termination can emit an error while the process is still alive.
    if (typeof child.pid !== 'number') {
      launchedProjects.delete(id)
      setProjectSessionState(id, false)
    }
    publishProjectChange()
    void writeLauncherLog('ERROR', 'Local project process failed', { project: project.name })
  })
  await waitForSpawn(child)
  report({ stage: 'health' })
  await waitForLocalWebui(localTarget, child)
  void writeLauncherLog('INFO', 'Local project started', { project: project.name })
}

function ensureLocalPortAvailable(port: number, host: string | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', () => reject(new Error('LOCAL_PORT_UNAVAILABLE')))
    server.once('listening', () => {
      server.close((error) => {
        if (error) reject(new Error('LOCAL_PORT_UNAVAILABLE'))
        else resolve()
      })
    })
    server.listen({ port, host: host ?? '0.0.0.0', exclusive: true })
  })
}

async function stopLocalProject(id: string): Promise<void> {
  pendingProjectRestores.delete(id)
  const child = launchedProjects.get(id)
  if (!child) {
    setProjectSessionState(id, false)
    return
  }
  // Keep the runtime in use until the process exits, including failed or timed-out stops.
  if (typeof child.pid !== 'number') throw new Error('LOCAL_STOP_FAILED')

  const project = await loadProjects()
    .then((projects) => projects.find((item) => item.id === id))
    .catch((error: unknown) => {
      void writeLauncherLog('WARN', 'Unable to load project registry for graceful shutdown; attempting forced termination', {
        projectId: id,
        reason: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      })
      return undefined
    })
  if (launchedProjects.get(id) !== child) return
  if (project?.type === 'local' && project.projectPath) {
    try {
      const localProject = await getLocalProject(project.projectPath)
      if (launchedProjects.get(id) !== child) return
      if (await requestGracefulLocalShutdown(
        project.projectPath,
        getLocalWebuiUrl(localProject.host, localProject.port ?? 5267),
      )) {
        await waitForProcessExit(child, LOCAL_GRACEFUL_SHUTDOWN_TIMEOUT_MS)
        if (launchedProjects.get(id) === child) setProjectSessionState(id, false)
        return
      }
    } catch {
      // The fallback below terminates the whole supervisor tree when the
      // controlled shutdown request cannot complete.
    }
  }

  if (launchedProjects.get(id) !== child) return
  if (child.exitCode !== null || child.signalCode !== null) {
    setProjectSessionState(id, false)
    return
  }
  if (process.platform === 'win32') {
    await runProjectCommand('taskkill', ['/pid', String(child.pid), '/t', '/f'], process.cwd(), 'LOCAL_STOP_FAILED')
  } else if (!child.kill('SIGTERM')) {
    throw new Error('LOCAL_STOP_FAILED')
  }
  await waitForProcessExit(child, LOCAL_FORCE_STOP_TIMEOUT_MS)
  if (launchedProjects.get(id) === child) setProjectSessionState(id, false)
}

async function requestGracefulLocalShutdown(
  projectPath: string,
  target: string,
): Promise<boolean> {
  try {
    const sessionToken = await getWebuiSessionToken(
      target,
      await getLocalAccessToken(projectPath),
      AbortSignal.timeout(LOCAL_GRACEFUL_SHUTDOWN_TIMEOUT_MS),
    )
    if (!sessionToken) return false
    const response = await requestWithTimeout(`${target}/api/system/shutdown`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionToken}`,
      },
    }, LOCAL_GRACEFUL_SHUTDOWN_TIMEOUT_MS)
    return response.ok
  } catch {
    return false
  }
}

function waitForProcessExit(child: ReturnType<typeof spawn>, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    const timeout = setTimeout(() => {
      cleanup()
      reject(new Error('LOCAL_STOP_TIMEOUT'))
    }, timeoutMs)
    const onExit = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('LOCAL_STOP_FAILED'))
    }
    const cleanup = () => {
      clearTimeout(timeout)
      child.removeListener('exit', onExit)
      child.removeListener('error', onError)
    }
    child.once('exit', onExit)
    child.once('error', onError)
  })
}

async function selectFastestPackageIndex(): Promise<string | undefined> {
  let fastest: PackageIndexProbe | undefined
  for (const url of PYTHON_PACKAGE_INDEX_URLS) {
    const result = await measurePackageIndexSpeed(url)
    if (result && (!fastest || result.speedBytesPerSecond > fastest.speedBytesPerSecond)) fastest = result
  }
  return fastest?.url
}

async function measurePackageIndexSpeed(url: PackageIndexProbe['url']): Promise<PackageIndexProbe | undefined> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), PACKAGE_INDEX_PROBE_TIMEOUT_MS)
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const startedAt = Date.now()
  try {
    const response = await net.fetch(url, {
      headers: {
        Range: `bytes=0-${PACKAGE_INDEX_PROBE_SIZE_BYTES - 1}`,
        'Accept-Encoding': 'identity',
      },
      signal: controller.signal,
    })
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel()
      return undefined
    }
    reader = response.body?.getReader()
    if (!reader) return undefined
    let downloadedBytes = 0
    const byteLimit = response.status === 206 ? PACKAGE_INDEX_PROBE_SIZE_BYTES : Number.POSITIVE_INFINITY
    while (downloadedBytes < byteLimit) {
      const { done, value } = await reader.read()
      if (done) break
      downloadedBytes += value.byteLength
    }
    const elapsedMs = Date.now() - startedAt
    if (downloadedBytes === 0 || elapsedMs <= 0) return undefined
    return { url, speedBytesPerSecond: downloadedBytes * 1000 / elapsedMs }
  } catch {
    return undefined
  } finally {
    clearTimeout(timeout)
    try {
      await reader?.cancel()
    } catch {
      // The response stream can already be closed or aborted after a complete sample.
    }
  }
}

async function projectVenvMatchesPython(venvPython: string, selectedPython: string, env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    await fs.access(venvPython)
    const args = ['-I', '-c', 'import sys; print(sys.base_prefix)']
    const [existing, selected] = await Promise.all([
      runCommand(venvPython, args, 8000, env),
      runCommand(selectedPython, args, 8000, env),
    ])
    if (!existing.stdout || !selected.stdout) return false
    const normalize = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
    return normalize(existing.stdout) === normalize(selected.stdout)
  } catch {
    return false
  }
}

function runProjectCommand(command: string, args: string[], cwd: string, errorCode: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, windowsHide: true, stdio: 'ignore' })
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      if (error) reject(error)
      else resolve()
    }
    const timeout = setTimeout(() => {
      child.kill()
      finish(new Error(errorCode))
    }, PROJECT_SETUP_TIMEOUT_MS)
    child.once('error', () => finish(new Error(errorCode)))
    child.once('exit', (code) => {
      if (code === 0) finish()
      else finish(new Error(errorCode))
    })
  })
}

function waitForSpawn(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', () => reject(new Error('LOCAL_START_FAILED')))
  })
}

async function waitForLocalWebui(target: string, child: ReturnType<typeof spawn>): Promise<void> {
  const deadline = Date.now() + LOCAL_STARTUP_TIMEOUT_MS
  const signal = AbortSignal.timeout(LOCAL_STARTUP_TIMEOUT_MS)
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.killed) throw new Error('LOCAL_START_FAILED')
    try {
      const response = await requestWithTimeout(`${target}/api/health`, { signal })
      const health = await readJson(response) as { status?: unknown } | null
      if (signal.aborted) break
      if (response.ok && health?.status === 'ok') return
    } catch {
      // The service can take a moment to bind its port after dependencies are installed.
    }
    if (signal.aborted) break
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))))
  }
  throw new Error('LOCAL_START_TIMEOUT')
}

async function openAuthenticatedWebui(project: StoredProject, target: string, sessionToken: string | undefined): Promise<void> {
  const targetOrigin = new URL(target).origin
  const webuiWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: `${project.name} · KiraAI`,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'webui-preload.cjs'),
      partition: `persist:kira-project-${project.id}`,
    },
  })
  // The WebUI router reads localStorage before making authenticated requests.
  // Hand the session to this window's main frame once, before its app starts.
  let initialSessionToken = sessionToken
  webuiWindow.webContents.ipc.on('webui:initial-session', (event) => {
    let token: string | null = null
    if (initialSessionToken && event.sender === webuiWindow.webContents
      && event.senderFrame && event.senderFrame === webuiWindow.webContents.mainFrame) {
      try {
        if (new URL(event.senderFrame.url).origin === targetOrigin) {
          token = initialSessionToken
          // Reloads must preserve logout and any token subsequently rotated by WebUI.
          initialSessionToken = undefined
        }
      } catch {
        // An invalid or opaque document URL must never receive the session.
      }
    }
    event.returnValue = token
  })
  try {
    if (sessionToken) {
      await webuiWindow.webContents.session.cookies.set({
        url: target,
        name: 'kira_token',
        value: sessionToken,
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
      })
    }
    await webuiWindow.loadURL(target)
  } catch (error) {
    if (!webuiWindow.isDestroyed()) webuiWindow.destroy()
    throw error
  }
}

async function openProject(id: string): Promise<void> {
  const project = (await loadProjects()).find((item) => item.id === id)
  if (!project) throw new Error('PROJECT_NOT_FOUND')
  const localProject = project.type === 'local' && project.projectPath ? await getLocalProject(project.projectPath) : undefined
  const target = project.type === 'cloud' ? project.url : localProject ? getLocalWebuiUrl(localProject.host, localProject.port ?? 5267) : undefined
  if (!target) throw new Error('PROJECT_URL_UNAVAILABLE')
  if ((await loadSettings()).webuiOpenMode === 'browser') {
    await shell.openExternal(target)
    return
  }
  if (project.type === 'cloud') {
    const cloudAccessToken = decryptAccessToken(project)
    if (!cloudAccessToken) {
      await shell.openExternal(target)
      return
    }
    const sessionToken = await getWebuiSessionToken(target, cloudAccessToken)
    await openAuthenticatedWebui(project, target, sessionToken)
    return
  }

  let healthResponse: Response
  try {
    healthResponse = await requestWithTimeout(`${target}/api/health`)
  } catch {
    await shell.openExternal(target)
    return
  }
  const health = await readJson(healthResponse) as { status?: unknown } | null
  if (!healthResponse.ok || health?.status !== 'ok') {
    await shell.openExternal(target)
    return
  }

  const localAccessToken = project.projectPath ? await getLocalAccessToken(project.projectPath) : undefined
  let sessionToken: string | undefined
  try {
    sessionToken = await getWebuiSessionToken(target, localAccessToken)
  } catch (error) {
    if (error instanceof Error && error.message === 'CLOUD_ACCESS_TOKEN_INVALID') throw new Error('LOCAL_LOGIN_FAILED')
    throw error
  }
  await openAuthenticatedWebui(project, target, sessionToken)
}

async function openProjectFolder(id: string): Promise<void> {
  const project = (await loadProjects()).find((item) => item.id === id)
  if (!project) throw new Error('PROJECT_NOT_FOUND')
  if (project.type !== 'local' || !project.projectPath) throw new Error('PROJECT_FOLDER_UNAVAILABLE')
  const errorMessage = await shell.openPath(project.projectPath)
  if (errorMessage) throw new Error('PROJECT_FOLDER_OPEN_FAILED')
}

async function updateProject(value: unknown): Promise<ManagedProject> {
  if (typeof value !== 'object' || value === null) throw new Error('PROJECT_SETTINGS_INVALID')
  const { id, name, host, port, url, accessToken, launchArgs, environmentVariables } = value as { id?: unknown; name?: unknown; host?: unknown; port?: unknown; url?: unknown; accessToken?: unknown; launchArgs?: unknown; environmentVariables?: unknown }
  if (typeof id !== 'string' || typeof name !== 'string') throw new Error('PROJECT_SETTINGS_INVALID')
  if (typeof accessToken !== 'undefined' && typeof accessToken !== 'string') throw new Error('PROJECT_SETTINGS_INVALID')
  const projectName = name.trim()
  if (!projectName) throw new Error('PROJECT_NAME_REQUIRED')
  const safeLaunchArgs = sanitizeLaunchArgs(launchArgs)
  if (safeLaunchArgs === null) throw new Error('PROJECT_LAUNCH_ARGUMENTS_INVALID')
  const safeEnvironmentVariables = sanitizeEnvironmentVariables(environmentVariables, process.platform === 'win32')
  if (safeEnvironmentVariables === null) throw new Error('PROJECT_ENVIRONMENT_VARIABLES_INVALID')

  const projects = await loadProjects()
  const projectIndex = projects.findIndex((project) => project.id === id)
  if (projectIndex === -1) throw new Error('PROJECT_NOT_FOUND')
  const project = projects[projectIndex]
  let updatedProject: StoredProject

  if (project.type === 'local') {
    if (typeof host !== 'string') throw new Error('PROJECT_SETTINGS_INVALID')
    const normalizedHost = normalizeLocalWebuiHost(host)
    if (!normalizedHost) throw new Error('PROJECT_SETTINGS_INVALID')
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('PROJECT_PORT_INVALID')
    if (launchedProjects.has(project.id) && (normalizedHost !== project.host || port !== project.port)) throw new Error('PROJECT_RUNNING')
    if (!project.projectPath) throw new Error('LOCAL_PROJECT_NOT_FOUND')
    if (normalizedHost !== project.host || port !== project.port) await saveLocalWebuiSettings(project.projectPath, normalizedHost, port)
    updatedProject = { ...project, name: projectName, host: normalizedHost, port, launchArgs: safeLaunchArgs, environmentVariables: safeEnvironmentVariables }
  } else {
    if (typeof url !== 'string') throw new Error('PROJECT_SETTINGS_INVALID')
    const normalizedUrl = await verifyCloudProject(url)
    if (projects.some((item) => item.id !== project.id && item.type === 'cloud' && item.url === normalizedUrl)) {
      throw new Error('PROJECT_URL_ALREADY_MANAGED')
    }
    const suppliedAccessToken = accessToken?.trim()
    if (suppliedAccessToken) await getWebuiSessionToken(normalizedUrl, suppliedAccessToken)
    updatedProject = {
      ...project,
      name: projectName,
      url: normalizedUrl,
      encryptedAccessToken: suppliedAccessToken ? encryptAccessToken(suppliedAccessToken) : project.encryptedAccessToken,
    }
  }

  projects[projectIndex] = updatedProject
  await saveProjects(projects)
  return toManagedProject(updatedProject)
}

async function removeProject(id: string): Promise<void> {
  if (removingProjects.has(id)) throw new Error('LOCAL_STOP_FAILED')
  removingProjects.add(id)
  try {
    const project = (await loadProjects()).find((project) => project.id === id)
    if (!project) throw new Error('PROJECT_NOT_FOUND')
    pendingProjectRestores.delete(id)
    if (project.type === 'local') {
      await startingProjects.get(id)?.catch(() => undefined)
      await stopLocalProject(id)
    }
    const projects = await loadProjects()
    if (!projects.some((project) => project.id === id)) throw new Error('PROJECT_NOT_FOUND')
    await saveProjects(projects.filter((project) => project.id !== id))
    invalidateProjectUpgradeCheck(id)
    removeProjectSessionState(id)
  } finally {
    removingProjects.delete(id)
  }
}

/** Only the launcher's own top-level document may erase its log file. */
async function clearLauncherLogFromRenderer(event: Electron.IpcMainInvokeEvent): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents
    || !event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('LOG_CLEAR_FAILED')
  const expectedUrl = isDev ? 'http://localhost:5173/' : pathToFileURL(path.join(__dirname, '../dist/index.html')).href
  let senderUrl: URL
  try {
    senderUrl = new URL(event.senderFrame.url)
  } catch {
    throw new Error('LOG_CLEAR_FAILED')
  }
  senderUrl.hash = ''
  senderUrl.search = ''
  if (senderUrl.href !== expectedUrl) throw new Error('LOG_CLEAR_FAILED')
  await clearLauncherLog()
}

function createWindow(show = true) {
  const window = new BrowserWindow({
    show,
    width: 1000,
    height: 700,
    minWidth: 600,
    minHeight: 300,
    title: 'KiraAI Launcher',
    backgroundColor: '#0b1020',
    icon: applicationIconPath(),
    autoHideMenuBar: true,
    frame: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })
  mainWindow = window
  const sendWindowState = () => window.webContents.send('window:maximized', window.isMaximized())
  window.on('maximize', sendWindowState)
  window.on('unmaximize', sendWindowState)
  window.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    void requestApplicationClose(currentSettings.closeAction)
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  if (isDev) window.loadURL('http://localhost:5173')
  else window.loadFile(path.join(__dirname, '../dist/index.html'))
}

async function uninstallLauncherEnvironment(value: unknown) {
  if (environmentUninstalling || launchedProjects.size > 0 || startingProjects.size > 0) throw new Error('ENVIRONMENT_IN_USE')
  environmentUninstalling = true
  try {
    return await uninstallEnvironmentTool(value)
  } finally {
    environmentUninstalling = false
  }
}

async function saveLauncherSettings(value: unknown): Promise<LauncherSettings> {
  const previousSettings = currentSettings
  const nextSettings = sanitizeSettings(value)
  const startupChanged = previousSettings.launchAtLogin !== nextSettings.launchAtLogin
  try {
    if (startupChanged) await setLaunchAtLogin(nextSettings.launchAtLogin)
    if (nextSettings.environmentMode !== previousSettings.environmentMode) await initializeEnvironment(nextSettings.environmentMode)
    currentSettings = await saveSettings(nextSettings)
  } catch {
    if (nextSettings.environmentMode !== previousSettings.environmentMode) {
      try { await initializeEnvironment(previousSettings.environmentMode) } catch { /* Preserve the save error. */ }
    }
    if (startupChanged) {
      try { await setLaunchAtLogin(previousSettings.launchAtLogin) } catch { /* Keep the original save failure. */ }
    }
    throw new Error('SETTINGS_SAVE_FAILED')
  }
  applyLauncherUpdateSettings(previousSettings)
  updateTrayMenu(currentSettings)
  return currentSettings
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return
  // Preserve macOS's default app/Edit menu roles and their keyboard shortcuts.
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  ipcMain.on('window:minimize', (event) => {
    if (event.sender === mainWindow?.webContents) mainWindow.minimize()
  })
  ipcMain.on('window:toggle-maximize', (event) => {
    if (event.sender !== mainWindow?.webContents || !mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('window:close', (event) => {
    if (event.sender === mainWindow?.webContents) mainWindow.close()
  })
  ipcMain.handle('window:is-maximized', (event) => {
    return event.sender === mainWindow?.webContents && mainWindow.isMaximized()
  })
  await initializeLauncherLog()
  currentSettings = await loadSettings()
  try {
    currentSettings = { ...currentSettings, launchAtLogin: await getLaunchAtLogin() }
  } catch {
    void writeLauncherLog('WARN', 'Unable to read login startup settings')
  }
  await initializeEnvironment(currentSettings.environmentMode)
  await prepareProjectRestore()
  configureAutoUpdater()
  ipcMain.handle('settings:startup-supported', isStartupSupported)
  ipcMain.handle('settings:load', () => settingsSaveQueue.then(() => currentSettings))
  ipcMain.handle('settings:save', (_event, settings: unknown) => {
    const save = settingsSaveQueue.then(() => saveLauncherSettings(settings))
    settingsSaveQueue = save.catch(() => undefined)
    return save
  })
  ipcMain.handle('projects:list', () => loadProjects().then((projects) => projects.map(toManagedProject)))
  ipcMain.handle('projects:choose-local', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择已部署的 KiraAI 项目',
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths[0]) return null
    return getLocalProject(result.filePaths[0])
  })
  ipcMain.handle('projects:add-local', (_event, projectPath: unknown) => {
    if (typeof projectPath !== 'string') throw new Error('PROJECT_PATH_INVALID')
    return getLocalProject(projectPath).then(registerProject).then((project) => {
      ensureProjectSessionState(project.id)
      return toManagedProject(project)
    })
  })
  ipcMain.handle('projects:choose-download-directory', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择 KiraAI 项目下载位置',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  ipcMain.handle('projects:releases', () => listProjectReleases())
  ipcMain.handle('projects:download', async (_event, value: unknown) => {
    if (typeof value !== 'object' || value === null) throw new Error('DOWNLOAD_INPUT_INVALID')
    const { parentPath, name, requestId, releaseTag } = value as { parentPath?: unknown; name?: unknown; requestId?: unknown; releaseTag?: unknown }
    if (typeof parentPath !== 'string' || typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) {
      throw new Error('PROJECT_NAME_INVALID')
    }
    if (releaseTag !== undefined && typeof releaseTag !== 'string') throw new Error('DOWNLOAD_INPUT_INVALID')
    return downloadProject(parentPath, name, createProjectProgressReporter(_event, requestId), releaseTag).then((project) => {
      ensureProjectSessionState(project.id)
      return toManagedProject(project)
    })
  })
  ipcMain.handle('projects:connect-cloud', async (_event, value: unknown) => {
    if (typeof value !== 'object' || value === null) throw new Error('CLOUD_INPUT_INVALID')
    const { name, url, accessToken } = value as { name?: unknown; url?: unknown; accessToken?: unknown }
    if (typeof name !== 'string' || !name.trim() || typeof url !== 'string') throw new Error('CLOUD_DETAILS_REQUIRED')
    const normalizedUrl = await verifyCloudProject(url)
    if (typeof accessToken !== 'undefined' && typeof accessToken !== 'string') throw new Error('CLOUD_INPUT_INVALID')
    const suppliedAccessToken = accessToken?.trim()
    const existingProject = (await loadProjects()).find((project) => project.type === 'cloud' && project.url === normalizedUrl)
    const storedAccessToken = existingProject ? decryptAccessToken(existingProject) : undefined
    await getWebuiSessionToken(normalizedUrl, suppliedAccessToken || storedAccessToken)
    const tokenDetails = suppliedAccessToken ? { encryptedAccessToken: encryptAccessToken(suppliedAccessToken) } : {}
    const project = await registerProject({ name: name.trim(), type: 'cloud', url: normalizedUrl, ...tokenDetails })
    ensureProjectSessionState(project.id)
    return toManagedProject(project)
  })
  ipcMain.handle('projects:update', (_event, value: unknown) => updateProject(value))
  ipcMain.handle('projects:check-upgrade', async (_event, id: unknown, refresh: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    const target = await getProjectUpgradeTarget(id)
    return checkManagedProjectUpgrade(id, target, refresh === true)
  })
  ipcMain.handle('projects:upgrade', async (event, id: unknown, targetVersion: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    if (typeof targetVersion !== 'string') throw new Error('PROJECT_UPGRADE_RECHECK')
    const instance = await getProjectUpgradeTarget(id)
    if (!('url' in instance)) throw new Error('PROJECT_UPGRADE_LOCAL_NOT_RUNNING')
    try {
      await upgradeProject(instance, targetVersion, (progress) => {
        if (!event.sender.isDestroyed()) event.sender.send('projects:upgrade-progress', id, progress)
      })
    } finally {
      invalidateProjectUpgradeCheck(id)
    }
  })
  ipcMain.handle('projects:get-access-token', async (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    const project = (await loadProjects()).find((item) => item.id === id)
    if (!project) throw new Error('PROJECT_NOT_FOUND')
    if (project.type !== 'cloud') throw new Error('PROJECT_SETTINGS_INVALID')
    const accessToken = decryptAccessToken(project)
    if (!accessToken) throw new Error('CLOUD_TOKEN_DECRYPT_FAILED')
    return accessToken
  })
  ipcMain.handle('projects:start', async (_event, id: unknown, requestId: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    try {
      return await startLocalProject(id, createProjectProgressReporter(_event, requestId))
    } catch (error) {
      void writeLauncherLog('ERROR', 'Failed to start local project', { reason: error instanceof Error ? error.message : 'UNKNOWN' })
      throw error
    }
  })
  ipcMain.handle('projects:stop', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    return stopLocalProject(id)
  })
  ipcMain.handle('projects:open', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    return openProject(id)
  })
  ipcMain.handle('projects:open-folder', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    return openProjectFolder(id)
  })
  ipcMain.handle('projects:remove', (_event, id: unknown) => {
    if (typeof id !== 'string') throw new Error('PROJECT_ID_INVALID')
    return removeProject(id)
  })
  ipcMain.handle('overview:load', loadOverview)
  ipcMain.handle('updates:check', checkLauncherUpdate)
  ipcMain.handle('updates:get-status', () => latestUpdateCheck)
  ipcMain.handle('updates:install', installLauncherUpdate)
  ipcMain.handle('updates:open-release-link', (_event, value: unknown) => openLauncherReleaseLink(value))
  ipcMain.handle('environment:check', checkEnvironment)
  ipcMain.handle('environment:uninstall', (_event, value: unknown) => uninstallLauncherEnvironment(value))
  ipcMain.handle('environment:install', async (_event, value: unknown) => {
    try {
      const tool = await installEnvironmentTool(value)
      void writeLauncherLog('INFO', 'Environment tool installed', { tool: tool.name, version: tool.version })
      return tool
    } catch (error) {
      void writeLauncherLog('ERROR', 'Failed to install environment tool', { reason: error instanceof Error ? error.message : 'UNKNOWN' })
      throw error
    }
  })
  ipcMain.handle('logs:clear', clearLauncherLogFromRenderer)
  registerProjectLogSubscriptions(ipcMain)
  ipcMain.handle('logs:read', (_event, projectId: unknown) => projectId === undefined ? readLauncherLog() : readProjectLog(projectId))
  try {
    createTray()
  } catch {
    tray = null
    void writeLauncherLog('WARN', 'Unable to create the system tray; showing the launcher window')
  }
  createWindow(mainWindowRequested || !tray || !shouldStartInTray(currentSettings))
  void restoreLocalProjects()
  if (currentSettings.autoUpdate && canUseAutoUpdater()) void checkLauncherUpdate().catch(() => undefined)
  app.on('activate', showMainWindow)
})
app.on('before-quit', (event) => {
  if (!hasSingleInstanceLock || isQuitting) return
  event.preventDefault()
  void requestApplicationClose('quit')
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin' && isQuitting) app.quit() })
