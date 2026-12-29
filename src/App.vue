<script setup lang="ts">
import { formatEnvironmentVariables, parseEnvironmentVariables } from '../electron/environment-variables'
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { darkTheme, enUS, NButton, NDialogProvider, NIcon, NMessageProvider, NTag, useDialog, useMessage, zhCN } from 'naive-ui'
import type { DataTableColumns, MenuOption } from 'naive-ui'
import LogEntry from './components/LogEntry.vue'
import WindowTitleBar from './components/WindowTitleBar.vue'
import { getLogEntries } from './components/log-format'
import LauncherReleaseNotes from './components/LauncherReleaseNotes.vue'
import ProjectOperationProgress from './components/ProjectOperationProgress.vue'
import ProjectBulkUpgrade from './components/ProjectBulkUpgrade.vue'
import { projectOperationSteps, type ProjectOperation, type ProjectRelease } from '../electron/types'
import { messages, globalEnvironmentMessages, projectAdvancedSettingsMessages, projectBulkUpgradeMessages, projectProgressMessages, type Language } from './i18n/messages'
import { AddOutline, CloudOutline, CloudUploadOutline, CodeSlashOutline, CubeOutline, DocumentTextOutline, DownloadOutline, FolderOpenOutline, HardwareChipOutline, HomeOutline, InformationCircleOutline, LanguageOutline, LayersOutline, MoonOutline, OpenOutline, PlayOutline, RefreshOutline, RocketOutline, SettingsOutline, StopOutline, SunnyOutline, TrashOutline } from '@vicons/ionicons5'

type ViewKey = 'overview' | 'projects' | 'deployments' | 'environment' | 'logs' | 'settings' | 'about'
type ProjectCreationMode = 'local' | 'download' | 'cloud' | null
type LogLevelFilter = 'ALL' | 'INFO' | 'WARN' | 'ERROR'

const activeView = ref<ViewKey>('overview')
const language = ref<Language>('zh-CN')
const themeMode = ref<'system' | 'light' | 'dark'>('system')
const themeColor = ref<'blue' | 'purple' | 'green' | 'orange'>('blue')
const systemThemeQuery = window.matchMedia('(prefers-color-scheme: dark)')
const systemPrefersDark = ref(systemThemeQuery.matches)
const syncSystemTheme = () => { systemPrefersDark.value = systemThemeQuery.matches }
const isDark = computed(() => themeMode.value === 'dark' || (themeMode.value === 'system' && systemPrefersDark.value))
const managedProjects = ref<ManagedProject[]>([])
const startedProjectIds = ref<string[]>([])
const runtimeNow = ref(Date.now())
const launcherVersion = ref('—')
const environmentTools = ref<EnvironmentTool[]>([])
const environmentIcons: Record<EnvironmentTool['name'], string> = {
  Python: new URL('./assets/environment/python.svg', import.meta.url).href,
  uv: new URL('./assets/environment/uv.svg', import.meta.url).href,
  'Node.js': new URL('./assets/environment/nodejs.svg', import.meta.url).href,
}
const logOutput = ref<HTMLElement | null>(null)
const selectedLogSource = ref('launcher')
let logRequestId = 0
let removeLogListener: (() => void) | undefined
const currentLog = ref<LauncherLog>({ content: '' })
const selectedLogLevel = ref<LogLevelFilter>('ALL')
const logsLoading = ref(false)
const logsClearing = ref(false)
const logsError = ref('')
const showNewProjectModal = ref(false)
const projectCreationMode = ref<ProjectCreationMode>(null)
const selectedLocalProject = ref<LocalProjectCandidate | null>(null)
const operationProgress = ref<ProjectProgress | null>(null)
const progressOperation = ref<ProjectOperation>('download')
const progressStatus = ref<'running' | 'success' | 'error'>('running')
const showDeploymentProgress = ref(false)
const deploymentProjectName = ref('')
const progressText = computed(() => projectProgressMessages[language.value])
let removeProjectProgressListener: (() => void) | undefined
const downloadDirectory = ref('')
const downloadProjectName = ref('kira-ai')
const downloadReleaseTag = ref('')
const projectReleases = ref<ProjectRelease[]>([])
const releasesLoading = ref(false)
const releasesError = ref('')
let releasesRequestId = 0
const releaseOptions = computed(() => [
  { label: t.value.releaseSelection.latest, value: '' },
  ...projectReleases.value.map((release) => ({
    label: release.tag + (release.prerelease ? ` (${t.value.releaseSelection.prerelease})` : ''),
    value: release.tag,
  })),
])
const cloudProjectName = ref('')
const cloudProjectUrl = ref('')
const cloudAccessToken = ref('')
const actionInProgress = ref(false)
const projectActionId = ref<string | null>(null)
const showProjectSettingsModal = ref(false)
const editingProject = ref<ManagedProject | null>(null)
const projectSettingsName = ref('')
const projectSettingsHost = ref('0.0.0.0')
const projectSettingsPort = ref<number | null>(null)
const projectSettingsUrl = ref('')
const projectSettingsAccessToken = ref('')
const projectSettingsLoadedAccessToken = ref<string | null>(null)
const projectSettingsLaunchArgs = ref('')
const projectSettingsEnvironmentVariables = ref('')
const projectSettingsSaving = ref(false)
const projectsRefreshing = ref(false)
const showProjectBulkUpgrade = ref(false)
const singleProjectUpgrade = ref<{ id: string; name: string; check: ProjectUpgradeCheck } | null>(null)
const projectUpgradeChecks = ref(new Map<string, { check: ProjectUpgradeCheck } | { error: unknown }>())
const updateChecking = ref(false)
const updateInstalling = ref(false)
const updateCheckResult = ref<LauncherUpdateCheck | null>(null)
const updateCheckError = ref('')
const updateAvailable = ref(false)
const updateDownloading = computed(() => updateCheckResult.value?.downloading === true)
let updateRestartPromptShown = false
const messageHost = ref<ReturnType<typeof useMessage> | null>(null)
const dialogHost = ref<ReturnType<typeof useDialog> | null>(null)
const MessageHost = defineComponent({
  setup(_props, { expose }) {
    expose(useMessage())
    return () => null
  },
})
const DialogHost = defineComponent({
  setup(_props, { expose }) {
    expose(useDialog())
    return () => null
  },
})
const environmentChecking = ref(false)
const environmentInstalling = ref<EnvironmentTool['name'] | null>(null)
const environmentSelectedVersions = ref<Partial<Record<EnvironmentTool['name'], string>>>({})
const environmentError = ref('')
const environmentMode = ref<LauncherSettings['environmentMode']>('auto')
const environmentModeSaving = ref(false)
const globalEnvironmentVariables = ref<Record<string, string>>({})
const globalEnvironmentDraft = ref('')
const globalEnvironmentSaving = ref(false)
const globalEnvironmentText = computed(() => globalEnvironmentMessages[language.value])
const projectError = ref('')
const closeReminder = ref(true)
const persistInstanceState = ref(false)
const autoUpdate = ref(true)
const autoDownloadUpdate = ref(true)
const closeAction = ref('minimize')
const webuiOpenMode = ref<LauncherSettings['webuiOpenMode']>('launcher')
const settingsReady = ref(false)
const launchAtLogin = ref(false)
const startMinimized = ref(false)
const startupSupported = ref(false)
const startupSaving = ref(false)
let settingsSaveQueue: Promise<unknown> = Promise.resolve()
const t = computed(() => messages[language.value])
const environmentActionsText = computed(() => t.value.environmentActions)
const cloudConnectionText = computed(() => t.value.cloudConnectionText)
const hasSavedCloudAccessToken = computed(() => editingProject.value?.type === 'cloud' && editingProject.value.hasSavedAccessToken === true)
const aboutText = computed(() => t.value.aboutText)
const projectActionText = computed(() => t.value.projectActions)
const localizedErrors = computed(() => t.value.errors)
const projectSettingsErrors = computed(() => t.value.projectSettingsErrors)
const projectAdvancedSettingsText = computed(() => projectAdvancedSettingsMessages[language.value])
const localPortUnavailableMessage = computed(() => t.value.localPortUnavailable)
const bridgeUnavailableMessage = computed(() => t.value.bridgeUnavailable)
const palettes = {
  blue: { primary: '#2080f0', hover: '#4098fc', pressed: '#1060c9' },
  purple: { primary: '#7454db', hover: '#8a70e6', pressed: '#5d3fc2' },
  green: { primary: '#18a058', hover: '#36ad6a', pressed: '#0c7a43' },
  orange: { primary: '#f08c2e', hover: '#f5a04a', pressed: '#d66f10' },
} as const
const activePalette = computed(() => palettes[themeColor.value])
const themeOverrides = computed(() => ({
  common: { borderRadius: '10px', primaryColor: activePalette.value.primary, primaryColorHover: activePalette.value.hover, primaryColorPressed: activePalette.value.pressed },
  Menu: { itemHeight: '42px', itemBorderRadius: '10px' },
  Card: { borderRadius: '10px' },
  Switch: { railColorActive: activePalette.value.primary },
}))
const menuOptions = computed<MenuOption[]>(() => [
  { label: t.value.overview, key: 'overview', icon: () => h(HomeOutline) },
  { label: t.value.projects, key: 'projects', icon: () => h(LayersOutline) },
  { label: t.value.deployments, key: 'deployments', icon: () => h(RocketOutline) },
  { label: t.value.environment, key: 'environment', icon: () => h(HardwareChipOutline) },
  { label: t.value.logs, key: 'logs', icon: () => h(DocumentTextOutline) },
])
const settingsMenu = computed<MenuOption[]>(() => [
  { label: t.value.settings, key: 'settings', icon: () => h(SettingsOutline) },
  {
    label: aboutText.value.menu,
    key: 'about',
    icon: () => h(InformationCircleOutline),
    ...(updateAvailable.value ? { extra: () => h('span', { class: 'about-update-dot', 'aria-hidden': 'true' }) } : {}),
  },
])
const environmentModeOptions = computed(() => (['auto', 'system', 'managed'] as const).map(value => ({ value, label: t.value.environmentPreferences[value] })))
const languageOptions = computed(() => [{ label: t.value.chinese, value: 'zh-CN' }, { label: t.value.english, value: 'en-US' }])
const themeOptions = computed(() => [{ label: t.value.system, value: 'system' }, { label: t.value.light, value: 'light' }, { label: t.value.dark, value: 'dark' }])
const colorOptions = computed(() => (Object.keys(palettes) as Array<keyof typeof palettes>).map((value) => ({ label: t.value[value], value })))
const closeOptions = computed(() => [{ label: t.value.minimize, value: 'minimize' }, { label: t.value.quit, value: 'quit' }])
const webuiOpenModeOptions = computed(() => [{ label: t.value.launcherPage, value: 'launcher' }, { label: t.value.systemBrowser, value: 'browser' }])
const logLevelOptions = computed<Array<{ label: string; value: LogLevelFilter }>>(() => [
  { label: t.value.allLogLevels, value: 'ALL' },
  { label: t.value.infoLogLevel, value: 'INFO' },
  { label: t.value.warningLogLevel, value: 'WARN' },
  { label: t.value.errorLogLevel, value: 'ERROR' },
])
const logSourceOptions = computed(() => [
  { label: t.value.launcherLogSource, value: 'launcher' },
  ...managedProjects.value.map((project) => ({
    label: `${project.name} (${project.type === 'local' ? t.value.localType : t.value.cloudType})`,
    value: project.id,
  })),
])
const filteredLogEntries = computed(() => getLogEntries(currentLog.value)
  .filter((entry) => selectedLogLevel.value === 'ALL' || entry.level === selectedLogLevel.value))
