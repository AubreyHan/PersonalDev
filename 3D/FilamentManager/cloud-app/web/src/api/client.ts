export type SpoolStatus = 'unopened' | 'in_use' | 'opened' | 'empty';

export interface Spool {
  id: number;
  spool_code: string;
  tray_uuid: string | null;
  tag_uid: string | null;
  is_official: number;
  brand: string;
  material: string;
  sub_brand: string;
  tray_info_idx: string;
  color_name: string;
  color_hex: string;
  diameter_mm: number;
  spool_type: 'spooled' | 'refill';
  tare_weight_g: number | null;
  nominal_weight_g: number;
  initial_weight_g: number;
  remaining_weight_g: number;
  weight_needs_verify: number;
  ams_remain_pct: number | null;
  ams_est_g: number | null;
  weight_drift_warning: boolean;
  runout_confirmed: number;
  runout_confirmed_at: string | null;
  status: SpoolStatus;
  loc_printer_id: string | null;
  loc_ams_id: string | null;
  loc_printer: string;
  loc_ams: string;
  loc_slot: string;
  nozzle_temp_min: number | null;
  nozzle_temp_max: number | null;
  bed_temp: number | null;
  drying_temp: number | null;
  drying_time_h: number | null;
  price: number | null;
  purchased_at: string | null;
  notes: string;
  opened_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface WeightLog {
  id: number;
  spool_id: number;
  delta_g: number;
  after_weight_g: number;
  reason: string;
  ref_job_id: number | null;
  created_at: string;
}

export interface SpoolRecentJob {
  usage_id: number;
  used_g: number;
  planned_g: number;
  job_id: number;
  project_id: number;
  project_name: string;
  plate_name: string;
  status: string;
  finished_at: string;
}

export interface AmsSlot {
  printer_id: string;
  ams_id: string;
  slot_id: string;
  is_empty: boolean;
  tray_uuid: string | null;
  spool_id: number | null;
  binding_mode: 'none' | 'auto_rfid' | 'manual';
  raw_material: string;
  raw_color_hex: string;
  remain_pct: number | null;
  updated_at: string;
  is_empty_spool_waiting_removal: boolean;
  spool: {
    id: number;
    spool_code: string;
    brand: string;
    material: string;
    sub_brand: string;
    color_name: string;
    color_hex: string;
    remaining_weight_g: number;
    nominal_weight_g: number | null;
    initial_weight_g: number;
    status: SpoolStatus;
  } | null;
}

export interface AmsUnit {
  printer_id: string;
  ams_id: string;
  name: string;
  name_customized: number;
  slot_count: number;
  temp: number | null;
  humidity: number | null;
  dry_time: number | null;
  updated_at: string;
  slots: AmsSlot[];
}

export interface Printer {
  id: string;
  name: string;
  name_customized: number;
  model: string;
  serial: string;
  last_seen_at: string | null;
  last_gcode_state: string | null;
  last_snapshot_summary: {
    synced_at?: string;
    slot_count?: number;
    created_spools?: string[];
    backfilled_spools?: string[];
    updated_spools?: string[];
    removed_spools?: string[];
  } | null;
  last_sync_error: string | null;
  is_online: boolean;
  ams_units: AmsUnit[];
}

export interface MaterialSummaryItem {
  spool_id: number | null;
  spool_code: string | null;
  material: string;
  color_name?: string;
  color_hex: string;
  used_g: number;
}

export interface ProjectSummary {
  id: number;
  name: string;
  cover_thumbnail: string | null;
  is_organized: boolean;
  job_count: number;
  finished_count: number;
  failed_count: number;
  total_used_g: number;
  total_duration_sec: number;
  last_printed_at: string;
  printer_names: string[];
  material_summary: MaterialSummaryItem[];
  deleted_at: string | null;
  expires_at: string | null;
}

export interface ProjectJobUsage {
  id: number;
  job_id: number;
  spool_id: number | null;
  spool_code: string | null;
  ams_id: string;
  ams_name: string;
  slot_id: string;
  material: string;
  color_name?: string;
  color_hex: string;
  planned_g: number;
  used_g: number;
}

export interface ProjectJob {
  id: number;
  project_id: number;
  printer_id: string;
  printer_name: string;
  plate_name: string;
  gcode_file: string;
  status: 'finished' | 'failed' | 'cancelled';
  progress_pct: number;
  duration_sec: number;
  usage_source: string;
  thumbnail: string | null;
  started_at: string | null;
  finished_at: string;
  total_used_g: number;
  usages: ProjectJobUsage[];
}

export interface ProjectDetail {
  id: number;
  name: string;
  cover_thumbnail: string | null;
  is_organized: boolean;
  job_count: number;
  finished_count: number;
  failed_count: number;
  total_used_g: number;
  total_duration_sec: number;
  material_summary: MaterialSummaryItem[];
  jobs: ProjectJob[];
  deleted_at: string | null;
  expires_at: string | null;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error ?? `请求失败 (${res.status})`));
  }
  return data as T;
}

