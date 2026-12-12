import { resolveOfficialColorName, resolveOfficialSubBrand } from './bambuColors';
import { reconcileSpoolToWeight } from './spoolReconcile';

export const ZERO_TRAY_UUID = '00000000000000000000000000000000';

export interface AmsUnitInput {
  ams_id: string;
  slot_count?: number;
  temp?: number | null;
  humidity?: number | null;
  dry_time?: number | null;
}

export interface AmsSlotInput {
  ams_id: string;
  slot_id: string;
  is_empty?: boolean;
  tray_uuid?: string | null;
  tag_uid?: string | null;
  material?: string | null;
  sub_brand?: string | null;
  tray_info_idx?: string | null;
  variant_id?: string | null;
  color_name?: string | null;
  color_hex?: string | null;
  diameter_mm?: number | null;
  tray_weight_g?: number | null;
  remain_pct?: number | null;
  nozzle_temp_min?: number | null;
  nozzle_temp_max?: number | null;
  bed_temp?: number | null;
  drying_temp?: number | null;
  drying_time_h?: number | null;
}

export interface AmsSnapshotPayload {
  printer_serial: string;
  printer_name?: string;
  printer_model?: string;
  gcode_state?: string | null;
  last_sync_error?: string | null;
  ams_units?: AmsUnitInput[];
  slots: AmsSlotInput[];
}

export interface HeartbeatPayload {
  printer_serial: string;
  printer_name?: string;
  printer_model?: string;
  gcode_state?: string | null;
  last_sync_error?: string | null;
}

export interface RfidScanPayload {
  mode: 'register' | 'lookup' | 'finish';
  overwrite?: boolean;
  tray_uuid: string;
  tag_uid?: string | null;
  brand?: string | null;
  material?: string | null;
  sub_brand?: string | null;
  tray_info_idx?: string | null;
  variant_id?: string | null;
  color_name?: string | null;
  color_hex?: string | null;
  diameter_mm?: number | null;
  tray_weight_g?: number | null;
  spool_type?: 'spooled' | 'refill';
  nozzle_temp_min?: number | null;
  nozzle_temp_max?: number | null;
  bed_temp?: number | null;
  drying_temp?: number | null;
  drying_time_h?: number | null;
}

export function formatSpoolCode(id: number): string {
  return `SP-${String(id).padStart(3, '0')}`;
}

export function isBambuBrand(brand?: string | null): boolean {
  const normalized = (brand ?? '').trim().toLowerCase();
  if (!normalized) return false;
  return (
    normalized === 'bambu' ||
    normalized === 'bambu lab' ||
    normalized === 'bambulab' ||
    normalized === 'bbl' ||
    normalized.startsWith('bambu ') ||
    normalized.includes('拓竹')
  );
}

function normalizeSubBrandBase(raw?: string | null): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\(\s*\d+(?:\.\d+)?\s*mm\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

export function normalizeTrayUuid(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned || cleaned === ZERO_TRAY_UUID) {
    return null;
  }
  return cleaned;
}