const filteredLog = computed(() => filteredLogEntries.value.map((entry) => entry.content).join('\n'))
const projectTableText = computed(() => t.value.projectTable)
const projectUpgradeText = computed(() => projectBulkUpgradeMessages[language.value])
const viewTitle = computed(() => ({ overview: t.value.overview, projects: t.value.projects, deployments: t.value.deployments, environment: t.value.environment, logs: t.value.logs, settings: t.value.settings, about: aboutText.value.menu })[activeView.value])
const cloudProjectCount = computed(() => managedProjects.value.filter((project) => project.type === 'cloud').length)
const activeDeploymentCount = computed(() => cloudProjectCount.value + startedProjectIds.value.length)
const recentProjects = computed(() => [...managedProjects.value].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, 5))
const overviewProjectColumns = computed<DataTableColumns<ManagedProject>>(() => [
  { title: t.value.project, key: 'name', minWidth: 260, render: (row) => h('div', { class: 'managed-project-name' }, [h('div', { class: 'managed-project-heading' }, [h('strong', { title: row.name }, row.name), h(NTag, { size: 'small', bordered: false, type: row.type === 'local' ? 'info' : 'success' }, { default: () => row.type === 'local' ? t.value.localType : t.value.cloudType })]), h('small', { title: row.type === 'local' ? row.projectPath : row.url }, row.type === 'local' ? row.projectPath : row.url)]) },
  { title: projectTableText.value.uptime, key: 'runtimeStartedAt', width: 125, render: (row) => formatRuntimeDuration(row.runtimeStartedAt) },
  { title: t.value.addedAt, key: 'createdAt', width: 175, render: (row) => formatCreatedAt(row.createdAt) },
  { title: t.value.status, key: 'status', width: 120, render: (row) => h(NTag, { type: row.type === 'cloud' || startedProjectIds.value.includes(row.id) ? 'success' : 'default', size: 'small', bordered: false }, { default: () => row.type === 'cloud' ? t.value.connected : startedProjectIds.value.includes(row.id) ? t.value.running : projectTableText.value.stopped }) },
])
const managedProjectColumns = computed<DataTableColumns<ManagedProject>>(() => [
  { title: t.value.project, key: 'name', width: 'clamp(220px, 22vw, 420px)', render: (row) => h('div', { class: 'managed-project-name' }, [h('div', { class: 'managed-project-heading' }, [h('strong', { title: row.name }, row.name), h(NTag, { size: 'small', bordered: false, type: row.type === 'local' ? 'info' : 'success' }, { default: () => row.type === 'local' ? t.value.localType : t.value.cloudType })]), h('small', { title: row.type === 'local' ? row.projectPath : row.url }, row.type === 'local' ? row.projectPath : row.url)]) },
  { title: t.value.status, key: 'status', width: 130, render: (row) => h(NTag, { size: 'small', bordered: false, type: row.type === 'cloud' || startedProjectIds.value.includes(row.id) ? 'success' : 'default' }, { default: () => row.type === 'cloud' ? t.value.connected : startedProjectIds.value.includes(row.id) ? t.value.running : projectTableText.value.stopped }) },
  { title: projectTableText.value.version, key: 'version', minWidth: 148, render: (row) => {
    const result = projectUpgradeChecks.value.get(row.id)
    const check = result && 'check' in result ? result.check : undefined
    const version = check?.currentVersion ?? row.version ?? '—'
    if (!check?.updateAvailable) {
      return result && 'error' in result ? h('span', { title: getProjectUpgradeErrorMessage(result.error) }, version) : version
    }
    const text = projectUpgradeText.value
    const hint = check.requiresStart ? text.errors.PROJECT_UPGRADE_LOCAL_NOT_RUNNING : undefined
    return h('div', { class: 'managed-project-version' }, [
      version,
      h('span', { title: hint }, [h(NButton, {
        size: 'tiny',
        type: 'primary',
        secondary: true,
        disabled: Boolean(check.requiresStart || actionInProgress.value || projectsRefreshing.value),
        onClick: () => { singleProjectUpgrade.value = { id: row.id, name: row.name, check } },
      }, { default: () => text.update })]),
    ])
  } },
  { title: projectTableText.value.port, key: 'port', width: 105, render: (row) => row.type === 'local' ? String(row.port ?? 5267) : '—' },
  { title: projectTableText.value.uptime, key: 'runtimeStartedAt', width: 125, render: (row) => formatRuntimeDuration(row.runtimeStartedAt) },
  { title: projectTableText.value.actions, key: 'actions', width: 196, fixed: 'right', render: (row) => {
    const isRunning = startedProjectIds.value.includes(row.id)
    return h('div', { class: 'managed-project-actions' }, [
      row.type === 'local' ? h(NButton, {
        circle: true,
        quaternary: true,
        type: isRunning ? 'error' : 'success',
        title: isRunning ? projectActionText.value.stop : projectActionText.value.start,
        loading: projectActionId.value === row.id,
        disabled: actionInProgress.value && projectActionId.value !== row.id,
        onClick: () => void (isRunning ? stopProject(row.id) : startProject(row.id)),
      }, { icon: () => h(NIcon, { component: isRunning ? StopOutline : PlayOutline }) }) : null,
      h(NButton, { circle: true, quaternary: true, title: projectActionText.value.openWebui, disabled: actionInProgress.value, onClick: () => void openWebuiProject(row.id) }, { icon: () => h(NIcon, { component: OpenOutline }) }),
      row.type === 'local' ? h(NButton, { circle: true, quaternary: true, title: projectActionText.value.openFolder, disabled: actionInProgress.value, onClick: () => void openProjectFolder(row.id) }, { icon: () => h(NIcon, { component: FolderOpenOutline }) }) : null,
      h(NButton, { circle: true, quaternary: true, title: projectActionText.value.settings, disabled: actionInProgress.value, onClick: () => openProjectSettings(row) }, { icon: () => h(NIcon, { component: SettingsOutline }) }),
      h(NButton, { circle: true, quaternary: true, type: 'error', title: projectActionText.value.remove, disabled: actionInProgress.value, onClick: () => void removeManagedProject(row) }, { icon: () => h(NIcon, { component: TrashOutline }) }),
    ])
  } },
])
const recentProjectRowProps = () => ({ onClick: () => { activeView.value = 'projects' } })