export const api = {
  auth: {
    me: () => request<{ authenticated: boolean }>('/api/auth/me'),
    login: (password: string) =>
      request<{ ok: boolean }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      }),
    logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
    changePassword: (current_password: string, new_password: string) =>
      request<{ ok: boolean }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password, new_password }),
      }),
  },
  spools: {
    list: (params?: { status?: string; material?: string; search?: string; in_printer?: boolean }) => {
      const qs = new URLSearchParams();
      if (params?.status) qs.set('status', params.status);
      if (params?.material) qs.set('material', params.material);
      if (params?.search) qs.set('search', params.search);
      if (params?.in_printer) qs.set('in_printer', '1');
      const query = qs.toString();
      return request<{ spools: Spool[] }>(`/api/spools${query ? `?${query}` : ''}`);
    },
    get: (id: number) =>
      request<{ spool: Spool; weight_logs: WeightLog[]; recent_jobs: SpoolRecentJob[] }>(`/api/spools/${id}`),
    create: (payload: Record<string, unknown>) =>
      request<{ ok: boolean; spools: Spool[] }>('/api/spools', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    update: (id: number, payload: Record<string, unknown>) =>
      request<{ ok: boolean; spool: Spool }>(`/api/spools/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    reconcileEmpty: (id: number, options?: { forceManualRunout?: boolean }) =>
      request<{
        ok: boolean;
        already_reconciled: boolean;
        manual_override?: boolean;
        old_initial_weight_g: number;
        new_initial_weight_g: number;
        old_remaining_weight_g: number;
        new_remaining_weight_g: number;
        updated_logs_count: number;
      }>(`/api/spools/${id}/reconcile-empty`, {
        method: 'POST',
        ...(options?.forceManualRunout
          ? { body: JSON.stringify({ force_manual_runout: true }) }
          : {}),
      }),
    delete: (id: number) => request<{ ok: boolean }>(`/api/spools/${id}`, { method: 'DELETE' }),
  },
  printers: {
    list: () => request<{ printers: Printer[] }>('/api/printers'),
    rename: (id: string, name: string) =>
      request<{ ok: boolean; name: string; updated_spools_count: number }>(
        `/api/printers/${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        },
      ),
    renameAms: (printerId: string, amsId: string, name: string) =>
      request<{ ok: boolean; name: string; updated_spools_count: number }>(
        `/api/printers/${encodeURIComponent(printerId)}/ams/${encodeURIComponent(amsId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        },
      ),
    bindSlot: (printerId: string, amsId: string, slotId: string, spoolId: number | null) =>
      request<{ ok: boolean }>(
        `/api/printers/${encodeURIComponent(printerId)}/slots/${encodeURIComponent(amsId)}/${encodeURIComponent(slotId)}/bind`,
        {
          method: 'POST',
          body: JSON.stringify({ spool_id: spoolId }),
        },
      ),
  },
  projects: {
    list: () => request<{ projects: ProjectSummary[]; trash_count: number }>('/api/projects'),
    listTrash: () => request<{ projects: ProjectSummary[] }>('/api/projects/trash'),
    get: (id: number) => request<{ project: ProjectDetail }>(`/api/projects/${id}`),
    rename: (id: number, name: string) =>
      request<{ ok: boolean; id: number; name: string }>(`/api/projects/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }),
    softDelete: (id: number) =>
      request<{ ok: boolean; id: number; deleted_at: string; expires_at: string | null }>(
        `/api/projects/${id}`,
        { method: 'DELETE' },
      ),
    restore: (id: number) =>
      request<{ ok: boolean; id: number }>(`/api/projects/${id}/restore`, {
        method: 'POST',
      }),
    permanentDelete: (id: number) =>
      request<{ ok: boolean; id: number }>(`/api/projects/${id}/permanent`, {
        method: 'DELETE',
      }),
    emptyTrash: () =>
      request<{ ok: boolean; deleted_count: number }>('/api/projects/trash', {
        method: 'DELETE',
      }),
    merge: (project_ids: number[], target_name: string) =>
      request<{ ok: boolean; project_id: number }>('/api/projects/merge', {
        method: 'POST',
        body: JSON.stringify({ project_ids, target_name }),
      }),
    detachJob: (jobId: number, payload: { target_project_id?: number; new_project_name?: string }) =>
      request<{ ok: boolean; new_project_id: number }>(`/api/jobs/${jobId}/detach`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    updateUsage: (jobId: number, usageId: number, used_g: number) =>
      request<{ ok: boolean; spool_remaining_g: number | null }>(
        `/api/jobs/${jobId}/usages/${usageId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ used_g }),
        },
      ),
    deleteJob: (jobId: number) =>
      request<{ ok: boolean; project_deleted: boolean; moved_to_trash: boolean }>(
        `/api/jobs/${jobId}`,
        { method: 'DELETE' },
      ),
  },
};