export function normalizeColorHex(raw?: string | null): string {
  if (!raw) return 'CCCCCCFF';
  const cleaned = raw.trim().replace(/^#/, '').toUpperCase();
  if (/^[0-9A-F]{6}$/.test(cleaned)) {
    return `${cleaned}FF`;
  }
  if (/^[0-9A-F]{8}$/.test(cleaned)) {
    return cleaned;
  }
  return 'CCCCCCFF';
}

export function defaultAmsDisplayName(amsId: string, slotCount: number): string {
  const lower = amsId.trim().toLowerCase();
  if (lower === 'external' || lower === 'vt_tray' || amsId === '外挂料架') {
    return '外挂料架';
  }
  if (slotCount === 7 && amsId === 'AMS-0') {
    return 'AMS 3P';
  }
  return amsId;
}

interface PrinterRow {
  id: string;
  name: string;
  name_customized: number;
  model: string;
}

interface AmsUnitRow {
  ams_id: string;
  name: string;
  name_customized: number;
}

interface SpoolRow {
  id: number;
  spool_code: string;
  tray_uuid: string | null;
  material: string;
  sub_brand: string;
  tray_info_idx: string;
  color_name: string;
  color_hex: string;
  status: string;
  loc_printer_id: string | null;
  loc_ams_id: string | null;
  loc_printer: string;
  loc_ams: string;
  loc_slot: string;
  opened_at: string | null;
  nominal_weight_g: number;
  initial_weight_g: number;
  remaining_weight_g: number;
  weight_needs_verify: number;
}

interface ExistingSlotRow {
  ams_id: string;
  slot_id: string;
  spool_id: number | null;
  binding_mode: string;
}

interface ManualCandidateSpoolRow extends SpoolRow {
  is_official: number;
  brand: string;
  diameter_mm: number;
}

function findManualSpoolForUuidBackfill(params: {
  candidates: ManualCandidateSpoolRow[];
  rawSlot: AmsSlotInput;
  resolvedSlotColorName: string;
  remainPct: number | null;
  prevSlot: ExistingSlotRow | undefined;
  printerId: string;
  amsId: string;
  slotId: string;
  excludedSpoolIds: Set<number>;
}): ManualCandidateSpoolRow | null {
  const {
    candidates,
    rawSlot,
    resolvedSlotColorName,
    remainPct,
    prevSlot,
    printerId,
    amsId,
    slotId,
    excludedSpoolIds,
  } = params;

  const slotIdx = (rawSlot.tray_info_idx ?? '').trim().toUpperCase();
  const officialSlotSub = resolveOfficialSubBrand(slotIdx);
  const slotEffectiveSub = (rawSlot.sub_brand ?? '').trim() || officialSlotSub;
  const slotExactSub = slotEffectiveSub.toLowerCase();
  const slotBaseSub = normalizeSubBrandBase(slotEffectiveSub);
  const slotMaterial = (rawSlot.material ?? '').trim().toLowerCase();
  const slotDiameter =
    slotEffectiveSub.toLowerCase().includes('2.85mm') ||
    officialSlotSub.toLowerCase().includes('2.85mm')
      ? 2.85
      : typeof rawSlot.diameter_mm === 'number' && rawSlot.diameter_mm > 0
        ? rawSlot.diameter_mm
        : 1.75;

  const slotHasExplicitHex = Boolean((rawSlot.color_hex ?? '').trim());
  const slotHex8 = slotHasExplicitHex ? normalizeColorHex(rawSlot.color_hex) : '';
  const slotRgb = slotHex8 ? slotHex8.slice(0, 6) : '';
  const slotColorName = resolvedSlotColorName.trim().toLowerCase();

  let bestCandidate: ManualCandidateSpoolRow | null = null;
  let bestScore = -1;

  for (const cand of candidates) {
    if (excludedSpoolIds.has(cand.id)) {
      continue;
    }

    const isBoundHere =
      (prevSlot?.binding_mode === 'manual' && prevSlot.spool_id === cand.id) ||
      (cand.loc_printer_id === printerId &&
        cand.loc_ams_id === amsId &&
        cand.loc_slot === slotId);
    if (cand.status !== 'unopened' && cand.status !== 'opened') {
      if (cand.status !== 'in_use' || !isBoundHere) {
        continue;
      }
    }

    if (cand.is_official !== 1 && !isBambuBrand(cand.brand)) {
      continue;
    }

    const candIdx = (cand.tray_info_idx ?? '').trim().toUpperCase();
    const candEffectiveSub = (cand.sub_brand ?? '').trim() || resolveOfficialSubBrand(candIdx);
    const candExactSub = candEffectiveSub.toLowerCase();
    const candBaseSub = normalizeSubBrandBase(candEffectiveSub);
    const candMaterial = (cand.material ?? '').trim().toLowerCase();

    let idxMatched = false;
    if (candIdx && slotIdx) {
      if (candIdx !== slotIdx) {
        continue;
      }
      idxMatched = true;
    }

    if (!idxMatched) {
      if (candBaseSub && slotBaseSub && candBaseSub !== slotBaseSub) {
        continue;
      }
      const materialCompatible =
        (candMaterial !== '' && slotMaterial !== '' && candMaterial === slotMaterial) ||
        (candBaseSub !== '' && candBaseSub === slotBaseSub);
      if (!materialCompatible) {
        continue;
      }

      const candDiameter = cand.diameter_mm > 0 ? cand.diameter_mm : 1.75;
      if (Math.abs(candDiameter - slotDiameter) >= 0.05) {
        continue;
      }
    }

    const candRgb = normalizeColorHex(cand.color_hex).slice(0, 6);
    const exactRgbMatch = Boolean(
      slotRgb &&
        candRgb === slotRgb &&
        (slotRgb !== 'CCCCCC' || (rawSlot.color_hex ?? '').toUpperCase().includes('CCCCCC')),
    );
    const candColorName = (cand.color_name ?? '').trim().toLowerCase();
    const colorNameMatch = Boolean(candColorName && slotColorName && candColorName === slotColorName);

    if (
      !exactRgbMatch &&
      !(colorNameMatch && (idxMatched || (candBaseSub !== '' && candBaseSub === slotBaseSub)))
    ) {
      continue;
    }

    let score = 0;
    if (prevSlot?.binding_mode === 'manual' && prevSlot.spool_id === cand.id) {
      score += 1000;
    }
    if (idxMatched) {
      score += 200;
    }
    if (candExactSub && slotExactSub && candExactSub === slotExactSub) {
      score += 100;
    } else if (candBaseSub && slotBaseSub && candBaseSub === slotBaseSub) {
      score += 60;
    }
    if (exactRgbMatch) {
      score += 50;
    }
    if (colorNameMatch) {
      score += 20;
    }
    if (remainPct === null || remainPct >= 98 ? cand.status === 'unopened' : cand.status === 'opened') {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = cand;
    }
  }

  return bestCandidate;
}

export async function upsertPrinterRecord(
  db: D1Database,
  params: {
    serial: string;
    name?: string;
    model?: string;
    gcode_state?: string | null;
    last_sync_error?: string | null;
    now: string;
  },
): Promise<{ printerId: string; effectivePrinterName: string }> {
  const printerId = params.serial.trim();
  const incomingName = (params.name ?? params.model ?? 'P3C').trim() || 'P3C';
  const incomingModel = (params.model ?? 'P3C').trim() || 'P3C';

  const existing = await db
    .prepare('SELECT id, name, name_customized, model FROM printers WHERE id = ?')
    .bind(printerId)
    .first<PrinterRow>();

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO printers (
          id, name, name_customized, model, serial,
          last_seen_at, last_gcode_state, last_sync_error, created_at, updated_at
        ) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        printerId,
        incomingName,
        incomingModel,
        printerId,
        params.now,
        params.gcode_state ?? null,
        params.last_sync_error ?? null,
        params.now,
        params.now,
      )
      .run();
    return { printerId, effectivePrinterName: incomingName };
  }

  const effectivePrinterName = existing.name_customized ? existing.name : incomingName;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE printers
         SET name = ?, model = ?, last_seen_at = ?,
             last_gcode_state = COALESCE(?, last_gcode_state),
             last_sync_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        effectivePrinterName,
        incomingModel,
        params.now,
        params.gcode_state ?? null,
        params.last_sync_error ?? null,
        params.now,
        printerId,
      ),
  ];

  // 若未自定义改名且边缘端默认名称发生变化，同步更新该机在机线轴的展示名
  if (!existing.name_customized && existing.name !== effectivePrinterName) {
    stmts.push(
      db
        .prepare('UPDATE spools SET loc_printer = ?, updated_at = ? WHERE loc_printer_id = ?')
        .bind(effectivePrinterName, params.now, printerId),
    );
  }

  await db.batch(stmts);
  return { printerId, effectivePrinterName };
}

