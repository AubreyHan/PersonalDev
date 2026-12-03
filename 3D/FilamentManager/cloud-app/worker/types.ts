export interface Env {
  DB: D1Database;
  ADMIN_PASSWORD: string;
  JWT_SECRET: string;
  INGEST_API_TOKEN: string;
  ASSETS?: Fetcher;
}

export type SpoolStatus = 'unopened' | 'in_use' | 'opened' | 'empty';

export type SlotBindingMode = 'none' | 'auto_rfid' | 'manual';

export type PrintJobStatus = 'finished' | 'failed' | 'cancelled';

export type UsageSource = '3mf' | 'ams_estimate' | 'manual';

export interface SessionPayload {
  sub: 'admin';
  iat: number;
  exp: number;
  pwd_ver: string;
}

export interface AppVariables {
  session?: SessionPayload;
}

export interface AppEnv {
  Bindings: Env;
  Variables: AppVariables;
}
