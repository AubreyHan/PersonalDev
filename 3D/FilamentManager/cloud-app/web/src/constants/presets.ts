export interface MaterialPreset {
  label: string;
  material: string;
  sub_brand: string;
  diameter_mm: number;
  tare_weight_g: number;
  nozzle_temp_min: number;
  nozzle_temp_max: number;
  bed_temp: number;
  drying_temp: number;
  drying_time_h: number;
}

export const MATERIAL_PRESETS: MaterialPreset[] = [
  {
    label: 'PLA / PLA+',
    material: 'PLA',
    sub_brand: 'PLA+',
    diameter_mm: 1.75,
    tare_weight_g: 230,
    nozzle_temp_min: 200,
    nozzle_temp_max: 225,
    bed_temp: 60,
    drying_temp: 55,
    drying_time_h: 6,
  },
  {
    label: 'PLA Matte 哑光',
    material: 'PLA',
    sub_brand: 'PLA Matte',
    diameter_mm: 1.75,
    tare_weight_g: 250,
    nozzle_temp_min: 190,
    nozzle_temp_max: 230,
    bed_temp: 55,
    drying_temp: 55,
    drying_time_h: 8,
  },
  {
    label: 'PETG / PETG-HF',
    material: 'PETG',
    sub_brand: 'PETG HF',
    diameter_mm: 1.75,
    tare_weight_g: 250,
    nozzle_temp_min: 230,
    nozzle_temp_max: 260,
    bed_temp: 70,
    drying_temp: 65,
    drying_time_h: 8,
  },
  {
    label: 'ABS / ASA',
    material: 'ABS',
    sub_brand: 'ABS',
    diameter_mm: 1.75,
    tare_weight_g: 260,
    nozzle_temp_min: 240,
    nozzle_temp_max: 270,
    bed_temp: 95,
    drying_temp: 80,
    drying_time_h: 8,
  },
  {
    label: 'TPU 95A (1.75mm)',
    material: 'TPU',
    sub_brand: 'TPU 95A',
    diameter_mm: 1.75,
    tare_weight_g: 240,
    nozzle_temp_min: 220,
    nozzle_temp_max: 240,
    bed_temp: 45,
    drying_temp: 70,
    drying_time_h: 8,
  },
  {
    label: 'TPU 75A 柔性 (P3C 2.85mm)',
    material: 'TPU',
    sub_brand: 'TPU 75A',
    diameter_mm: 2.85,
    tare_weight_g: 250,
    nozzle_temp_min: 225,
    nozzle_temp_max: 245,
    bed_temp: 45,
    drying_temp: 70,
    drying_time_h: 8,
  },
];

export const COMMON_COLORS: Array<{ name: string; hex: string }> = [
  { name: '哑光黑', hex: '#1E293B' },
  { name: '玉石白', hex: '#F8FAFC' },
  { name: '机械灰', hex: '#94A3B8' },
  { name: '拓竹绿', hex: '#10B981' },
  { name: '警示红', hex: '#EF4444' },
  { name: '活力橙', hex: '#F97316' },
  { name: '柠檬黄', hex: '#EAB308' },
  { name: '海军蓝', hex: '#2563EB' },
  { name: '天空蓝', hex: '#38BDF8' },
  { name: '薰衣草紫', hex: '#8B5CF6' },
  { name: '樱花粉', hex: '#F472B6' },
  { name: '胡桃棕', hex: '#78350F' },
];

export const COMMON_BRANDS = ['eSUN', 'Polymaker', '三绿 SUNLU', '天瑞 TINMORRY', '兰博 R3D', '拓竹 Bambu Lab'];

export function rgbaHexToCss(hex?: string | null): string {
  if (!hex) return '#CBD5E1';
  const cleaned = hex.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{8}$/.test(cleaned)) {
    return `#${cleaned.slice(0, 6)}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned}`;
  }
  return '#CBD5E1';
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0m';
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h === 0) return `${m}m`;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const STATUS_META: Record<
  string,
  { label: string; badgeClass: string }
> = {
  in_use: { label: '使用中', badgeClass: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' },
  opened: { label: '已拆封', badgeClass: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200' },
  unopened: { label: '未拆封', badgeClass: 'bg-violet-50 text-violet-700 ring-1 ring-violet-200' },
  empty: { label: '已用完', badgeClass: 'bg-slate-100 text-slate-500 ring-1 ring-slate-200' },
};

export const WEIGHT_REASON_LABEL: Record<string, string> = {
  init: '入库初始化',
  ams_init_sync: 'AMS 首次测算自动纠偏',
  print_job: '打印自动扣减',
  job_edit: '打印用量修正/回补',
  manual_calibrate: '手动称重校准',
  ams_align: '一键对齐 AMS 估算',
  reconcile_empty: '断料终盘回溯纠偏',
};

const KNOWN_MATERIAL_FAMILIES = [
  'PETG',
  'PLA',
  'ABS',
  'ASA',
  'TPU',
  'PAHT',
  'PA',
  'PC',
  'PVA',
  'HIPS',
  'PP',
  'PEEK',
  'SUPPORT',
] as const;

const PRIMARY_MATERIAL_RANK: Record<string, number> = {
  PLA: 1,
  PETG: 2,
  ABS: 3,
  ASA: 4,
  TPU: 5,
  PA: 6,
  PAHT: 7,
  PC: 8,
  PVA: 9,
  Support: 10,
};

export function resolveSpoolGroups(material: string, subBrand?: string | null): {
  primary: string;
  secondary: string;
} {
  const rawMat = (material || '').trim();
  const rawSub = (subBrand || '').trim();
  const upperMat = rawMat.toUpperCase();

  let primary = rawMat || '其他';
  for (const fam of KNOWN_MATERIAL_FAMILIES) {
    if (
      upperMat === fam ||
      upperMat.startsWith(`${fam} `) ||
      upperMat.startsWith(`${fam}-`) ||
      upperMat.startsWith(`${fam}+`)
    ) {
      primary = fam === 'SUPPORT' ? 'Support' : fam;
      break;
    }
  }

  const secondary = rawSub || rawMat || primary;
  return { primary, secondary };
}

export function comparePrimaryMaterials(a: string, b: string): number {
  const ra = PRIMARY_MATERIAL_RANK[a] ?? 99;
  const rb = PRIMARY_MATERIAL_RANK[b] ?? 99;
  if (ra !== rb) return ra - rb;
  return a.localeCompare(b, 'zh-CN');
}

export function getPrimaryMaterialBadgeClass(primary: string): string {
  switch (primary.toUpperCase()) {
    case 'PLA':
      return 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200';
    case 'PETG':
      return 'bg-sky-50 text-sky-800 ring-1 ring-sky-200';
    case 'ABS':
    case 'ASA':
      return 'bg-amber-50 text-amber-800 ring-1 ring-amber-200';
    case 'TPU':
      return 'bg-violet-50 text-violet-800 ring-1 ring-violet-200';
    case 'PA':
    case 'PAHT':
    case 'PC':
      return 'bg-indigo-50 text-indigo-800 ring-1 ring-indigo-200';
    default:
      return 'bg-slate-100 text-slate-700 ring-1 ring-slate-200';
  }
}

export function formatWeightKgOrG(grams: number): string {
  const rounded = Math.round(grams);
  if (Math.abs(rounded) >= 1000) {
    return `${(rounded / 1000).toFixed(2)} kg`;
  }
  return `${rounded} g`;
}
