import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import type { Bus } from '../../buses/bus.interface.js';
import type { Report } from '../../reports/report.interface.js';
import type { BusRoute } from '../../routes/route.interface.js';
import type { User } from '../../users/user.interface.js';

export interface PersistedUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: User['role'];
  avatarFilename: string | null;
  createdAt: string;
}

export interface PersistedReport {
  id: string;
  busId: string;
  reporterId: string;
  type: Report['type'];
  description: string;
  photoFilename: string | null;
  status: Report['status'];
  createdAt: string;
}

export interface PersistedAppState {
  version: 1;
  updatedAt: string;
  users: PersistedUser[];
  buses: Bus[];
  customRoutes: BusRoute[];
  reports: PersistedReport[];
}

function emptyState(): PersistedAppState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    users: [],
    buses: [],
    customRoutes: [],
    reports: [],
  };
}

@Injectable()
export class StateStoreService implements OnModuleDestroy {
  private readonly logger = new Logger(StateStoreService.name);
  private readonly enabled: boolean;
  private readonly filePath: string;
  private state: PersistedAppState = emptyState();
  private flushTimer: NodeJS.Timeout | null = null;
  private dirty = false;

  constructor() {
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    const explicit = process.env.STATE_PERSISTENCE_ENABLED;
    this.enabled = explicit === 'true' || (!isTest && explicit !== 'false');
    this.filePath =
      process.env.STATE_PERSISTENCE_PATH?.trim() ||
      join(process.cwd(), 'data', 'runtime', 'state.json');

    if (this.enabled && existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PersistedAppState>;
        this.state = {
          version: 1,
          updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
          users: Array.isArray(raw.users) ? raw.users : [],
          buses: Array.isArray(raw.buses) ? raw.buses : [],
          customRoutes: Array.isArray(raw.customRoutes) ? raw.customRoutes : [],
          reports: Array.isArray(raw.reports) ? raw.reports : [],
        };
        this.logger.log(
          `Restored persisted MVP state from ${this.filePath} (` +
            `${this.state.users.length} users, ${this.state.buses.length} buses, ` +
            `${this.state.customRoutes.length} custom routes, ${this.state.reports.length} reports)`,
        );
      } catch (err) {
        this.logger.warn(
          `Could not parse persisted state at ${this.filePath}; starting clean (${err instanceof Error ? err.message : String(err)})`,
        );
        this.state = emptyState();
      }
    }
  }

  onModuleDestroy(): void {
    this.flushSync();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getFilePath(): string | null {
    return this.enabled ? this.filePath : null;
  }

  getUsers(): User[] {
    return this.state.users.map((u) => ({
      ...u,
      createdAt: new Date(u.createdAt),
    }));
  }

  getBuses(): Bus[] {
    return this.state.buses.map((b) => ({ ...b }));
  }

  getCustomRoutes(): BusRoute[] {
    return this.state.customRoutes.map((r) => ({ ...r }));
  }

  getReports(): Report[] {
    return this.state.reports.map((r) => ({
      ...r,
      createdAt: new Date(r.createdAt),
    }));
  }

  saveUsers(users: User[]): void {
    if (!this.enabled) return;
    this.state.users = users.map((u) => ({
      ...u,
      createdAt: u.createdAt.toISOString(),
    }));
    this.scheduleFlush();
  }

  saveBuses(buses: Bus[]): void {
    if (!this.enabled) return;
    this.state.buses = buses.map((b) => ({ ...b }));
    this.scheduleFlush();
  }

  saveCustomRoutes(routes: BusRoute[]): void {
    if (!this.enabled) return;
    this.state.customRoutes = routes.map((r) => ({ ...r }));
    this.scheduleFlush();
  }

  saveReports(reports: Report[]): void {
    if (!this.enabled) return;
    this.state.reports = reports.map((r) => ({
      ...r,
      createdAt: r.createdAt.toISOString(),
    }));
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (!this.enabled) return;
    this.dirty = true;
    this.state.updatedAt = new Date().toISOString();
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushSync();
    }, 80);
  }

  flushSync(): void {
    if (!this.enabled || !this.dirty) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
      renameSync(tmpPath, this.filePath);
      this.dirty = false;
    } catch (err) {
      this.logger.warn(
        `Failed atomic write to ${this.filePath}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
