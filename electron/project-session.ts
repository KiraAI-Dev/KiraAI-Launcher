import { app } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export type ProjectSession = Record<string, { running: boolean }>

function sessionPath(): string {
  return path.join(app.getPath('userData'), 'project-session.json')
}

function sanitizeProjectSession(value: unknown): ProjectSession {
  if (Array.isArray(value)) {
    const projects: ProjectSession = {}
    for (const id of value) {
      if (typeof id === 'string' && id.length > 0) projects[id] = { running: true }
    }
    return projects
  }

  if (typeof value !== 'object' || value === null || !('projects' in value)) return {}
  const rawProjects = (value as { projects?: unknown }).projects
  if (typeof rawProjects !== 'object' || rawProjects === null || Array.isArray(rawProjects)) return {}

  const projects: ProjectSession = {}
  for (const [id, state] of Object.entries(rawProjects)) {
    if (id.length === 0 || typeof state !== 'object' || state === null || Array.isArray(state)) continue
    if ((state as { running?: unknown }).running === true) projects[id] = { running: true }
    else if ((state as { running?: unknown }).running === false) projects[id] = { running: false }
  }
  return projects
}

export async function loadProjectSession(): Promise<ProjectSession> {
  let value: unknown
  try {
    value = JSON.parse(await fs.readFile(sessionPath(), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  return sanitizeProjectSession(value)
}

export async function saveProjectSession(projects: ProjectSession): Promise<void> {
  const file = sessionPath()
  const temporaryFile = file + '.tmp'
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(temporaryFile, JSON.stringify({ projects }, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 })
  await fs.rename(temporaryFile, file)
}