async function upsertAmsUnits(
  db: D1Database,
  printerId: string,
  amsUnits: AmsUnitInput[],
  slots: AmsSlotInput[],
  now: string,
): Promise<Map<string, string>> {
  const unitMap = new Map<string, AmsUnitInput>();
  for (const u of amsUnits) {
    unitMap.set(u.ams_id, u);
  }
  // 补齐仅在 slots 中出现的 AMS（例如外挂料架）
  const slotCounts = new Map<string, number>();
  for (const s of slots) {
    slotCounts.set(s.ams_id, (slotCounts.get(s.ams_id) ?? 0) + 1);
  }
  for (const [amsId, count] of slotCounts.entries()) {
    if (!unitMap.has(amsId)) {
      unitMap.set(amsId, { ams_id: amsId, slot_count: count });
    }
  }

  const existingRows = await db
    .prepare('SELECT ams_id, name, name_customized FROM ams_units WHERE printer_id = ?')
    .bind(printerId)
    .all<AmsUnitRow>();
  const existingMap = new Map(existingRows.results.map((r) => [r.ams_id, r]));

  const effectiveNames = new Map<string, string>();
  const stmts: D1PreparedStatement[] = [];

  for (const [amsId, u] of unitMap.entries()) {
    const slotCount = u.slot_count ?? slotCounts.get(amsId) ?? 4;
    const prev = existingMap.get(amsId);
    const defaultName = defaultAmsDisplayName(amsId, slotCount);
    const effectiveName = prev && prev.name_customized ? prev.name : defaultName;
    effectiveNames.set(amsId, effectiveName);

    if (!prev) {
      stmts.push(
        db
          .prepare(
            `INSERT INTO ams_units (
              printer_id, ams_id, name, name_customized, slot_count,
              temp, humidity, dry_time, updated_at
            ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
          )
          .bind(
            printerId,
            amsId,
            effectiveName,
            slotCount,
            u.temp ?? null,
            u.humidity ?? null,
            u.dry_time ?? 0,
            now,
          ),
      );
    } else {
      stmts.push(
        db
          .prepare(
            `UPDATE ams_units
             SET name = ?, slot_count = ?, temp = COALESCE(?, temp),
                 humidity = COALESCE(?, humidity), dry_time = COALESCE(?, dry_time),
                 updated_at = ?
             WHERE printer_id = ? AND ams_id = ?`,
          )
          .bind(
            effectiveName,
            slotCount,
            u.temp ?? null,
            u.humidity ?? null,
            u.dry_time ?? null,
            now,
            printerId,
            amsId,
          ),
      );
    }
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }
  return effectiveNames;
}

export async function syncAmsSnapshot(db: D1Database, payload: AmsSnapshotPayload) {
  const now = new Date().toISOString();
  const { printerId, effectivePrinterName } = await upsertPrinterRecord(db, {
    serial: payload.printer_serial,
    name: payload.printer_name,
    model: payload.printer_model,
    gcode_state: payload.gcode_state,
    last_sync_error: payload.last_sync_error,
    now,
  });

  // 前置校验：空 slots 视为报文不完整，只更新心跳不触发取出归位
  if (!payload.slots || payload.slots.length === 0) {
    return {
      ok: true,
      printer_id: printerId,
      created_spools: [] as string[],
      backfilled_spools: [] as string[],
      updated_spools: [] as string[],
      removed_spools: [] as string[],
      skipped_diff: true,
    };
  }

  const amsNames = await upsertAmsUnits(db, printerId, payload.ams_units ?? [], payload.slots, now);

  const existingSlotsRes = await db
    .prepare('SELECT ams_id, slot_id, spool_id, binding_mode FROM ams_slots WHERE printer_id = ?')
    .bind(printerId)
    .all<ExistingSlotRow>();
  const existingSlotsMap = new Map(
    existingSlotsRes.results.map((r) => [`${r.ams_id}::${r.slot_id}`, r]),
  );

  const createdSpools: string[] = [];
  const backfilledSpools: string[] = [];
  const updatedSpools: string[] = [];
  const removedSpools: string[] = [];
  const activeSpoolIds = new Set<number>();
  const claimedManualSpoolIds = new Set<number>();
  const currentSlotKeys = new Set<string>();
  const pendingMidwayReconciles: Array<{ spoolId: number; targetRemainingG: number }> = [];
  const batchStmts: D1PreparedStatement[] = [];
  let manualCandidates: ManualCandidateSpoolRow[] | null = null;

  for (const rawSlot of payload.slots) {
    const amsId = rawSlot.ams_id.trim();
    const slotId = String(rawSlot.slot_id).trim();
    const slotKey = `${amsId}::${slotId}`;
    currentSlotKeys.add(slotKey);

    const effectiveAmsName = amsNames.get(amsId) ?? amsId;
    const trayUuid = normalizeTrayUuid(rawSlot.tray_uuid);
    const hasMaterialOrColor = Boolean((rawSlot.material ?? '').trim() || (rawSlot.color_hex ?? '').trim());
    const isEmpty = rawSlot.is_empty === true || (!trayUuid && !hasMaterialOrColor);
    const remainPct =
      typeof rawSlot.remain_pct === 'number' && rawSlot.remain_pct >= 0 && rawSlot.remain_pct <= 100
        ? Math.round(rawSlot.remain_pct)
        : null;
    const rawMaterial = (rawSlot.sub_brand || rawSlot.material || '').trim();
    const rawColorHex = rawSlot.color_hex ? normalizeColorHex(rawSlot.color_hex) : '';

    if (trayUuid) {
      // 情况 A：官方 RFID 槽位
      const resolvedSlotColorName = resolveOfficialColorName({
        colorName: rawSlot.color_name,
        trayInfoIdx: rawSlot.tray_info_idx,
        variantId: rawSlot.variant_id,
        subBrand: rawSlot.sub_brand,
        material: rawSlot.material,
        colorHex: rawSlot.color_hex,
      });

      let existingSpool = await db
        .prepare(
          `SELECT id, spool_code, tray_uuid, material, sub_brand, tray_info_idx,
                  color_name, color_hex, status, loc_printer_id, loc_ams_id,
                  loc_printer, loc_ams, loc_slot, opened_at,
                  nominal_weight_g, initial_weight_g, remaining_weight_g, weight_needs_verify
           FROM spools WHERE tray_uuid = ?`,
        )
        .bind(trayUuid)
        .first<SpoolRow>();

      let uuidBackfilled = false;
      if (!existingSpool) {
        if (manualCandidates === null) {
          const candidatesRes = await db
            .prepare(
              `SELECT id, spool_code, tray_uuid, is_official, brand, material, sub_brand, tray_info_idx,
                      color_name, color_hex, diameter_mm, status, loc_printer_id, loc_ams_id,
                      loc_printer, loc_ams, loc_slot, opened_at,
                      nominal_weight_g, initial_weight_g, remaining_weight_g, weight_needs_verify
               FROM spools
               WHERE (tray_uuid IS NULL OR TRIM(tray_uuid) = '') AND status != 'empty'
               ORDER BY id ASC`,
            )
            .all<ManualCandidateSpoolRow>();
          manualCandidates = candidatesRes.results;
        }

        const excludedSpoolIds = new Set<number>([...activeSpoolIds, ...claimedManualSpoolIds]);
        const matchedManual = findManualSpoolForUuidBackfill({
          candidates: manualCandidates,
          rawSlot,
          resolvedSlotColorName,
          remainPct,
          prevSlot: existingSlotsMap.get(slotKey),
          printerId,
          amsId,
          slotId,
          excludedSpoolIds,
        });
        if (matchedManual) {
          existingSpool = matchedManual;
          uuidBackfilled = true;
          claimedManualSpoolIds.add(matchedManual.id);
        }
      }

      let spoolId: number;
      if (!existingSpool) {
        // 自动新建线轴：nominal_weight_g 保存芯片出厂标称满盘容量(如1000g)，
        // initial_weight_g 保存本次入库起算容量（随后可被第3/4条反向回溯纠偏）
        const nominalWeight =
          typeof rawSlot.tray_weight_g === 'number' && rawSlot.tray_weight_g > 0
            ? round2(rawSlot.tray_weight_g)
            : 1000;
        const remainingWeight =
          remainPct !== null ? round2((nominalWeight * remainPct) / 100) : nominalWeight;
        const initialWeight = remainingWeight;
        const weightNeedsVerify = remainPct === null || remainPct >= 100 ? 1 : 0;
        const tempCode = `TMP-${crypto.randomUUID()}`;

        const insertRes = await db
          .prepare(
            `INSERT INTO spools (
              spool_code, tray_uuid, tag_uid, is_official,
              brand, material, sub_brand, tray_info_idx, color_name, color_hex, diameter_mm,
              spool_type, tare_weight_g, nominal_weight_g, initial_weight_g, remaining_weight_g,
              weight_needs_verify, ams_remain_pct, status,
              loc_printer_id, loc_ams_id, loc_printer, loc_ams, loc_slot,
              nozzle_temp_min, nozzle_temp_max, bed_temp, drying_temp, drying_time_h,
              opened_at, created_at, updated_at
            ) VALUES (
              ?, ?, ?, 1,
              'Bambu Lab', ?, ?, ?, ?, ?, ?,
              'spooled', 250.0, ?, ?, ?,
              ?, ?, 'in_use',
              ?, ?, ?, ?, ?,
              ?, ?, ?, ?, ?,
              ?, ?, ?
            )`,
          )
          .bind(
            tempCode,
            trayUuid,
            rawSlot.tag_uid ?? null,
            (rawSlot.material || 'Unknown').trim(),
            (rawSlot.sub_brand || '').trim(),
            (rawSlot.tray_info_idx || '').trim(),
            resolvedSlotColorName,
            normalizeColorHex(rawSlot.color_hex),
            rawSlot.diameter_mm ?? 1.75,
            nominalWeight,
            initialWeight,
            remainingWeight,
            weightNeedsVerify,
            remainPct,
            printerId,
            amsId,
            effectivePrinterName,
            effectiveAmsName,
            slotId,
            rawSlot.nozzle_temp_min ?? null,
            rawSlot.nozzle_temp_max ?? null,
            rawSlot.bed_temp ?? null,
            rawSlot.drying_temp ?? null,
            rawSlot.drying_time_h ?? null,
            now,
            now,
            now,
          )
          .run();

        spoolId = Number(insertRes.meta.last_row_id);
        const spoolCode = formatSpoolCode(spoolId);
        await db.batch([
          db.prepare('UPDATE spools SET spool_code = ? WHERE id = ?').bind(spoolCode, spoolId),
          db
            .prepare(
              `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, created_at)
               VALUES (?, ?, ?, 'init', ?)`,
            )
            .bind(spoolId, remainingWeight, remainingWeight, now),
        ]);
        createdSpools.push(spoolCode);
        activeSpoolIds.add(spoolId);
      } else {
        spoolId = existingSpool.id;
        const effectiveColorName =
          (existingSpool.color_name || '').trim() ||
          resolveOfficialColorName({
            colorName: rawSlot.color_name,
            trayInfoIdx: (rawSlot.tray_info_idx || '').trim() || existingSpool.tray_info_idx,
            variantId: rawSlot.variant_id,
            subBrand: (rawSlot.sub_brand || '').trim() || existingSpool.sub_brand,
            material: (rawSlot.material || '').trim() || existingSpool.material,
            colorHex: rawSlot.color_hex ?? existingSpool.color_hex,
          });
        if (existingSpool.status === 'empty') {
          // 已标为 empty 的空盘不自动复活，仅关联槽位供前端标注「空盘待取出」
          batchStmts.push(
            db
              .prepare(
                `UPDATE spools
                 SET ams_remain_pct = COALESCE(?, ams_remain_pct),
                     tag_uid = COALESCE(?, tag_uid),
                     color_name = COALESCE(NULLIF(TRIM(color_name), ''), ?),
                     updated_at = ?
                 WHERE id = ?`,
              )
              .bind(remainPct, rawSlot.tag_uid ?? null, effectiveColorName, now, spoolId),
          );
        } else {
          const openedAt = existingSpool.opened_at ?? now;
          const nominalBase =
            existingSpool.nominal_weight_g > 0
              ? existingSpool.nominal_weight_g
              : existingSpool.initial_weight_g > 0
                ? existingSpool.initial_weight_g
                : 1000;
          const shouldAutoInitSync =
            existingSpool.weight_needs_verify === 1 && remainPct !== null && remainPct < 100;

          const locationChanged =
            existingSpool.status !== 'in_use' ||
            existingSpool.loc_printer_id !== printerId ||
            existingSpool.loc_ams_id !== amsId ||
            existingSpool.loc_printer !== effectivePrinterName ||
            existingSpool.loc_ams !== effectiveAmsName ||
            existingSpool.loc_slot !== slotId;

          if (uuidBackfilled) {
            const slotIdxClean = (rawSlot.tray_info_idx || '').trim();
            const slotSubClean = (rawSlot.sub_brand || '').trim() || resolveOfficialSubBrand(rawSlot.tray_info_idx);
            batchStmts.push(
              db
                .prepare(
                  `UPDATE spools
                   SET tray_uuid = ?,
                       is_official = 1,
                       tray_info_idx = COALESCE(NULLIF(TRIM(tray_info_idx), ''), ?),
                       sub_brand = COALESCE(NULLIF(TRIM(sub_brand), ''), ?),
                       color_name = COALESCE(NULLIF(TRIM(color_name), ''), ?),
                       color_hex = CASE WHEN ? != '' THEN ? ELSE color_hex END,
                       nozzle_temp_min = COALESCE(nozzle_temp_min, ?),
                       nozzle_temp_max = COALESCE(nozzle_temp_max, ?),
                       bed_temp = COALESCE(bed_temp, ?),
                       drying_temp = COALESCE(drying_temp, ?),
                       drying_time_h = COALESCE(drying_time_h, ?),
                       status = 'in_use',
                       runout_confirmed = CASE WHEN loc_printer_id IS NULL THEN 0 ELSE runout_confirmed END,
                       runout_confirmed_at = CASE WHEN loc_printer_id IS NULL THEN NULL ELSE runout_confirmed_at END,
                       loc_printer_id = ?, loc_ams_id = ?,
                       loc_printer = ?, loc_ams = ?, loc_slot = ?,
                       ams_remain_pct = COALESCE(?, ams_remain_pct),
                       tag_uid = COALESCE(?, tag_uid),
                       opened_at = ?, updated_at = ?
                   WHERE id = ?`,
                )
                .bind(
                  trayUuid,
                  slotIdxClean,
                  slotSubClean,
                  effectiveColorName,
                  rawColorHex,
                  rawColorHex,
                  rawSlot.nozzle_temp_min ?? null,
                  rawSlot.nozzle_temp_max ?? null,
                  rawSlot.bed_temp ?? null,
                  rawSlot.drying_temp ?? null,
                  rawSlot.drying_time_h ?? null,
                  printerId,
                  amsId,
                  effectivePrinterName,
                  effectiveAmsName,
                  slotId,
                  remainPct,
                  rawSlot.tag_uid ?? null,
                  openedAt,
                  now,
                  spoolId,
                ),
            );
            backfilledSpools.push(existingSpool.spool_code);
            updatedSpools.push(existingSpool.spool_code);
          } else {
            batchStmts.push(
              db
                .prepare(
                  `UPDATE spools
                   SET status = 'in_use',
                       runout_confirmed = CASE WHEN loc_printer_id IS NULL THEN 0 ELSE runout_confirmed END,
                       runout_confirmed_at = CASE WHEN loc_printer_id IS NULL THEN NULL ELSE runout_confirmed_at END,
                       loc_printer_id = ?, loc_ams_id = ?,
                       loc_printer = ?, loc_ams = ?, loc_slot = ?,
                       ams_remain_pct = COALESCE(?, ams_remain_pct),
                       tag_uid = COALESCE(?, tag_uid),
                       color_name = COALESCE(NULLIF(TRIM(color_name), ''), ?),
                       opened_at = ?, updated_at = ?
                   WHERE id = ?`,
                )
                .bind(
                  printerId,
                  amsId,
                  effectivePrinterName,
                  effectiveAmsName,
                  slotId,
                  remainPct,
                  rawSlot.tag_uid ?? null,
                  effectiveColorName,
                  openedAt,
                  now,
                  spoolId,
                ),
            );
            if (locationChanged || shouldAutoInitSync) {
              updatedSpools.push(existingSpool.spool_code);
            }
          }

          if (shouldAutoInitSync) {
            pendingMidwayReconciles.push({
              spoolId,
              targetRemainingG: round2((nominalBase * remainPct) / 100),
            });
          }
          activeSpoolIds.add(spoolId);
        }
      }

      // 跨机/同机移卷去重：清理其他指向该 spoolId 的旧槽位
      batchStmts.push(
        db
          .prepare(
            `UPDATE ams_slots
             SET is_empty = 1, tray_uuid = NULL, spool_id = NULL, binding_mode = 'none',
                 raw_material = '', raw_color_hex = '', remain_pct = NULL, updated_at = ?
             WHERE spool_id = ? AND NOT (printer_id = ? AND ams_id = ? AND slot_id = ?)`,
          )
          .bind(now, spoolId, printerId, amsId, slotId),
      );

      // Upsert 当前槽位
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO ams_slots (
              printer_id, ams_id, slot_id, is_empty, tray_uuid, spool_id, binding_mode,
              raw_material, raw_color_hex, remain_pct, updated_at
            ) VALUES (?, ?, ?, 0, ?, ?, 'auto_rfid', ?, ?, ?, ?)
            ON CONFLICT(printer_id, ams_id, slot_id) DO UPDATE SET
              is_empty = 0,
              tray_uuid = excluded.tray_uuid,
              spool_id = excluded.spool_id,
              binding_mode = 'auto_rfid',
              raw_material = excluded.raw_material,
              raw_color_hex = excluded.raw_color_hex,
              remain_pct = excluded.remain_pct,
              updated_at = excluded.updated_at`,
          )
          .bind(printerId, amsId, slotId, trayUuid, spoolId, rawMaterial, rawColorHex, remainPct, now),
      );
    } else if (!isEmpty) {
      // 情况 B：无 RFID 但有料槽位
      const prevSlot = existingSlotsMap.get(slotKey);
      let keepManualSpoolId: number | null = null;

      if (prevSlot?.binding_mode === 'manual' && prevSlot.spool_id !== null) {
        const boundSpool = await db
          .prepare('SELECT id, status FROM spools WHERE id = ?')
          .bind(prevSlot.spool_id)
          .first<{ id: number; status: string }>();
        if (boundSpool && boundSpool.status !== 'empty') {
          keepManualSpoolId = boundSpool.id;
          activeSpoolIds.add(boundSpool.id);
          batchStmts.push(
            db
              .prepare(
                `UPDATE spools
                 SET status = 'in_use',
                     loc_printer_id = ?, loc_ams_id = ?,
                     loc_printer = ?, loc_ams = ?, loc_slot = ?,
                     updated_at = ?
                 WHERE id = ?`,
              )
              .bind(printerId, amsId, effectivePrinterName, effectiveAmsName, slotId, now, boundSpool.id),
          );
        }
      }

      batchStmts.push(
        db
          .prepare(
            `INSERT INTO ams_slots (
              printer_id, ams_id, slot_id, is_empty, tray_uuid, spool_id, binding_mode,
              raw_material, raw_color_hex, remain_pct, updated_at
            ) VALUES (?, ?, ?, 0, NULL, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(printer_id, ams_id, slot_id) DO UPDATE SET
              is_empty = 0,
              tray_uuid = NULL,
              spool_id = excluded.spool_id,
              binding_mode = excluded.binding_mode,
              raw_material = excluded.raw_material,
              raw_color_hex = excluded.raw_color_hex,
              remain_pct = excluded.remain_pct,
              updated_at = excluded.updated_at`,
          )
          .bind(
            printerId,
            amsId,
            slotId,
            keepManualSpoolId,
            keepManualSpoolId !== null ? 'manual' : 'none',
            rawMaterial,
            rawColorHex,
            remainPct,
            now,
          ),
      );
    } else {
      // 情况 C：空槽
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO ams_slots (
              printer_id, ams_id, slot_id, is_empty, tray_uuid, spool_id, binding_mode,
              raw_material, raw_color_hex, remain_pct, updated_at
            ) VALUES (?, ?, ?, 1, NULL, NULL, 'none', '', '', NULL, ?)
            ON CONFLICT(printer_id, ams_id, slot_id) DO UPDATE SET
              is_empty = 1,
              tray_uuid = NULL,
              spool_id = NULL,
              binding_mode = 'none',
              raw_material = '',
              raw_color_hex = '',
              remain_pct = NULL,
              updated_at = excluded.updated_at`,
          )
          .bind(printerId, amsId, slotId, now),
      );
    }
  }

  // 清理本次快照中已移除的旧扩展槽位
  for (const prev of existingSlotsRes.results) {
    if (!currentSlotKeys.has(`${prev.ams_id}::${prev.slot_id}`)) {
      batchStmts.push(
        db
          .prepare('DELETE FROM ams_slots WHERE printer_id = ? AND ams_id = ? AND slot_id = ?')
          .bind(printerId, prev.ams_id, prev.slot_id),
      );
    }
  }

  // 步骤 3：统一处理已取出耗材（严格按 loc_printer_id 匹配，不受打印机改名影响）
  const currentlyInUseOnPrinter = await db
    .prepare("SELECT id, spool_code FROM spools WHERE loc_printer_id = ? AND status = 'in_use'")
    .bind(printerId)
    .all<{ id: number; spool_code: string }>();

  for (const sp of currentlyInUseOnPrinter.results) {
    if (!activeSpoolIds.has(sp.id)) {
      removedSpools.push(sp.spool_code);
      batchStmts.push(
        db
          .prepare(
            `UPDATE spools
             SET status = 'opened',
                 loc_printer_id = NULL, loc_ams_id = NULL,
                 loc_printer = '无', loc_ams = '无', loc_slot = '无',
                 updated_at = ?
             WHERE id = ?`,
          )
          .bind(now, sp.id),
      );
    }
  }

  const summary = {
    synced_at: now,
    slot_count: payload.slots.length,
    created_spools: createdSpools,
    backfilled_spools: backfilledSpools,
    updated_spools: updatedSpools,
    removed_spools: removedSpools,
  };
  batchStmts.push(
    db
      .prepare('UPDATE printers SET last_snapshot_summary = ?, updated_at = ? WHERE id = ?')
      .bind(JSON.stringify(summary), now, printerId),
  );

  if (batchStmts.length > 0) {
    await db.batch(batchStmts);
  }

  // 第 3 条：中途首次由 AMS 识别到实际余量 (<100%) 时，执行统一反向回溯纠偏
  // （修改初始入库容量 initial_weight_g 与之前历次打印后余量，不改打印用量）
  for (const item of pendingMidwayReconciles) {
    await reconcileSpoolToWeight(db, item.spoolId, item.targetRemainingG, {
      reason: 'ams_init_sync',
      markEmpty: false,
    });
  }

  return {
    ok: true,
    printer_id: printerId,
    created_spools: createdSpools,
    backfilled_spools: backfilledSpools,
    updated_spools: updatedSpools,
    removed_spools: removedSpools,
  };
}

export async function handleHeartbeat(db: D1Database, payload: HeartbeatPayload) {
  const now = new Date().toISOString();
  const { printerId, effectivePrinterName } = await upsertPrinterRecord(db, {
    serial: payload.printer_serial,
    name: payload.printer_name,
    model: payload.printer_model,
    gcode_state: payload.gcode_state,
    last_sync_error: payload.last_sync_error,
    now,
  });
  return { ok: true, printer_id: printerId, printer_name: effectivePrinterName, seen_at: now };
}

export async function handleRfidScan(db: D1Database, payload: RfidScanPayload) {
  const trayUuid = normalizeTrayUuid(payload.tray_uuid);
  if (!trayUuid) {
    return { status: 400 as const, body: { error: 'Invalid tray_uuid' } };
  }

  const now = new Date().toISOString();
  const existing = await db
    .prepare('SELECT * FROM spools WHERE tray_uuid = ?')
    .bind(trayUuid)
    .first<Record<string, unknown>>();

  if (payload.mode === 'lookup') {
    if (!existing) {
      return { status: 200 as const, body: { ok: true, found: false, spool: null } };
    }
    return { status: 200 as const, body: { ok: true, found: true, spool: existing } };
  }

  if (payload.mode === 'finish') {
    if (!existing) {
      return { status: 404 as const, body: { error: 'Spool not found for tray_uuid' } };
    }
    const spoolId = Number(existing.id);
    await db.batch([
      db
        .prepare(
          `UPDATE spools
           SET status = 'empty',
               loc_printer_id = NULL, loc_ams_id = NULL,
               loc_printer = '无', loc_ams = '无', loc_slot = '无',
               finished_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(now, now, spoolId),
      db
        .prepare(
          `UPDATE ams_slots
           SET spool_id = NULL, binding_mode = 'none', updated_at = ?
           WHERE spool_id = ? AND binding_mode = 'manual'`,
        )
        .bind(now, spoolId),
    ]);
    const updated = await db.prepare('SELECT * FROM spools WHERE id = ?').bind(spoolId).first();
    return { status: 200 as const, body: { ok: true, spool: updated } };
  }

  // mode === 'register'
  const useExistingFallback = Boolean(existing && !payload.overwrite);
  const resolvedColorName = resolveOfficialColorName({
    colorName: payload.color_name,
    trayInfoIdx: payload.tray_info_idx ?? (useExistingFallback ? (existing?.tray_info_idx as string | null) : null),
    variantId: payload.variant_id,
    subBrand: payload.sub_brand ?? (useExistingFallback ? (existing?.sub_brand as string | null) : null),
    material: payload.material ?? (useExistingFallback ? (existing?.material as string | null) : null),
    colorHex: payload.color_hex ?? (useExistingFallback ? (existing?.color_hex as string | null) : null),
  });

  let replacedSpoolCode: string | undefined;
  if (existing) {
    if (!payload.overwrite) {
      let spoolResult = existing;
      if (!(String(existing.color_name ?? '').trim()) && resolvedColorName) {
        await db
          .prepare('UPDATE spools SET color_name = ?, updated_at = ? WHERE id = ?')
          .bind(resolvedColorName, now, existing.id)
          .run();
        spoolResult =
          (await db.prepare('SELECT * FROM spools WHERE id = ?').bind(existing.id).first()) ?? existing;
      }
      return {
        status: 200 as const,
        body: { ok: true, already_exists: true, spool: spoolResult },
      };
    }

    const oldId = Number(existing.id);
    const oldCode = String(existing.spool_code ?? '').trim();
    if (oldCode) replacedSpoolCode = oldCode;
    await db.batch([
      db
        .prepare(
          `UPDATE ams_slots
           SET spool_id = NULL, binding_mode = 'none', updated_at = ?
           WHERE spool_id = ?`,
        )
        .bind(now, oldId),
      db.prepare('DELETE FROM spools WHERE id = ?').bind(oldId),
    ]);
  }

  const initialWeight =
    typeof payload.tray_weight_g === 'number' && payload.tray_weight_g > 0
      ? round2(payload.tray_weight_g)
      : 1000;
  const tempCode = `TMP-${crypto.randomUUID()}`;
  const insertRes = await db
    .prepare(
      `INSERT INTO spools (
        spool_code, tray_uuid, tag_uid, is_official,
        brand, material, sub_brand, tray_info_idx, color_name, color_hex, diameter_mm,
        spool_type, tare_weight_g, nominal_weight_g, initial_weight_g, remaining_weight_g,
        weight_needs_verify, status,
        loc_printer_id, loc_ams_id, loc_printer, loc_ams, loc_slot,
        nozzle_temp_min, nozzle_temp_max, bed_temp, drying_temp, drying_time_h,
        created_at, updated_at
      ) VALUES (
        ?, ?, ?, 1,
        ?, ?, ?, ?, ?, ?, ?,
        ?, 250.0, ?, ?, ?,
        0, 'unopened',
        NULL, NULL, '无', '无', '无',
        ?, ?, ?, ?, ?,
        ?, ?
      )`,
    )
    .bind(
      tempCode,
      trayUuid,
      payload.tag_uid ?? null,
      (payload.brand || 'Bambu Lab').trim(),
      (payload.material || 'PLA').trim(),
      (payload.sub_brand || '').trim(),
      (payload.tray_info_idx || '').trim(),
      resolvedColorName,
      normalizeColorHex(payload.color_hex),
      payload.diameter_mm ?? 1.75,
      payload.spool_type ?? 'spooled',
      initialWeight,
      initialWeight,
      initialWeight,
      payload.nozzle_temp_min ?? null,
      payload.nozzle_temp_max ?? null,
      payload.bed_temp ?? null,
      payload.drying_temp ?? null,
      payload.drying_time_h ?? null,
      now,
      now,
    )
    .run();

  const spoolId = Number(insertRes.meta.last_row_id);
  const spoolCode = formatSpoolCode(spoolId);
  await db.batch([
    db.prepare('UPDATE spools SET spool_code = ? WHERE id = ?').bind(spoolCode, spoolId),
    db
      .prepare(
        `INSERT INTO spool_weight_logs (spool_id, delta_g, after_weight_g, reason, created_at)
         VALUES (?, ?, ?, 'init', ?)`,
      )
      .bind(spoolId, initialWeight, initialWeight, now),
  ]);

  const created = await db.prepare('SELECT * FROM spools WHERE id = ?').bind(spoolId).first();
  return {
    status: 201 as const,
    body: {
      ok: true,
      already_exists: false,
      ...(replacedSpoolCode ? { overwritten: true, replaced_spool_code: replacedSpoolCode } : {}),
      spool: created,
    },
  };
}
