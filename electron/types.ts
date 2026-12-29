export const projectOperationSteps = {
  download: ['directory', 'release', 'download', 'extract', 'register'],
  deploy: ['validate', 'packageIndex', 'venv', 'dependencies', 'launch', 'health'],
} as const

export type ProjectOperation = keyof typeof projectOperationSteps
export type ProjectProgressUpdate = {
  stage: (typeof projectOperationSteps)[ProjectOperation][number]
  completed?: number
  total?: number
}
export type ProjectProgress = ProjectProgressUpdate & {
  requestId: string
}
export type ProjectProgressReporter = (progress: ProjectProgressUpdate) => void

export type ProjectRelease = {
  tag: string
  prerelease: boolean
  releaseNotes?: string
}

export type ProjectUpgradeCheck = {
  currentVersion: string
  targetVersion: string
  releaseNotes?: string
  updateAvailable: boolean
  requiresStart?: true
}

export type ProjectUpgradeProgress = {
  phase: 'starting' | 'updating' | 'verifying'
  percentage?: number
}

export type EnvironmentMode = 'auto' | 'system' | 'managed'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ThemeColor = 'blue' | 'purple' | 'green' | 'orange'
export type Language = 'zh-CN' | 'en-US'
export type CloseAction = 'minimize' | 'quit'
export type WebuiOpenMode = 'launcher' | 'browser'
export type ProjectType = 'local' | 'cloud'

export type ManagedProject = {
  id: string
  name: string
  type: ProjectType
  projectPath?: string
  url?: string
  host?: string
  port?: number
  launchArgs?: string[]
  environmentVariables?: Record<string, string>
  hasSavedAccessToken?: boolean
  version?: string
  runtimeStartedAt?: number
  createdAt: string
}

export type StoredProject = Omit<ManagedProject, 'hasSavedAccessToken' | 'version' | 'runtimeStartedAt'> & {
  encryptedAccessToken?: string
}

export type EnvironmentToolName = 'Python' | 'uv' | 'Node.js'

export type EnvironmentTool = {
  name: EnvironmentToolName
  installed: boolean
  managedInstalled: boolean
  source?: 'system' | 'managed'
  version?: string
  path?: string
  installVersions: string[]
  defaultInstallVersion: string
}

export type EnvironmentToolProbe = {
  command: string
  versionArgs: string[]
  pathArgs?: string[]
}

export type EnvironmentToolDefinition = {
  name: EnvironmentToolName
  probes: EnvironmentToolProbe[]
  installVersions: string[]
  defaultInstallVersion: string
}

export type OverviewData = {
  launcherVersion: string
  projects: ManagedProject[]
  activeLocalProjectIds: string[]
}

export type LauncherUpdateCheck = {
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  downloaded: boolean
  downloading: boolean
  downloadProgress: number | null
  downloadFailed: boolean
  releaseUrl: string
  releaseNotes: string
}

export type LogEntry = {
  level: string
  content: string
  time?: string
  displayLevel?: string
  name?: string
  message?: string
  color?: string
}

export type LauncherLog = {
  content: string
  entries?: LogEntry[]
}

export type LauncherSettings = {
  environmentVariables: Record<string, string>
  environmentMode: EnvironmentMode
  themeMode: ThemeMode
  themeColor: ThemeColor
  language: Language
  webuiOpenMode: WebuiOpenMode
  closeAction: CloseAction
  closeReminder: boolean
  persistInstanceState: boolean
  launchAtLogin: boolean
  startMinimized: boolean
  autoUpdate: boolean
  autoDownloadUpdate: boolean
}
