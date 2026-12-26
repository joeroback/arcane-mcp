// The parts of Arcane's answers that the tools read. Every field is optional: the
// answers are not validated, and a tool passes on what it does not know.

/** The envelope of most answers. */
export interface Answer<T> {
  data?: T;
  [name: string]: unknown;
}

interface UpdateInfo {
  hasUpdate?: boolean;
}

export interface EnvironmentRow {
  id?: string;
  name?: string;
  status?: string;
  enabled?: boolean;
  connected?: boolean;
  apiUrl?: string;
}

export interface ProjectRow {
  id?: string;
  name?: string;
  status?: string;
  statusReason?: string;
  serviceCount?: number;
  runningCount?: number;
  updateInfo?: UpdateInfo;
  gitOpsManagedBy?: string;
  gitOpsSyncMode?: string;
  isArchived?: boolean;
}

export interface ContainerRow {
  id?: string;
  names?: string[];
  image?: string;
  state?: string;
  status?: string;
  ports?: { publicPort?: number; privatePort?: number; type?: string }[];
  labels?: Record<string, string>;
  updateInfo?: UpdateInfo;
}

export interface ImageRow {
  id?: string;
  repo?: string;
  tag?: string;
  size?: number;
  inUse?: boolean;
  updateInfo?: UpdateInfo;
}

export interface VolumeRow {
  name?: string;
  driver?: string;
  inUse?: boolean;
  size?: number;
  createdAt?: string;
}

export interface NetworkRow {
  id?: string;
  name?: string;
  driver?: string;
  scope?: string;
  inUse?: boolean;
  isDefault?: boolean;
}

export interface RepositoryRow {
  id?: string;
  name?: string;
  [name: string]: unknown;
}

export interface SyncRow {
  id?: string;
  name?: string;
  mode?: string;
  repositoryId?: string;
  repository?: { name?: string };
  branch?: string;
  composePath?: string;
  projectId?: string;
  projectName?: string;
  targetType?: string;
  autoSync?: boolean;
  syncInterval?: number;
  lastSyncStatus?: string;
  lastSyncAt?: string;
  lastSyncCommit?: string;
  lastSyncError?: string;
  backupState?: unknown;
}

export interface Branch {
  name: string;
  isDefault?: boolean;
}