function formatCreatedAt(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(language.value, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function formatRuntimeDuration(runtimeStartedAt: number | undefined) {
  if (typeof runtimeStartedAt !== 'number' || !Number.isFinite(runtimeStartedAt) || runtimeStartedAt <= 0) return cloudConnectionText.value.unavailable
  const seconds = Math.max(0, Math.floor((runtimeNow.value - runtimeStartedAt) / 1000))
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.floor((seconds % 3_600) / 60)
  const remainingSeconds = seconds % 60
  const clock = [hours, minutes, remainingSeconds].map((part) => String(part).padStart(2, '0')).join(':')
  return days > 0 ? `${days}${cloudConnectionText.value.day} ${clock}` : clock
}

function getErrorMessage(error: unknown) {
  if (typeof error !== 'object' || error === null || !('message' in error) || typeof error.message !== 'string') return t.value.operationFailed
  // Electron prefixes rejected IPC calls with the remote method name.
  const code = error.message.match(/(?:^|:\s)([A-Z][A-Z0-9_]+)$/)?.[1] ?? error.message
  if (code in environmentActionsText.value.errors) return environmentActionsText.value.errors[code as keyof typeof environmentActionsText.value.errors]
  if (code === "BRIDGE_UNAVAILABLE") return bridgeUnavailableMessage.value
  if (code === 'LOG_READ_FAILED') return t.value.logsReadFailed
  if (code === 'LOG_CLEAR_FAILED') return t.value.logsClearFailed
  if (code === 'INSTANCE_LOG_READ_FAILED') return t.value.instanceLogsReadFailed
  if (code === 'INSTANCE_LOG_AUTH_REQUIRED') return t.value.instanceLogsAuthRequired
  if (code === 'LOCAL_PORT_UNAVAILABLE') return localPortUnavailableMessage.value
  if (code === 'PROJECT_LAUNCH_ARGUMENTS_INVALID') return projectAdvancedSettingsText.value.launchArgsInvalid
  if (code === 'PROJECT_ENVIRONMENT_VARIABLES_INVALID') return projectAdvancedSettingsText.value.environmentVariablesInvalid
  if (code in projectSettingsErrors.value) return projectSettingsErrors.value[code as keyof typeof projectSettingsErrors.value]
  if (["CLOUD_AUTH_CONFIG_INVALID", "CLOUD_LOGIN_FAILED", "CLOUD_OVERVIEW_UNAVAILABLE", "CLOUD_OVERVIEW_INVALID", "CLOUD_VERSION_UNAVAILABLE", "CLOUD_VERSION_INVALID"].includes(code)) return localizedErrors.value.CLOUD_WEBUI_UNAVAILABLE
  if (!(code in localizedErrors.value)) return t.value.operationFailed
  return localizedErrors.value[code as keyof typeof localizedErrors.value]
}

function getProjectUpgradeErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
  const [code, ...details] = message.split('\n')
  const errors = projectUpgradeText.value.errors
  if (Object.prototype.hasOwnProperty.call(errors, code)) return [errors[code as keyof typeof errors], ...details].join('\n')
  const localized = getErrorMessage(error)
  return message && localized !== message ? [localized, message].join('\n') : localized
}

function requireLauncherBridge() {
  if (!window.kiraLauncher) throw new Error('BRIDGE_UNAVAILABLE')
  return window.kiraLauncher
}

async function refreshManagedProjects() {
  try {
    const overview = await requireLauncherBridge().overview.load()
    launcherVersion.value = overview.launcherVersion
    managedProjects.value = overview.projects
    startedProjectIds.value = overview.activeLocalProjectIds
  } catch (error) {
    projectError.value = getErrorMessage(error)
  }
}

async function refreshProjectRuntime() {
  projectsRefreshing.value = true
  await refreshManagedProjects()
  projectsRefreshing.value = false
}

async function checkForUpdates() {
  updateChecking.value = true
  updateCheckError.value = ''
  updateCheckResult.value = null
  try {
    const result = await requireLauncherBridge().updates.check()
    applyLauncherUpdateStatus(result)
    if (!result.updateAvailable) messageHost.value?.success(aboutText.value.latest.replace('{version}', result.latestVersion))
  } catch {
    messageHost.value?.error(aboutText.value.failed)
  } finally {
    updateChecking.value = false
  }
}

async function installUpdate() {
  updateInstalling.value = true
  updateCheckError.value = ''
  try {
    await requireLauncherBridge().updates.install()
  } catch {
    messageHost.value?.error(aboutText.value.updateFailed)
  } finally {
    updateInstalling.value = false
  }
}

function openReleaseNotesLink(url: string) {
  void requireLauncherBridge().updates.openReleaseLink(url).catch(() => undefined)
}

function applyLauncherUpdateStatus(result: LauncherUpdateCheck) {
  updateAvailable.value = result.updateAvailable
  updateCheckResult.value = result.updateAvailable ? result : null
  if (result.downloadFailed) updateCheckError.value = aboutText.value.downloadFailed
  else if (result.downloading || result.downloaded) updateCheckError.value = ''
  showUpdateRestartPrompt(result)
}

function showUpdateRestartPrompt(result: LauncherUpdateCheck) {
  const host = dialogHost.value
  if (!result.downloaded || updateInstalling.value || updateRestartPromptShown || !host) return
  updateRestartPromptShown = true
  host.info({
    title: aboutText.value.updateReadyTitle,
    content: aboutText.value.updateReadyMessage,
    positiveText: aboutText.value.restartNow,
    negativeText: aboutText.value.later,
    onPositiveClick: () => { void installUpdate() },
  })
}

function upsertManagedProject(project: ManagedProject) {
  const index = managedProjects.value.findIndex((item) => item.id === project.id)
  managedProjects.value = index === -1
    ? [...managedProjects.value, project]
    : managedProjects.value.map((item) => item.id === project.id ? project : item)
}

async function refreshEnvironment() {
  environmentChecking.value = true
  environmentError.value = ''
  try {
    environmentTools.value = await requireLauncherBridge().environment.check()
    for (const tool of environmentTools.value) {
      const selectedVersion = environmentSelectedVersions.value[tool.name]
      if (!selectedVersion || !tool.installVersions.includes(selectedVersion)) {
        environmentSelectedVersions.value[tool.name] = tool.defaultInstallVersion
      }
    }
  } catch (error) {
    environmentError.value = getErrorMessage(error)
  } finally {
    environmentChecking.value = false
  }
}

function stopLogStream() {
  ++logRequestId
  removeLogListener?.()
  removeLogListener = undefined
  logsLoading.value = false
}

async function clearLogs() {
  if (selectedLogSource.value !== 'launcher' || logsClearing.value) return
  stopLogStream()
  const requestId = logRequestId
  logsClearing.value = true
  logsError.value = ''
  try {
    await requireLauncherBridge().logs.clear()
    if (requestId === logRequestId && selectedLogSource.value === 'launcher') currentLog.value = { content: '' }
  } catch (error) {
    if (requestId === logRequestId && selectedLogSource.value === 'launcher') messageHost.value?.error(getErrorMessage(error))
  } finally {
    logsClearing.value = false
  }
}

async function refreshLogs() {
  stopLogStream()
  const requestId = ++logRequestId
  const source = selectedLogSource.value
  logsLoading.value = true
  logsError.value = ''
  currentLog.value = { content: '' }
  try {
    if (source !== 'launcher') {
      removeLogListener = requireLauncherBridge().logs.watch(source, (update) => {
        if (requestId !== logRequestId || source !== selectedLogSource.value) return
        logsLoading.value = false
        if (update.log) {
          currentLog.value = update.log
          logsError.value = ''
        } else if (update.error) {
          logsError.value = getErrorMessage(new Error(update.error))
        }
      })
      return
    }
    const result = await requireLauncherBridge().logs.read()
    if (requestId === logRequestId && source === selectedLogSource.value) currentLog.value = result
  } catch (error) {
    if (requestId === logRequestId && source === selectedLogSource.value) logsError.value = getErrorMessage(error)
  } finally {
    if (requestId === logRequestId && (source === 'launcher' || !removeLogListener)) logsLoading.value = false
  }
}

async function saveEnvironmentMode(mode: LauncherSettings['environmentMode']) {
  if (environmentModeSaving.value || environmentInstalling.value !== null) return
  environmentModeSaving.value = true
  try {
    await queueSettingsSave({ environmentMode: mode })
    await refreshEnvironment()
  } catch {
    messageHost.value?.error(t.value.settingsSaveFailed)
  } finally {
    environmentModeSaving.value = false
  }
}

function confirmEnvironmentUninstall(tool: EnvironmentTool) {
  if (!tool.managedInstalled || environmentInstalling.value !== null || !dialogHost.value) return
  dialogHost.value.warning({
    title: environmentActionsText.value.uninstall,
    content: environmentActionsText.value.uninstallConfirm.replace('{tool}', tool.name),
    positiveText: environmentActionsText.value.uninstall,
    negativeText: t.value.cancel,
    onPositiveClick: async () => {
      environmentInstalling.value = tool.name
      try {
        environmentTools.value = await requireLauncherBridge().environment.uninstall({ name: tool.name })
        messageHost.value?.success(environmentActionsText.value.uninstallSuccess.replace('{tool}', tool.name))
      } catch (error) {
        messageHost.value?.error(getErrorMessage(error))
        return false
      } finally {
        environmentInstalling.value = null
      }
    },
  })
}

function environmentVersionOptions(tool: EnvironmentTool) {
  return tool.installVersions.map((version) => ({ label: version, value: version }))
}

function isEnvironmentInstalling(tool: EnvironmentTool) {
  return environmentInstalling.value === tool.name
}

async function installEnvironmentTool(tool: EnvironmentTool) {
  if (tool.installed || environmentMode.value === 'system' || environmentChecking.value || environmentInstalling.value !== null) return
  const version = environmentSelectedVersions.value[tool.name] ?? tool.defaultInstallVersion
  environmentInstalling.value = tool.name
  environmentError.value = ''
  try {
    const installedTool = await requireLauncherBridge().environment.install({ name: tool.name, version })
    environmentTools.value = environmentTools.value.map((item) => item.name === tool.name ? installedTool : item)
    messageHost.value?.success(environmentActionsText.value.installSuccess.replace('{tool}', tool.name))
  } catch (error) {
    messageHost.value?.error(getErrorMessage(error))
  } finally {
    environmentInstalling.value = null
  }
}

async function trackProjectOperation<T>(operation: ProjectOperation, action: (requestId: string) => Promise<T>): Promise<T> {
  const requestId = crypto.randomUUID()
  progressOperation.value = operation
  progressStatus.value = 'running'
  operationProgress.value = { requestId, stage: projectOperationSteps[operation][0] }
  try {
    removeProjectProgressListener = requireLauncherBridge().projects.onProgress((progress) => {
      if (progress.requestId === requestId) operationProgress.value = progress
    })
    const result = await action(requestId)
    progressStatus.value = 'success'
    return result
  } catch (error) {
    progressStatus.value = 'error'
    throw error
  } finally {
    removeProjectProgressListener?.()
    removeProjectProgressListener = undefined
  }
}

function openNewProjectModal(mode: 'local' | 'cloud' | null = null) {
  if (actionInProgress.value) return
  operationProgress.value = null
  projectCreationMode.value = mode
  projectError.value = ''
  selectedLocalProject.value = null
  downloadDirectory.value = ''
  downloadReleaseTag.value = ''
  projectReleases.value = []
  releasesError.value = ''
  releasesLoading.value = false
  releasesRequestId += 1
  cloudProjectName.value = ''
  cloudProjectUrl.value = ''
  cloudAccessToken.value = ''
  showNewProjectModal.value = true
}

async function chooseLocalProject() {
  projectError.value = ''
  try {
    selectedLocalProject.value = await requireLauncherBridge().projects.chooseLocal()
  } catch (error) {
    projectError.value = getErrorMessage(error)
  }
}

async function addLocalProject() {
  if (!selectedLocalProject.value) return
  actionInProgress.value = true
  projectError.value = ''
  try {
    const project = await requireLauncherBridge().projects.addLocal(selectedLocalProject.value.projectPath)
    upsertManagedProject(project)
    showNewProjectModal.value = false
  } catch (error) {
    projectError.value = getErrorMessage(error)
  } finally {
    actionInProgress.value = false
  }
}

function openDownloadProject() {
  projectCreationMode.value = 'download'
  void loadProjectReleases()
}

async function loadProjectReleases() {
  if (releasesLoading.value) return
  const requestId = ++releasesRequestId
  releasesLoading.value = true
  releasesError.value = ''
  projectReleases.value = []
  try {
    const result = await requireLauncherBridge().projects.releases()
    if (requestId !== releasesRequestId) return
    projectReleases.value = result
  } catch (error) {
    if (requestId === releasesRequestId) releasesError.value = getErrorMessage(error)
  } finally {
    if (requestId === releasesRequestId) releasesLoading.value = false
  }
}

async function chooseDownloadDirectory() {
  projectError.value = ''
  try {
    downloadDirectory.value = await requireLauncherBridge().projects.chooseDownloadDirectory() ?? ''
  } catch (error) {
    projectError.value = getErrorMessage(error)
  }
}

async function downloadProject() {
  if (actionInProgress.value || !downloadDirectory.value || !downloadProjectName.value.trim()) return
  actionInProgress.value = true
  projectError.value = ''
  try {
    const project = await trackProjectOperation('download', (requestId) => requireLauncherBridge().projects.download({ parentPath: downloadDirectory.value, name: downloadProjectName.value.trim(), requestId, releaseTag: downloadReleaseTag.value || undefined }))
    upsertManagedProject(project)
  } catch (error) {
    projectError.value = getErrorMessage(error)
  } finally {
    actionInProgress.value = false
  }
}

async function connectCloudProject() {
  if (!cloudProjectName.value.trim() || !cloudProjectUrl.value.trim()) return
  actionInProgress.value = true
  projectError.value = ''
  try {
    const project = await requireLauncherBridge().projects.connectCloud({ name: cloudProjectName.value.trim(), url: cloudProjectUrl.value.trim(), accessToken: cloudAccessToken.value || undefined })
    upsertManagedProject(project)
    showNewProjectModal.value = false
  } catch (error) {
    projectError.value = getErrorMessage(error)
  } finally {
    actionInProgress.value = false
  }
}

async function startProject(id: string) {
  if (actionInProgress.value) return
  deploymentProjectName.value = managedProjects.value.find((project) => project.id === id)?.name ?? ''
  showDeploymentProgress.value = true
  actionInProgress.value = true
  projectActionId.value = id
  projectError.value = ''
  try {
    await trackProjectOperation('deploy', (requestId) => requireLauncherBridge().projects.start(id, requestId))
    await refreshManagedProjects()
    messageHost.value?.success(projectActionText.value.started)
  } catch (error) {
    projectError.value = getErrorMessage(error)
  } finally {
    projectActionId.value = null
    actionInProgress.value = false
  }
}

async function stopProject(id: string) {
  actionInProgress.value = true
  projectActionId.value = id
  projectError.value = ''
  try {
    await requireLauncherBridge().projects.stop(id)
    await refreshManagedProjects()
    messageHost.value?.success(projectActionText.value.stopped)
  } catch (error) {
    messageHost.value?.error(getErrorMessage(error))
  } finally {
    projectActionId.value = null
    actionInProgress.value = false
  }
}

async function openWebuiProject(id: string) {
  projectError.value = ''
  try {
    await requireLauncherBridge().projects.open(id)
  } catch (error) {
    messageHost.value?.error(getErrorMessage(error))
  }
}

async function openProjectFolder(id: string) {
  projectError.value = ''
  try {
    await requireLauncherBridge().projects.openFolder(id)
  } catch (error) {
    messageHost.value?.error(getErrorMessage(error))
  }
}

function openProjectSettings(project: ManagedProject) {
  projectError.value = ''
  editingProject.value = project
  projectSettingsName.value = project.name
  projectSettingsHost.value = project.type === 'local' ? project.host ?? '0.0.0.0' : '0.0.0.0'
  projectSettingsPort.value = project.type === 'local' ? project.port ?? 5267 : null
  projectSettingsUrl.value = project.type === 'cloud' ? project.url ?? '' : ''
  projectSettingsAccessToken.value = ''
  projectSettingsLoadedAccessToken.value = null
  projectSettingsLaunchArgs.value = (project.launchArgs ?? []).map(formatLaunchArgument).join(' ')
  projectSettingsEnvironmentVariables.value = formatEnvironmentVariables(project.environmentVariables ?? {})
  showProjectSettingsModal.value = true
  if (project.type === 'cloud' && project.hasSavedAccessToken) void loadProjectSettingsAccessToken(project)
}

async function loadProjectSettingsAccessToken(project: ManagedProject) {
  try {
    const accessToken = await requireLauncherBridge().projects.getAccessToken(project.id)
    if (!showProjectSettingsModal.value || editingProject.value?.id !== project.id) return
    projectSettingsAccessToken.value = accessToken
    projectSettingsLoadedAccessToken.value = accessToken
  } catch (error) {
    projectError.value = getErrorMessage(error)
  }
}

function formatLaunchArgument(argument: string) {
  if (argument && !/[\s'"\\]/.test(argument)) return argument
  if (!argument.includes("'")) return `'${argument}'`
  return `"${argument.replace(/(["\\])/g, '\\$1')}"`
}

function parseProjectSettingsLaunchArgs() {
  const args: string[] = []
  let argument = ''
  let quote: '"' | "'" | null = null
  let hasArgument = false
  const input = projectSettingsLaunchArgs.value
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]
    if (quote) {
      if (character === quote) {
        quote = null
      } else if (quote === '"' && character === '\\' && (input[index + 1] === '"' || input[index + 1] === '\\')) {
        argument += input[index + 1]
        index += 1
      } else {
        argument += character
      }
      hasArgument = true
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      hasArgument = true
    } else if (/\s/.test(character)) {
      if (hasArgument) {
        args.push(argument)
        argument = ''
        hasArgument = false
      }
    } else if (character === '\\' && (input[index + 1] === '"' || input[index + 1] === "'" || input[index + 1] === '\\' || /\s/.test(input[index + 1] ?? ''))) {
      argument += input[index + 1]
      index += 1
      hasArgument = true
    } else {
      argument += character
      hasArgument = true
    }
  }
  if (quote) throw new Error('PROJECT_LAUNCH_ARGUMENTS_INVALID')
  if (hasArgument) args.push(argument)
  return args
}

function parseProjectSettingsEnvironmentVariables() {
  try {
    return parseEnvironmentVariables(projectSettingsEnvironmentVariables.value, window.kiraLauncher?.platform === 'win32')
  } catch {
    throw new Error('PROJECT_ENVIRONMENT_VARIABLES_INVALID')
  }
}

async function saveProjectSettings() {
  const project = editingProject.value
  if (!project) return
  projectSettingsSaving.value = true
  projectError.value = ''
  try {
    const updatedProject = project.type === 'local'
      ? await requireLauncherBridge().projects.update({ id: project.id, name: projectSettingsName.value, host: projectSettingsHost.value, port: projectSettingsPort.value, launchArgs: parseProjectSettingsLaunchArgs(), environmentVariables: parseProjectSettingsEnvironmentVariables() })
      : await requireLauncherBridge().projects.update({ id: project.id, name: projectSettingsName.value, url: projectSettingsUrl.value, accessToken: projectSettingsAccessToken.value === projectSettingsLoadedAccessToken.value ? undefined : projectSettingsAccessToken.value || undefined })
    upsertManagedProject(updatedProject)
    showProjectSettingsModal.value = false
  } catch (error) {
    projectError.value = getErrorMessage(error)
  } finally {
    projectSettingsSaving.value = false
  }
}

function removeManagedProject(project: ManagedProject) {
  const confirmation = projectActionText.value.confirmRemove.replace('{name}', project.name)
  dialogHost.value?.warning({
    title: projectActionText.value.remove,
    content: confirmation,
    positiveText: projectActionText.value.remove,
    negativeText: t.value.cancel,
    onPositiveClick: () => { void confirmRemoveManagedProject(project) },
  })
}

async function confirmRemoveManagedProject(project: ManagedProject) {
  actionInProgress.value = true
  projectError.value = ''
  try {
    await requireLauncherBridge().projects.remove(project.id)
    managedProjects.value = managedProjects.value.filter((item) => item.id !== project.id)
    startedProjectIds.value = startedProjectIds.value.filter((id) => id !== project.id)
  } catch (error) {
    messageHost.value?.error(getErrorMessage(error))
  } finally {
    actionInProgress.value = false
  }
}

async function restoreSettings() {
  const savedSettings = await window.kiraLauncher?.settings.load()
  startupSupported.value = await window.kiraLauncher?.settings.startupSupported() ?? false
  if (savedSettings) {
    themeMode.value = savedSettings.themeMode
    themeColor.value = savedSettings.themeColor
    language.value = savedSettings.language
    webuiOpenMode.value = savedSettings.webuiOpenMode
    globalEnvironmentVariables.value = savedSettings.environmentVariables
    globalEnvironmentDraft.value = formatEnvironmentVariables(savedSettings.environmentVariables)
    environmentMode.value = savedSettings.environmentMode
    closeAction.value = savedSettings.closeAction
    closeReminder.value = savedSettings.closeReminder
    persistInstanceState.value = savedSettings.persistInstanceState
    launchAtLogin.value = savedSettings.launchAtLogin
    startMinimized.value = savedSettings.startMinimized
    autoUpdate.value = savedSettings.autoUpdate
    autoDownloadUpdate.value = savedSettings.autoDownloadUpdate
  }
  settingsReady.value = true
}

function queueSettingsSave(overrides: Partial<Pick<LauncherSettings, 'launchAtLogin' | 'startMinimized' | 'persistInstanceState' | 'environmentMode' | 'environmentVariables'>> = {}) {
  const save = settingsSaveQueue.then(async () => {
    const saved = await requireLauncherBridge().settings.save({
      environmentVariables: { ...globalEnvironmentVariables.value },
      environmentMode: environmentMode.value,
      themeMode: themeMode.value,
      themeColor: themeColor.value,
      language: language.value,
      webuiOpenMode: webuiOpenMode.value,
      closeAction: closeAction.value as LauncherSettings['closeAction'],
      closeReminder: closeReminder.value,
      persistInstanceState: persistInstanceState.value,
      autoUpdate: autoUpdate.value,
      autoDownloadUpdate: autoDownloadUpdate.value,
      launchAtLogin: launchAtLogin.value,
      startMinimized: startMinimized.value,
      ...overrides,
    })
    globalEnvironmentVariables.value = saved.environmentVariables
    environmentMode.value = saved.environmentMode
    launchAtLogin.value = saved.launchAtLogin
    startMinimized.value = saved.startMinimized
    persistInstanceState.value = saved.persistInstanceState
  })
  settingsSaveQueue = save.catch(() => undefined)
  return save
}

async function saveGlobalEnvironmentVariables() {
  if (globalEnvironmentSaving.value) return
  let variables: Record<string, string>
  try {
    variables = parseEnvironmentVariables(globalEnvironmentDraft.value, window.kiraLauncher?.platform === 'win32')
  } catch {
    messageHost.value?.error(globalEnvironmentText.value.invalid)
    return
  }
  globalEnvironmentSaving.value = true
  try {
    await queueSettingsSave({ environmentVariables: variables })
    messageHost.value?.success(globalEnvironmentText.value.saved)
  } catch {
    messageHost.value?.error(t.value.settingsSaveFailed)
  } finally {
    globalEnvironmentSaving.value = false
  }
}

async function saveBehaviorSettings(startup: Partial<Pick<LauncherSettings, 'launchAtLogin' | 'startMinimized' | 'persistInstanceState'>>) {
  startupSaving.value = true
  try {
    await queueSettingsSave(startup)
  } catch {
    messageHost.value?.error(t.value.settingsSaveFailed)
  } finally {
    startupSaving.value = false
  }
}

watch([themeMode, themeColor, language, webuiOpenMode, closeAction, closeReminder, autoUpdate, autoDownloadUpdate], () => {
  if (!settingsReady.value || !window.kiraLauncher) return
  void queueSettingsSave().catch(() => messageHost.value?.error(t.value.settingsSaveFailed))
})

watch([filteredLog, logOutput], () => {
  const output = logOutput.value
  if (output) output.scrollTop = output.scrollHeight
}, { flush: 'post' })

watch(selectedLogSource, () => {
  stopLogStream()
  currentLog.value = { content: '' }
  logsError.value = ''
  if (activeView.value === 'logs') void refreshLogs()
})

watch(logSourceOptions, (options) => {
  if (!options.some((option) => option.value === selectedLogSource.value)) selectedLogSource.value = 'launcher'
})

watch(activeView, (view) => {
  stopLogStream()
  if (view === 'logs') void refreshLogs()
})

watch([activeView, managedProjects, startedProjectIds], ([view, projects], _previous, onCleanup) => {
  projectUpgradeChecks.value.clear()
  const api = window.kiraLauncher?.projects
  if (view !== 'projects' || !api) return
  let current = true
  onCleanup(() => { current = false })
  for (const { id } of projects) {
    void api.checkUpgrade(id).then(
      (check) => { if (current) projectUpgradeChecks.value.set(id, { check }) },
      (error: unknown) => { if (current) projectUpgradeChecks.value.set(id, { error }) },
    )
  }
})

let runtimeTimer: number | undefined
let removeUpdateStatusListener: (() => void) | undefined
let removeProjectChangeListener: (() => void) | undefined

onMounted(() => {
  systemThemeQuery.addEventListener('change', syncSystemTheme)
  runtimeTimer = window.setInterval(() => { runtimeNow.value = Date.now() }, 1000)
  const updates = window.kiraLauncher?.updates
  let updateStatusReceived = false
  removeUpdateStatusListener = updates?.onStatus((result) => {
    updateStatusReceived = true
    applyLauncherUpdateStatus(result)
  })
  void updates?.getStatus().then((result) => {
    if (result && !updateStatusReceived) applyLauncherUpdateStatus(result)
  })
  removeProjectChangeListener = window.kiraLauncher?.projects.onChanged(() => { void refreshManagedProjects() })
  void restoreSettings()
  void refreshManagedProjects()
  void refreshEnvironment()
})
onBeforeUnmount(() => {
  stopLogStream()
  systemThemeQuery.removeEventListener('change', syncSystemTheme)
  if (runtimeTimer) window.clearInterval(runtimeTimer)
  removeUpdateStatusListener?.()
  removeProjectChangeListener?.()
  removeProjectProgressListener?.()
})
</script>

<template>
  <n-config-provider :theme="isDark ? darkTheme : null" :locale="language === 'zh-CN' ? zhCN : enUS" :theme-overrides="themeOverrides">
    <n-dialog-provider>
    <n-message-provider :container-style="{ top: '48px' }">
      <MessageHost ref="messageHost" />
      <DialogHost ref="dialogHost" />
      <WindowTitleBar :language="language" :dark="isDark" />
      <n-layout has-sider native-scrollbar class="app-layout" :class="{ 'dark-app': isDark }" :style="{ '--accent-color': activePalette.primary }">
      <n-layout-sider bordered collapse-mode="width" :collapsed-width="64" :width="238" show-trigger>
        <div class="brand"><n-icon :component="CubeOutline" size="25" :color="activePalette.primary" /><span>KiraAI Launcher</span></div>
        <n-menu v-model:value="activeView" :options="menuOptions" />
        <div class="sider-bottom"><n-menu v-model:value="activeView" :options="settingsMenu" /></div>
      </n-layout-sider>
      <n-layout native-scrollbar class="right-layout">
        <n-layout-content :native-scrollbar="activeView === 'logs'" class="right-content" content-style="padding: 32px 38px;">
          <template v-if="activeView === 'overview'"><n-space vertical :size="28">
            <div class="page-heading"><div><h1>{{ t.welcome }}</h1><p>{{ t.overviewSub }}</p></div><n-space><n-button @click="activeView = 'projects'"><template #icon><n-icon :component="FolderOpenOutline" /></template>{{ t.openProject }}</n-button><n-button type="primary" @click="openNewProjectModal()"><template #icon><n-icon :component="AddOutline" /></template>{{ t.newProject }}</n-button></n-space></div>
            <n-grid :cols="4" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
              <n-grid-item span="4 s:2 m:1"><n-card size="small"><n-statistic :label="t.totalProjects" :value="managedProjects.length"><template #prefix><n-icon :component="LayersOutline" /></template></n-statistic><template #footer><n-text depth="3">{{ t.managedProjectsSummary }}</n-text></template></n-card></n-grid-item>
              <n-grid-item span="4 s:2 m:1"><n-card size="small"><n-statistic :label="t.activeDeployments" :value="activeDeploymentCount"><template #prefix><n-icon :component="RocketOutline" /></template></n-statistic><template #footer><n-text depth="3">{{ t.activeDeploymentsSummary }}</n-text></template></n-card></n-grid-item>
              <n-grid-item span="4 s:2 m:1"><n-card size="small"><n-statistic :label="t.cloudInstances" :value="cloudProjectCount"><template #prefix><n-icon :component="CloudUploadOutline" /></template></n-statistic><template #footer><n-text depth="3">{{ t.connectedCloudInstances }}</n-text></template></n-card></n-grid-item>
              <n-grid-item span="4 s:2 m:1"><n-card size="small"><n-statistic :label="t.launcherVersion" :value="launcherVersion"><template #prefix><n-icon :component="CodeSlashOutline" /></template></n-statistic><template #footer><n-text depth="3">{{ t.applicationVersion }}</n-text></template></n-card></n-grid-item>
            </n-grid>
            <n-grid :cols="3" :x-gap="16" :y-gap="16" responsive="screen" item-responsive>
              <n-grid-item span="3 m:2"><n-card :title="t.recentManagedProjects" size="small"><template #header-extra><n-button text type="primary" @click="activeView = 'projects'">{{ t.allProjects }}</n-button></template><n-empty v-if="!recentProjects.length" :description="t.noRecentProjects" size="small" /><n-data-table v-else :columns="overviewProjectColumns" :data="recentProjects" :bordered="false" :single-line="false" :row-props="recentProjectRowProps" /></n-card></n-grid-item>
              <n-grid-item span="3 m:1"><n-card :title="t.quickStart" size="small"><n-space vertical :size="12"><n-button block @click="activeView = 'environment'"><template #icon><n-icon :component="HardwareChipOutline" /></template>{{ t.installEnvironment }}</n-button><n-button block :disabled="actionInProgress" @click="openNewProjectModal('local')"><template #icon><n-icon :component="FolderOpenOutline" /></template>{{ t.openLocal }}</n-button><n-button block :disabled="actionInProgress" @click="openNewProjectModal('cloud')"><template #icon><n-icon :component="CloudUploadOutline" /></template>{{ t.connectCloud }}</n-button></n-space></n-card></n-grid-item>
            </n-grid>
          </n-space></template>
          <template v-else-if="activeView === 'projects'"><n-space vertical :size="24"><div class="page-heading"><div><h1>{{ t.projects }}</h1><p>{{ t.manageProjects }}</p></div><n-space><n-button :loading="projectsRefreshing" @click="refreshProjectRuntime"><template #icon><n-icon :component="RefreshOutline" /></template>{{ t.refresh }}</n-button><n-button :disabled="actionInProgress || projectsRefreshing || !managedProjects.length" @click="showProjectBulkUpgrade = true"><template #icon><n-icon :component="DownloadOutline" /></template>{{ projectBulkUpgradeMessages[language].title }}</n-button><n-button type="primary" @click="openNewProjectModal()"><template #icon><n-icon :component="AddOutline" /></template>{{ t.newProject }}</n-button></n-space></div><n-alert v-if="projectError" type="error" :title="t.operationFailed" closable @close="projectError = ''">{{ projectError }}</n-alert><n-card><n-empty v-if="!managedProjects.length" :description="t.noManagedProjects"><template #extra><n-text depth="3">{{ t.noManagedProjectsSub }}</n-text></template><n-button type="primary" @click="openNewProjectModal()">{{ t.newProject }}</n-button></n-empty><n-data-table v-else class="managed-project-table" :columns="managedProjectColumns" :data="managedProjects" table-layout="fixed" :bordered="false" :single-line="false" :scroll-x="1000" /></n-card></n-space></template>
          <template v-else-if="activeView === 'environment'"><n-space vertical :size="24" class="environment-page"><div class="page-heading"><div><h1>{{ t.environment }}</h1><p>{{ t.environmentSub }}</p></div></div><n-text depth="3">{{ t.environmentPreferences.current }}{{ t.environmentPreferences[environmentMode] }}</n-text><n-text v-if="environmentMode === 'system'" depth="3">{{ t.environmentPreferences.globalHint }}</n-text><n-alert v-if="environmentError" type="error" :title="t.operationFailed" closable @close="environmentError = ''">{{ environmentError }}</n-alert><n-grid :cols="3" :x-gap="16" :y-gap="16" responsive="screen" item-responsive><n-grid-item v-for="tool in environmentTools" :key="tool.name" span="3 m:1"><n-card size="small" class="environment-card"><div class="environment-card-content"><n-space justify="space-between" align="center"><n-space align="center"><img class="environment-tool-icon" :src="environmentIcons[tool.name]" alt="" width="24" height="24" /><strong>{{ tool.name }}</strong></n-space><n-tag :type="tool.installed ? 'success' : 'error'" size="small" :bordered="false">{{ tool.installed ? t.installed : t.notInstalled }}</n-tag></n-space><n-space v-if="tool.installed" align="center" :size="8"><n-text depth="3">{{ tool.version || '—' }}</n-text><n-tag v-if="tool.installed && tool.source" :type="tool.source === 'managed' ? 'info' : 'default'" size="small" :bordered="false">{{ t.environmentSources[tool.source] }}</n-tag></n-space><div v-if="tool.installed" class="environment-path"><span>{{ t.environmentPath }}</span><code>{{ tool.path || '—' }}</code></div><div v-if="!tool.installed" class="environment-actions"><n-select v-model:value="environmentSelectedVersions[tool.name]" :options="environmentVersionOptions(tool)" :disabled="tool.installed || environmentMode === 'system' || environmentModeSaving || environmentChecking || environmentInstalling !== null" size="small" /><n-button type="primary" size="small" :loading="isEnvironmentInstalling(tool)" :disabled="tool.installed || environmentMode === 'system' || environmentModeSaving || environmentChecking || environmentInstalling !== null" @click="installEnvironmentTool(tool)">{{ tool.installed ? t.installed : environmentActionsText.install }}</n-button></div><n-button v-if="tool.managedInstalled" type="error" secondary size="small" :disabled="environmentChecking || environmentModeSaving || environmentInstalling !== null" @click="confirmEnvironmentUninstall(tool)">{{ environmentActionsText.uninstall }}</n-button></div></n-card></n-grid-item></n-grid></n-space></template>
          <template v-else-if="activeView === 'logs'">
            <div class="logs-page">
              <div class="page-heading log-page-heading">
                <div><h1>{{ t.logs }}</h1><p>{{ t.logsSub }}</p></div>
                <div class="log-actions">
                  <n-button v-if="selectedLogSource === 'launcher'" :loading="logsClearing" :disabled="logsLoading" @click="clearLogs"><template #icon><n-icon :component="TrashOutline" /></template>{{ t.clearLogs }}</n-button>
                  <n-button :loading="logsLoading" :disabled="logsClearing && selectedLogSource === 'launcher'" @click="refreshLogs"><template #icon><n-icon :component="RefreshOutline" /></template>{{ t.refreshLogs }}</n-button>
                </div>
                <div class="log-level-field">
                  <div class="log-filter-group"><span class="log-level-label">{{ t.logLevel }}</span><n-select v-model:value="selectedLogLevel" class="log-level-select" :options="logLevelOptions" :aria-label="t.logLevel" /></div>
                  <div class="log-filter-group"><span class="log-level-label">{{ t.logSource }}</span><n-select v-model:value="selectedLogSource" class="log-source-select" :options="logSourceOptions" :aria-label="t.logSource" /></div>
                </div>
              </div>
              <n-alert v-if="logsError" type="error" :title="t.operationFailed" closable @close="logsError = ''">{{ logsError }}</n-alert>
              <div v-if="!filteredLog" class="log-empty"><n-empty :description="t.noLogs" size="small" /></div>
              <pre v-else ref="logOutput" class="log-output" tabindex="0" :aria-label="t.logs"><template v-for="(entry, index) in filteredLogEntries" :key="index"><LogEntry :entry="entry" />{{ index < filteredLogEntries.length - 1 ? '\n' : '' }}</template></pre>
            </div>
          </template>
          <template v-else-if="activeView === 'settings'"><n-space vertical :size="30" class="settings-page"><div class="page-heading"><div><h1>{{ t.settings }}</h1><p>{{ t.settingsSub }}</p></div></div>
            <section><h2 class="settings-section-title">{{ t.appearance }}</h2><n-space vertical :size="14"><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><n-icon :component="isDark ? MoonOutline : SunnyOutline" size="22" /><div><h3>{{ t.theme }}</h3><p>{{ t.themeSub }}</p></div></div><n-select v-model:value="themeMode" :options="themeOptions" style="width: 190px" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><span class="palette-dot" :style="{ backgroundColor: activePalette.primary }"></span><div><h3>{{ t.themeColor }}</h3><p>{{ t.themeColorSub }}</p></div></div><n-select v-model:value="themeColor" :options="colorOptions" style="width: 190px" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><n-icon :component="LanguageOutline" size="22" /><div><h3>{{ t.language }}</h3><p>{{ t.languageSub }}</p></div></div><n-select v-model:value="language" :options="languageOptions" style="width: 190px" /></div></n-card></n-space></section>
            <section><h2 class="settings-section-title">{{ t.environmentPreferences.title }}</h2><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><n-icon :component="HardwareChipOutline" size="22" /><div><h3>{{ t.environmentPreferences.mode }}</h3><p>{{ t.environmentPreferences.hint }}</p></div></div><n-select :value="environmentMode" :options="environmentModeOptions" :loading="environmentModeSaving" :disabled="!settingsReady || environmentModeSaving || environmentInstalling !== null" :aria-label="t.environmentPreferences.mode" style="width: 210px; flex-shrink: 0" @update:value="saveEnvironmentMode" /></div></n-card></section>
            <section><h2 class="settings-section-title">{{ t.behavior }}</h2><n-space vertical :size="14">
              <n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.persistInstanceState }}</h3><p>{{ t.persistInstanceStateSub }}</p></div></div><n-switch :value="persistInstanceState" :disabled="!settingsReady || startupSaving" :loading="startupSaving" :aria-label="t.persistInstanceState" @update:value="saveBehaviorSettings({ persistInstanceState: $event })" /></div></n-card>
              <n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.launchAtLogin }}</h3><p>{{ t.launchAtLoginSub }}</p></div></div><n-switch :value="launchAtLogin" :disabled="!settingsReady || !startupSupported || startupSaving" :loading="startupSaving" :aria-label="t.launchAtLogin" @update:value="saveBehaviorSettings({ launchAtLogin: $event })" /></div></n-card>
              <n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.startMinimized }}</h3><p>{{ t.startMinimizedSub }}</p></div></div><n-switch :value="startMinimized" :disabled="!settingsReady || !startupSupported || !launchAtLogin || startupSaving" :aria-label="t.startMinimized" @update:value="saveBehaviorSettings({ startMinimized: $event })" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.webuiOpenMode }}</h3><p>{{ t.webuiOpenModeSub }}</p></div></div><n-select v-model:value="webuiOpenMode" :options="webuiOpenModeOptions" style="width: 210px" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.closeWhen }}</h3><p>{{ t.closeWhenSub }}</p></div></div><n-select v-model:value="closeAction" :options="closeOptions" style="width: 210px" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.closeReminder }}</h3><p>{{ t.closeReminderSub }}</p></div></div><n-switch v-model:value="closeReminder" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.autoUpdate }}</h3><p>{{ t.autoUpdateSub }}</p></div></div><n-switch v-model:value="autoUpdate" /></div></n-card><n-card size="small" class="setting-card"><div class="setting-row"><div class="setting-copy"><div><h3>{{ t.autoDownloadUpdate }}</h3><p>{{ t.autoDownloadUpdateSub }}</p></div></div><n-switch v-model:value="autoDownloadUpdate" /></div></n-card></n-space></section>
            <section><h2 class="settings-section-title">{{ globalEnvironmentText.title }}</h2>
              <n-card size="small" class="setting-card"><n-space vertical :size="14">
                <n-text depth="3">{{ globalEnvironmentText.hint }}</n-text>
                <n-input v-model:value="globalEnvironmentDraft" type="textarea" :autosize="{ minRows: 4, maxRows: 12 }" :placeholder="globalEnvironmentText.placeholder" :aria-label="globalEnvironmentText.title" :disabled="!settingsReady || globalEnvironmentSaving" :spellcheck="false" />
                <n-space justify="end"><n-button type="primary" :loading="globalEnvironmentSaving" :disabled="!settingsReady || globalEnvironmentSaving" @click="saveGlobalEnvironmentVariables">{{ t.save }}</n-button></n-space>
              </n-space></n-card>
            </section>
          </n-space></template>
          <template v-else-if="activeView === 'about'">
            <div class="about-page"><n-card class="about-card" :bordered="false"><n-space vertical align="center" :size="18">
              <img src="/icon.png" class="about-icon" alt="KiraAI Launcher" />
              <div class="about-copy"><h1>{{ aboutText.title }}</h1><p>{{ aboutText.version }} {{ launcherVersion }}</p></div>
              <n-button type="primary" :loading="updateChecking || updateInstalling || updateDownloading" :disabled="updateDownloading" @click="updateAvailable ? installUpdate() : checkForUpdates()">
                <template #icon><n-icon :component="updateAvailable ? DownloadOutline : RefreshOutline" /></template>
                {{ updateDownloading ? aboutText.downloading : updateInstalling ? aboutText.updating : updateChecking ? aboutText.checking : updateCheckResult?.downloaded ? aboutText.restartNow : updateAvailable ? aboutText.updateNow : aboutText.check }}
              </n-button>
              <div v-if="updateCheckResult && updateCheckResult.downloadProgress !== null" class="about-download-progress">
                <n-text depth="3" role="status">{{ updateCheckResult.downloadFailed ? aboutText.downloadFailed : updateCheckResult.downloaded ? aboutText.downloaded : aboutText.downloading }}</n-text>
                <n-progress type="line" :percentage="Math.floor(updateCheckResult.downloadProgress)" :status="updateCheckResult.downloadFailed ? 'error' : updateCheckResult.downloaded ? 'success' : 'default'" :processing="updateDownloading" :aria-label="aboutText.downloading" />
              </div>
              <LauncherReleaseNotes v-if="updateCheckResult?.updateAvailable" :title="aboutText.releaseNotes" :version="updateCheckResult.latestVersion" :markdown="updateCheckResult.releaseNotes" :empty-text="aboutText.noReleaseNotes" @open-link="openReleaseNotesLink" />
              <n-alert v-if="updateCheckError" type="error" :show-icon="false" class="about-update-result">{{ updateCheckError }}</n-alert>
            </n-space></n-card></div>
          </template>
          <template v-else><div class="placeholder"><n-empty :description="`${viewTitle} ${t.moduleComing}`" size="large"><template #icon><n-icon :component="RocketOutline" /></template><n-button type="primary" @click="activeView = 'overview'">{{ t.backOverview }}</n-button></n-empty></div></template>
        </n-layout-content>
      </n-layout>
      </n-layout>
      <ProjectBulkUpgrade @open-link="openReleaseNotesLink" :show="showProjectBulkUpgrade || singleProjectUpgrade !== null" :projects="managedProjects" :single-project="singleProjectUpgrade ?? undefined" :language="language" :format-error="getProjectUpgradeErrorMessage" @close="showProjectBulkUpgrade = false; singleProjectUpgrade = null" @checked="(id, result) => projectUpgradeChecks.set(id, result)" @finished="refreshManagedProjects" />
      <n-modal v-model:show="showNewProjectModal" preset="card" :title="projectCreationMode === 'download' ? progressText.downloadTitle : t.newProjectTitle" class="project-modal" content-scrollable :mask-closable="!actionInProgress" :closable="!actionInProgress" :close-on-esc="!actionInProgress">
      <n-space v-if="projectCreationMode === null" vertical :size="12"><n-text depth="3">{{ t.chooseProjectMethod }}</n-text><div class="project-source-grid"><button class="project-source-option" type="button" @click="projectCreationMode = 'local'"><n-icon :component="FolderOpenOutline" :color="activePalette.primary" size="26" /><strong>{{ t.localProject }}</strong><span>{{ t.localProjectSub }}</span></button><button class="project-source-option" type="button" @click="openDownloadProject"><n-icon :component="DownloadOutline" :color="activePalette.primary" size="26" /><strong>{{ t.downloadProject }}</strong><span>{{ t.downloadProjectSub }}</span></button><button class="project-source-option" type="button" @click="projectCreationMode = 'cloud'"><n-icon :component="CloudOutline" :color="activePalette.primary" size="26" /><strong>{{ t.cloudProject }}</strong><span>{{ t.cloudProjectSub }}</span></button></div></n-space>
      <n-space v-else-if="projectCreationMode === 'local'" vertical :size="18"><div><strong>{{ t.selectLocalProject }}</strong><p class="modal-hint">{{ t.selectLocalHint }}</p></div><n-button block @click="chooseLocalProject"><template #icon><n-icon :component="FolderOpenOutline" /></template>{{ t.selectLocalProject }}</n-button><n-alert v-if="selectedLocalProject" type="success" :show-icon="false">{{ t.selectedDirectory }}：{{ selectedLocalProject.projectPath }}</n-alert><n-alert v-if="projectError" type="error" :show-icon="false">{{ projectError }}</n-alert><n-space justify="end"><n-button :disabled="actionInProgress" @click="projectCreationMode = null">{{ t.back }}</n-button><n-button type="primary" :disabled="!selectedLocalProject" :loading="actionInProgress" @click="addLocalProject">{{ t.manage }}</n-button></n-space></n-space>
      <n-space v-else-if="projectCreationMode === 'download'" vertical :size="18">
        <n-form v-if="!operationProgress || progressStatus === 'error'" label-placement="top" :disabled="actionInProgress">
          <n-form-item :label="t.releaseSelection.version">
            <n-space vertical style="width: 100%">
              <n-select v-model:value="downloadReleaseTag" :options="releaseOptions" :loading="releasesLoading" :disabled="actionInProgress" filterable />
              <n-text v-if="releasesError" type="warning">{{ releasesError }}</n-text>
              <n-button v-if="releasesError" size="small" :loading="releasesLoading" :disabled="actionInProgress || releasesLoading" @click="loadProjectReleases">{{ t.releaseSelection.retry }}</n-button>
            </n-space>
          </n-form-item>
          <n-form-item :label="t.downloadDirectory"><n-input :value="downloadDirectory" readonly :placeholder="t.chooseDirectory"><template #suffix><n-button text type="primary" :disabled="actionInProgress" @click="chooseDownloadDirectory">{{ t.chooseDirectory }}</n-button></template></n-input></n-form-item>
          <n-form-item :label="t.projectName"><n-input v-model:value="downloadProjectName" :placeholder="t.projectName" /><template #feedback>{{ t.projectNameHint }}</template></n-form-item>
        </n-form>
        <ProjectOperationProgress v-if="operationProgress && progressOperation === 'download'" operation="download" :progress="operationProgress" :status="progressStatus" :language="language"><template #error>{{ projectError }}</template></ProjectOperationProgress>
        <n-alert v-else-if="projectError" type="error" :show-icon="false">{{ projectError }}</n-alert>
        <n-space justify="end">
          <n-button v-if="operationProgress && progressStatus === 'success'" type="primary" @click="showNewProjectModal = false">{{ progressText.close }}</n-button>
          <template v-else>
            <n-button :disabled="actionInProgress" @click="projectCreationMode = null; operationProgress = null">{{ t.back }}</n-button>
            <n-button type="primary" :disabled="actionInProgress || !downloadDirectory || !downloadProjectName.trim()" :loading="actionInProgress" @click="downloadProject">{{ t.downloadAndDeploy }}</n-button>
          </template>
        </n-space>
      </n-space>
      <n-space v-else vertical :size="18"><n-form label-placement="top"><n-form-item :label="t.cloudName"><n-input v-model:value="cloudProjectName" :placeholder="t.cloudName" /></n-form-item><n-form-item :label="t.cloudUrl"><n-input v-model:value="cloudProjectUrl" placeholder="https://kira.example.com" /></n-form-item><n-form-item :label="cloudConnectionText.accessToken"><n-input v-model:value="cloudAccessToken" type="password" show-password-on="click" autocomplete="off" /><template #feedback>{{ cloudConnectionText.accessTokenHint }}</template></n-form-item></n-form><p class="modal-hint">{{ t.cloudHint }}</p><n-alert v-if="projectError" type="error" :show-icon="false">{{ projectError }}</n-alert><n-space justify="end"><n-button :disabled="actionInProgress" @click="projectCreationMode = null">{{ t.back }}</n-button><n-button type="primary" :disabled="!cloudProjectName.trim() || !cloudProjectUrl.trim()" :loading="actionInProgress" @click="connectCloudProject">{{ t.connectInstance }}</n-button></n-space></n-space>
      </n-modal>
      <n-modal v-model:show="showDeploymentProgress" preset="card" :title="progressText.deployTitle + ' · ' + deploymentProjectName" class="project-modal" content-scrollable :mask-closable="!actionInProgress" :closable="!actionInProgress" :close-on-esc="!actionInProgress">
        <ProjectOperationProgress v-if="operationProgress && progressOperation === 'deploy'" operation="deploy" :progress="operationProgress" :status="progressStatus" :language="language"><template #error>{{ projectError }}</template></ProjectOperationProgress>
        <template #action><n-space justify="end"><n-button :disabled="actionInProgress" @click="showDeploymentProgress = false">{{ progressText.close }}</n-button></n-space></template>
      </n-modal>
      <n-modal v-model:show="showProjectSettingsModal" preset="card" :title="t.projectSettings" class="project-modal project-settings-modal" content-scrollable :mask-closable="!projectSettingsSaving">
        <n-space v-if="editingProject" vertical :size="18"><p class="modal-hint">{{ t.projectSettingsSub }}</p><n-form label-placement="top"><n-form-item :label="t.projectName"><n-input v-model:value="projectSettingsName" :placeholder="t.projectName" /></n-form-item><template v-if="editingProject.type === 'local'"><n-form-item :label="t.webuiHost"><n-input v-model:value="projectSettingsHost" placeholder="0.0.0.0" autocomplete="off" /><template #feedback>{{ t.webuiHostSub }}</template></n-form-item><n-form-item :label="t.webuiPort"><n-input-number v-model:value="projectSettingsPort" :min="1" :max="65535" :show-button="false" style="width: 100%" /><template #feedback>{{ t.webuiPortSub }}</template></n-form-item><n-collapse class="project-advanced-settings"><n-collapse-item :title="projectAdvancedSettingsText.title" name="advanced"><p class="modal-hint">{{ projectAdvancedSettingsText.subtitle }}</p><n-form-item :label="projectAdvancedSettingsText.launchArgs"><n-input v-model:value="projectSettingsLaunchArgs" placeholder="--env dev" /><template #feedback>{{ projectAdvancedSettingsText.launchArgsHint }}</template></n-form-item><n-form-item :label="projectAdvancedSettingsText.environmentVariables"><n-input v-model:value="projectSettingsEnvironmentVariables" type="textarea" :autosize="{ minRows: 3, maxRows: 8 }" /><template #feedback>{{ projectAdvancedSettingsText.environmentVariablesHint }}</template></n-form-item></n-collapse-item></n-collapse></template><template v-else><n-form-item :label="t.cloudUrl"><n-input v-model:value="projectSettingsUrl" placeholder="https://kira.example.com" /><template #feedback>{{ t.cloudUrlSub }}</template></n-form-item><n-form-item class="project-settings-token" :label="cloudConnectionText.accessToken"><n-input v-model:value="projectSettingsAccessToken" type="password" show-password-on="click" autocomplete="off" /><template #feedback>{{ hasSavedCloudAccessToken ? cloudConnectionText.accessTokenSavedHint : cloudConnectionText.accessTokenUpdateHint }}</template></n-form-item></template></n-form><n-alert v-if="projectError" type="error" :show-icon="false">{{ projectError }}</n-alert><n-space justify="end"><n-button :disabled="projectSettingsSaving" @click="showProjectSettingsModal = false">{{ t.cancel }}</n-button><n-button type="primary" :disabled="!projectSettingsName.trim() || (editingProject.type === 'local' ? !projectSettingsHost.trim() || projectSettingsPort === null : !projectSettingsUrl.trim())" :loading="projectSettingsSaving" @click="saveProjectSettings">{{ t.save }}</n-button></n-space></n-space>
        <template #action><n-space justify="end"><n-button :disabled="projectSettingsSaving" @click="showProjectSettingsModal = false">{{ t.cancel }}</n-button><n-button type="primary" :disabled="!projectSettingsName.trim() || (editingProject?.type === 'local' ? !projectSettingsHost.trim() || projectSettingsPort === null : !projectSettingsUrl.trim())" :loading="projectSettingsSaving" @click="saveProjectSettings">{{ t.save }}</n-button></n-space></template>
      </n-modal>
    </n-message-provider>
    </n-dialog-provider>
  </n-config-provider>
</template>
