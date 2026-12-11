"use server";

import type { PoolClient } from "pg";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { revalidatePath } from "next/cache";
import { requireEvent } from "@/lib/auth";
import { pgCode, pgMessage, query, transaction } from "@/lib/db";
import { identifyImportSheets } from "@/lib/import-sheets";
import { parseImportConfirmation } from "@/lib/import-confirmation";
import { DOCUMENT_TYPES, documentIssue } from "@/lib/validation";

/* Carga de la base de invitados del evento (lista precargada).
 * Los asistentes luego confirman su día con su DNI o código de vendedor. */

type Row = {
  line: number;
  sheetName?: string;
  name: string;
  documentType: string;
  document: string;
  code: string;
  email: string;
  phone: string;
  company: string;
  jobTitle: string;
  /** Fecha de asistencia tal como vino (dd/mm/aaaa) y la fecha del evento que le corresponde */
  dateText: string;
  dateId: string | null;
  /** Observaciones de la fila (en «lista completa» se carga igual, con el ajuste indicado) */
  errors: string[];
  exists?: boolean;
  confirm: boolean;
  /** Personal de limpieza: ingresa pero no recibe ticket de sorteo */
  noRaffle?: boolean;
  companions: { full_name: string }[];
  /** Todas las columnas del Excel tal como venían ({ encabezado: valor }) */
  extra: Record<string, string>;
  /** Valores con los que se guarda al cargar la lista completa */
  save: { skip?: boolean; name: string; documentType: string; document: string; code: string | null; email: string | null; phone: string | null; dateId: string | null };
};

/** Qué columna del Excel se usó para cada dato y cuáles se ignoraron. */
export type ColumnReport = { used: { field: string; header: string }[]; ignored: string[] };

export type ImportResult = {
  ok: boolean;
  message: string;
  valid: number;
  invalid: number;
  updates: number;
  imported: number;
  preview: Row[];
  columns?: ColumnReport;
  sheets?: ReturnType<typeof identifyImportSheets>;
  /** Todas las filas con observaciones (para imprimir o descargar) */
  issues?: Pick<Row, "line" | "name" | "documentType" | "document" | "code" | "email" | "phone" | "dateText" | "errors">[];
  /** Filas que se cargan con la lista completa */
  total?: number;
};

const empty = (message: string): ImportResult => ({ ok: false, message, valid: 0, invalid: 0, updates: 0, imported: 0, preview: [] });

class ImportSheetError extends Error {
  constructor(message: string, readonly sheets: ReturnType<typeof identifyImportSheets>) {
    super(message);
  }
}

const FIELD_LABELS: Record<string, string> = {
  name: "Nombre", lastName1: "Apellido paterno", lastName2: "Apellido materno", lastNames: "Apellidos", document: "Documento", documentType: "Tipo de documento", code: "Código",
  email: "Correo", phone: "Celular", company: "Empresa", jobTitle: "Cargo", date: "Fecha de asistencia", companion1: "Invitado 1", companion2: "Invitado 2", confirmation: "Confirmación del titular", confirmation1: "Confirmación 1", confirmation2: "Confirmación 2",
};

const MAX_ROWS = 5000;
const MAX_BYTES = 5 * 1024 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9\s().-]{6,25}$/;

/** Encabezados reconocidos. Se comparan en forma canónica (ver `canonical`). */
const aliases: Record<string, string[]> = {
  name: ["nombre", "nombres", "nombre completo", "nombre y apellido", "nombre y apellidos", "nombres y apellido", "nombres y apellidos", "apellidos y nombres", "asistente", "participante", "invitado", "full name", "name", "first name"],
  companion1: ["invitado 1", "acompañante 1"],
  companion2: ["invitado 2", "acompañante 2"],
  confirmation: ["confirmacion", "confirmacion titular", "confirmacion del titular", "asistencia confirmada"],
  confirmation1: ["1", "confirmacion 1"],
  confirmation2: ["2", "confirmacion 2"],
  lastName1: ["apellido paterno", "primer apellido", "ap paterno", "paterno", "apellido", "last name"],
  lastName2: ["apellido materno", "segundo apellido", "ap materno", "materno"],
  lastNames: ["apellidos"],
  document: ["dni", "documento", "documento identidad", "nro doc id", "nro documento id", "doc id", "document id", "doc", "cedula", "pasaporte", "ce", "document number", "numero de identificacion"],
  documentType: ["tipo documento", "tipo doc", "tipo", "tipo identificacion", "documento tipo"],
  code: [
    "codigo", "codigo vendedor", "codigo empleado", "codigo asesor", "codigo trabajador", "codigo colaborador", "codigo rh",
    "cod", "cod vendedor", "cod empleado", "cod asesor", "cod rh", "vendedor", "id", "id rh", "id empleado", "id vendedor",
    "id trabajador", "id colaborador", "rh", "employee code", "employee id", "seller code",
  ],
  date: ["fecha", "fecha asistencia", "dia asistencia", "fecha evento", "fecha participacion", "dia", "fecha ingreso evento"],
  email: ["correo", "correo electronico", "email", "e mail", "mail"],
  phone: ["celular", "telefono", "telefono celular", "movil", "numero celular", "whatsapp", "phone"],
  company: ["empresa", "organizacion", "compania", "razon social", "company"],
  jobTitle: ["cargo", "puesto", "job title"],
};

// Palabras que no aportan: "N° de Documento", "Nro. DNI", "Código del vendedor"
const STOP = new Set(["n", "no", "nro", "num", "numero", "de", "del", "la", "el", "y", "o"]);

const canonical = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !STOP.has(w))
    .join(" ");

/** Nombre comparable sin importar orden, tildes, comas ni espacios: «PÉREZ, Juan» = «Juan Perez». */
const nameKey = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z]+/g, " ").trim().split(" ").filter(Boolean).sort().join(" ");

/** DNI/documento como se guarda: sin espacios, puntos ni guiones; DNI con el cero inicial. */
const docKey = (raw: string) => {
  const d = raw.toUpperCase().replace(/[\s.-]/g, "");
  return /^\d{5,7}$/.test(d) ? d.padStart(8, "0") : d;
};

const canonicalAliases = Object.fromEntries(
  Object.entries(aliases).map(([key, list]) => [key, new Set(list.map(canonical))]),
) as Record<string, Set<string>>;

function cell(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (v instanceof Date) return isoDay(v);
  if (typeof v === "object") {
    if ("result" in v && v.result instanceof Date) return isoDay(v.result);
    // Hipervínculos: { text, hyperlink }; el texto a su vez puede ser texto enriquecido
    if ("text" in v) return typeof v.text === "object" ? cell(v.text as ExcelJS.CellValue) : String(v.text ?? "").trim();
    if ("result" in v) return String(v.result ?? "").trim();
    if ("richText" in v) return v.richText.map((x) => x.text).join("").trim();
    if ("hyperlink" in v) return String((v as { hyperlink: string }).hyperlink).replace(/^mailto:/i, "").trim();
    return "";
  }
  return String(v).trim();
}

/** Las fechas de Excel llegan como medianoche UTC. */
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** "21/11/2026", "21-11-26", "2026-11-21" o el número de serie de Excel → "2026-11-21" */
function parseDay(raw: string): string | null {
  const t = raw.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  if (/^\d{5}(\.\d+)?$/.test(t)) return isoDay(new Date(Math.round((Number(t) - 25569) * 86400000)));
  return null;
}
const showDay = (iso: string) => iso.split("-").reverse().join("/");

const TYPE_ALIASES: Record<string, (typeof DOCUMENT_TYPES)[number]> = {
  DNI: "DNI", CE: "CE", CARNE: "CE", CARNET: "CE", CARNEEXTRANJERIA: "CE", CARNEDEEXTRANJERIA: "CE", CARNETDEEXTRANJERIA: "CE",
  PASAPORTE: "PASAPORTE", PAS: "PASAPORTE", PASS: "PASAPORTE", PASSPORT: "PASAPORTE", CEDULA: "CEDULA", CI: "CEDULA",
};

async function parse(fd: FormData) {
  const eventId = String(fd.get("eventId") ?? "");
  await requireEvent(eventId, "admin");

  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0 || file.size > MAX_BYTES || !/\.xlsx$/i.test(file.name)) {
    throw Error("Adjunta un Excel .xlsx de máximo 5 MB.");
  }
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
  } catch {
    throw Error("No se pudo leer el archivo. Guárdalo como Excel (.xlsx) e inténtalo otra vez.");
  }
  const rosterCandidates = book.worksheets.map((sheet) => {
    const headings = (sheet.getRow(1).values as ExcelJS.CellValue[]).map((value) => canonical(cell(value)));
    const hasName = headings.some((heading) => ["name", "lastNames", "lastName1"].some((key) => canonicalAliases[key].has(heading)));
    return hasName && headings.some((heading) => canonicalAliases.document.has(heading) || canonicalAliases.code.has(heading));
  });
  const sheets = identifyImportSheets(book.worksheets.map((sheet) => sheet.name), rosterCandidates);
  const selected = (role: string) => book.worksheets[sheets.findIndex((s) => s.role === role && s.imported)];
  const sheet = selected("roster");
  if (!sheet || sheet.rowCount < 2) throw new ImportSheetError("No se encontró un padrón con registros para cargar.", sheets);
  const blacklistSheet = selected("blacklist");
  const blockedDocuments = new Set<string>();
  if (blacklistSheet) {
    const headings = blacklistSheet.getRow(1).values as ExcelJS.CellValue[];
    const documentColumn = headings.findIndex((value, index) => index > 0 && canonicalAliases.document.has(canonical(cell(value))));
    if (documentColumn < 1) throw Error("No se identificó el documento en la hoja Lista negra.");
    if (blacklistSheet.rowCount > MAX_ROWS + 1) throw Error("La hoja Lista negra supera el límite de filas.");
    blacklistSheet.eachRow((row, index) => {
      if (index === 1) return;
      let document = cell(row.getCell(documentColumn).value).toUpperCase().replace(/[\s.-]/g, "");
      if (/^\d{5,7}$/.test(document)) document = document.padStart(8, "0");
      if (!/^[A-Z0-9]{4,40}$/.test(document)) throw Error(`Lista negra, fila ${index}: documento inválido.`);
      blockedDocuments.add(document);
    });
  }
  const cleaningSheet = selected("cleaning");
  if (sheet.rowCount > MAX_ROWS + 1) throw Error(`Máximo ${MAX_ROWS.toLocaleString("es-PE")} filas por archivo.`);

  const headers = sheet.getRow(1).values as ExcelJS.CellValue[];
  const mapping: Record<string, number> = {};
  for (const [key, options] of Object.entries(canonicalAliases)) {
    const ix = headers.findIndex((v, i) => i > 0 && options.has(canonical(cell(v))));
    if (ix > 0) mapping[key] = ix;
  }
  if (!mapping.name && !mapping.lastName1 && !mapping.lastNames) {
    throw new ImportSheetError("No se identificó la columna Nombre (o Nombres y Apellidos) en la primera fila.", sheets);
  }
  // Encabezados únicos (un «Cargo» repetido pasa a «Cargo (2)»), para guardar todas las columnas
  const headerNames: { ix: number; name: string }[] = [];
  const seenHeader = new Map<string, number>();
  headers.forEach((h, ix) => {
    const base = ix > 0 ? cell(h).replace(/\s+/g, " ") : "";
    if (!base) return;
    const n = (seenHeader.get(base.toLowerCase()) ?? 0) + 1;
    seenHeader.set(base.toLowerCase(), n);
    headerNames.push({ ix, name: n > 1 ? `${base} (${n})` : base });
  });
  const usedIx = new Set(Object.values(mapping));
  const columns: ColumnReport = {
    used: Object.entries(mapping).map(([field, ix]) => ({ field: FIELD_LABELS[field] ?? field, header: cell(headers[ix]) })),
    ignored: headers.map((h, i) => (i > 0 && !usedIx.has(i) ? cell(h) : "")).filter(Boolean),
  };

  // Fechas del evento por día, para la columna "Fecha de asistencia"
  const eventDates = await query<{ id: string; event_day: string }>(
    "select id, event_day::text from event_dates where event_id = $1",
    [eventId],
  );
  const dateByDay = new Map<string, string[]>();
  for (const d of eventDates) dateByDay.set(d.event_day, [...(dateByDay.get(d.event_day) ?? []), d.id]);

  const rows: Row[] = [];
  const seenDoc = new Map<string, number>();
  const seenCode = new Set<string>();
  for (let i = 2; i <= sheet.rowCount; i++) {
    const row = sheet.getRow(i);
    const get = (key: string) => (mapping[key] ? cell(row.getCell(mapping[key]).value) : "");
    // Nombre: "Nombres Apellido paterno Apellido materno" cuando vienen en columnas separadas
    const name = [get("name"), get("lastNames"), get("lastName1"), get("lastName2")].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    let document = get("document").toUpperCase().replace(/[\s.-]/g, "");
    // DNI guardado como número en Excel pierde el cero inicial (04407269 → 4407269)
    if (mapping.document && typeof row.getCell(mapping.document).value === "number" && /^\d{5,7}$/.test(document)) document = document.padStart(8, "0");
    if (!name && !document) continue;

    // La columna «Tipo» puede no ser de documento (p. ej. «Titular», «Contratista»): si no es un tipo conocido, se deduce
    const rawType = get("documentType").toUpperCase().replace(/[^A-Z]/g, "");
    let documentType: string = TYPE_ALIASES[rawType] ?? "";
    if (!documentType) {
      // DNI sin el cero inicial (guardado como texto con 7 dígitos)
      if (/^\d{5,7}$/.test(document)) document = document.padStart(8, "0");
      documentType = /^\d{8}$/.test(document) ? "DNI" : "CE";
    }
    const code = get("code").toUpperCase().replace(/\s+/g, "");
    const email = get("email").toLowerCase().replace(/^mailto:/, "");
    // «N/A», «-», «0»… cuentan como sin celular
    const phoneRaw = get("phone");
    const phone = /[1-9]/.test(phoneRaw) ? phoneRaw : "";
    const dateRaw = get("date");
    const errors: string[] = [];
    const { wantsConfirmation, errors: confirmationErrors, companions } = parseImportConfirmation(
      get("confirmation"),
      [1, 2].map((slot) => ({ status: get("confirmation" + slot), name: get("companion" + slot) })),
    );
    let dateText = "";
    let dateId: string | null = null;
    if (dateRaw) {
      const day = parseDay(dateRaw);
      if (!day) errors.push("Fecha no válida");
      else {
        dateText = showDay(day);
        const ids = dateByDay.get(day) ?? [];
        if (ids.length === 0) errors.push(`El evento no tiene la fecha ${dateText}`);
        else if (ids.length > 1) errors.push(`El ${dateText} tiene varios horarios: asígnalo desde la base`);
        else dateId = ids[0];
      }
    }

    if (!dateRaw && eventDates.length === 1) {
      dateId = eventDates[0].id;
      dateText = showDay(eventDates[0].event_day);
    }
    if (dateRaw && !dateId) errors[errors.length - 1] += " (se carga sin fecha asignada)";
    if (wantsConfirmation && !dateId) confirmationErrors.push("Asigna una fecha válida para crear la inscripción");

    // Valores con los que se guarda al cargar la lista completa (cada observación explica el ajuste)
    const save: Row["save"] = {
      name: name.length >= 2 ? name : `Sin nombre (${document || `fila ${i}`})`,
      documentType,
      document,
      code: code || null,
      email: email || null,
      phone: phone ? phone.slice(0, 30) : null,
      dateId,
    };

    if (name.length < 2) errors.push("Falta el nombre (se carga como «Sin nombre»)");
    if (!document) {
      if (wantsConfirmation && !/^[A-Z0-9_-]{2,40}$/.test(code)) {
        confirmationErrors.push("El titular necesita un documento o código válido para confirmar");
      }
      save.document = /^[A-Z0-9_-]{2,40}$/.test(code)
        ? "SD-C-" + createHash("sha256").update(code).digest("hex").slice(0, 24)
        : `SD-${String(i).padStart(4, "0")}`;
      errors.push("Sin documento (se carga con un identificador interno)");
    } else {
      const issue = documentIssue(documentType as (typeof DOCUMENT_TYPES)[number], document);
      if (issue) errors.push(`${issue} (se carga tal cual)`);
    }
    if (code && !/^[A-Z0-9_-]{2,40}$/.test(code)) {
      errors.push("Código no válido (se omite)");
      save.code = null;
    }
    if (email && !EMAIL.test(email)) {
      errors.push("Correo no válido (se omite)");
      save.email = null;
    }
    if (phone && !PHONE.test(phone)) errors.push("Celular con formato no reconocido (se carga tal cual)");

    if (document || save.document.startsWith("SD-C-")) {
      const unique = save.documentType + ":" + save.document;
      const first = seenDoc.get(unique);
      if (first) {
        errors.push(`Documento repetido en el Excel: se conserva la fila ${first} y esta no se carga`);
        save.skip = true;
      }
      else seenDoc.set(unique, i);
    }
    if (save.code && !save.skip) {
      if (seenCode.has(save.code)) {
        errors.push("Código repetido en el Excel (se omite)");
        save.code = null;
        if (!document) save.skip = true;
      } else seenCode.add(save.code);
    }

    errors.push(...confirmationErrors);
    const extra: Record<string, string> = Object.create(null);
    for (const h of headerNames) {
      const v = row.getCell(h.ix).value;
      const text = v instanceof Date ? v.toISOString().slice(0, 10).split("-").reverse().join("/") : cell(v);
      if (text) extra[h.name] = text.slice(0, 500);
    }

    rows.push({
      extra: { ...extra },
      line: i, sheetName: sheet.name, name, documentType, document, code, email, phone,
      company: get("company"), jobTitle: get("jobTitle"), dateText, dateId, errors, save, companions,
      confirm: !blockedDocuments.has(document) && wantsConfirmation && confirmationErrors.length === 0 && name.length >= 2,
    });
  }
  // Índice del padrón para cruzar las otras hojas (por documento, código o nombre)
  const rosterRows = rows.slice();
  const byDoc = new Map<string, Row>();
  const byCode = new Map<string, Row>();
  const byName = new Map<string, Row | null>(); // null: nombre repetido, no se usa para cruzar
  for (const r of rosterRows) {
    if (r.save.skip) continue;
    if (r.document) byDoc.set(r.document, r);
    if (r.save.code) byCode.set(r.save.code, r);
    const k = nameKey(r.name);
    if (k) byName.set(k, byName.has(k) ? null : r);
  }
  const findInRoster = (doc: string, code: string, name: string) =>
    (doc && byDoc.get(doc)) || (code && byCode.get(code)) || (name && byName.get(nameKey(name))) || null;

  // Personal de limpieza: si está en el padrón se marca ahí; si no, se agrega solo con su nombre
  let cleaningCount = 0;
  let cleaningMatched = 0;
  if (cleaningSheet) {
    const headings = cleaningSheet.getRow(1).values as ExcelJS.CellValue[];
    const col = (key: string) => headings.findIndex((value, index) => index > 0 && canonicalAliases[key].has(canonical(cell(value))));
    const nameColumn = col("name");
    const docColumn = col("document");
    if (nameColumn < 1 && docColumn < 1) throw Error("No se identificó el nombre en la hoja de personal de limpieza.");
    if (cleaningSheet.rowCount > MAX_ROWS + 1) throw Error("La hoja de personal de limpieza supera el límite de filas.");
    const date = eventDates.length === 1 ? eventDates[0] : null;
    const seen = new Set<string>();
    cleaningSheet.eachRow((row, index) => {
      if (index === 1) return;
      const name = nameColumn > 0 ? cell(row.getCell(nameColumn).value).replace(/\s+/g, " ") : "";
      const doc = docColumn > 0 ? docKey(cell(row.getCell(docColumn).value)) : "";
      if (!name && !doc) return;
      const match = findInRoster(doc, "", name);
      if (match) {
        match.noRaffle = true;
        cleaningMatched++;
        cleaningCount++;
        return;
      }
      if (name.length < 3) throw Error(`Personal Limpieza, fila ${index}: falta el nombre completo.`);
      const document = "SD-L-" + createHash("sha256").update(name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase()).digest("hex").slice(0, 24);
      if (seen.has(document)) throw Error(`Personal Limpieza, fila ${index}: nombre repetido. Revisa el Excel.`);
      seen.add(document);
      rows.push({
        line: index, sheetName: cleaningSheet.name, name, documentType: "", document: "", code: "", email: "", phone: "",
        company: "", jobTitle: "Personal de limpieza", dateText: date ? showDay(date.event_day) : "", dateId: date?.id ?? null,
        errors: [], extra: {}, companions: [], confirm: false, noRaffle: true,
        save: { name, documentType: "CE", document, code: null, email: null, phone: null, dateId: date?.id ?? null },
      });
      cleaningCount++;
    });
  }

  // Confirmados: quienes del padrón confirmaron su asistencia → se crea su inscripción
  let confirmedCount = 0;
  const confirmedSheet = selected("confirmed");
  if (confirmedSheet) {
    const headings = confirmedSheet.getRow(1).values as ExcelJS.CellValue[];
    const col = (key: string) => headings.findIndex((value, index) => index > 0 && canonicalAliases[key].has(canonical(cell(value))));
    const c = { name: col("name"), lastNames: col("lastNames"), lastName1: col("lastName1"), lastName2: col("lastName2"), document: col("document"), code: col("code") };
    if (c.document < 1 && c.code < 1 && c.name < 1 && c.lastNames < 1) {
      throw Error("No se identificó el documento ni el nombre en la hoja Confirmados.");
    }
    if (confirmedSheet.rowCount > MAX_ROWS + 1) throw Error("La hoja Confirmados supera el límite de filas.");
    confirmedSheet.eachRow((row, index) => {
      if (index === 1) return;
      const get = (ix: number) => (ix > 0 ? cell(row.getCell(ix).value) : "");
      const name = [get(c.name), get(c.lastNames), get(c.lastName1), get(c.lastName2)].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
      const doc = docKey(get(c.document));
      const code = get(c.code).toUpperCase().replace(/\s+/g, "");
      if (!name && !doc && !code) return;
      // También puede estar solo en Personal de limpieza
      const match = findInRoster(doc, code, name) ??
        rows.find((r) => r.noRaffle && r.sheetName === cleaningSheet?.name && nameKey(r.name) === nameKey(name)) ?? null;
      if (!match) {
        rows.push({
          line: index, sheetName: confirmedSheet.name, name: name || doc || code, documentType: "", document: doc, code, email: "", phone: "",
          company: "", jobTitle: "", dateText: "", dateId: null, extra: {}, companions: [], confirm: false,
          errors: ["Confirmado que no está en Total trabajadores (no se carga)"],
          save: { skip: true, name, documentType: "", document: doc, code: null, email: null, phone: null, dateId: null },
        });
        return;
      }
      if (match.confirm) return; // repetido en Confirmados
      if (blockedDocuments.has(match.document)) {
        match.errors.push("Confirmado, pero está en la lista negra (no se inscribe)");
      } else if (!match.save.dateId) {
        match.errors.push("Confirmado sin fecha de asistencia válida (no se inscribe)");
      } else {
        match.confirm = true;
        confirmedCount++;
      }
    });
  }
  if (rows.length === 0) throw Error("El archivo no contiene registros.");
  return {
    eventId, rows, columns, sheets, blockedDocuments, cleaningCount, cleaningMatched, confirmedCount,
    confirmedSheetName: confirmedSheet?.name ?? null, headers: headerNames.map((h) => h.name),
  };
}

/** Marca filas que actualizan invitados existentes y códigos que ya usa otra persona. */
async function markExisting(eventId: string, rows: Row[], client?: PoolClient) {
  type Identity = { document_type: string; document_number: string; employee_code: string | null };
  const sql = "select document_type, document_number, upper(employee_code) as employee_code from invitees where event_id = $1";
  const existing = client ? (await client.query<Identity>(sql, [eventId])).rows : await query<Identity>(sql, [eventId]);
  const byDoc = new Set(existing.map((r) => r.document_type + ":" + r.document_number));
  const codeOwner = new Map(existing.filter((r) => r.employee_code).map((r) => [r.employee_code!, r.document_type + ":" + r.document_number]));
  for (const r of rows) {
    const owner = r.save.code ? codeOwner.get(r.save.code) : undefined;
    if (!r.document && owner && /:SD-(?:\d+|C-[a-f0-9]+)$/.test(owner)) {
      [r.save.documentType, r.save.document] = owner.split(":");
    }
    const key = r.save.documentType + ":" + r.save.document;
    r.exists = !r.save.skip && byDoc.has(key);
    if (owner && owner !== r.save.documentType + ":" + r.save.document) {
      r.errors.push("El código ya pertenece a otro invitado (se omite)");
      r.save.code = null;
      if (!r.document) r.confirm = false;
    }
  }
}

export async function previewImport(_: ImportResult, fd: FormData): Promise<ImportResult> {
  try {
    const { eventId, rows, columns, sheets, blockedDocuments, cleaningCount, cleaningMatched, confirmedCount } = await parse(fd);
    await markExisting(eventId, rows);
    const valid = rows.filter((r) => !r.errors.length);
    const updates = rows.filter((r) => r.exists).length;
    // Observaciones primero en la vista previa para que se vean sin desplazarse
    rows.sort((x, y) => Number(y.errors.length > 0) - Number(x.errors.length > 0) || x.line - y.line);
    const issues = rows
      .filter((r) => r.errors.length)
      .sort((x, y) => x.line - y.line)
      .map(({ line, name, documentType, document, code, email, phone, dateText, errors }) => ({ line, name, documentType, document, code, email, phone, dateText, errors }));
    return {
      ok: true,
      message: (confirmedCount ? `Confirmados a inscribir: ${confirmedCount}. ` : "") +
        (cleaningCount ? `Personal de limpieza: ${cleaningCount}${cleaningMatched ? ` (${cleaningMatched} encontrados en Total trabajadores)` : ""}. ` : "") + (blockedDocuments.size ? `Lista negra: ${blockedDocuments.size} documentos. ` : "") + (issues.length
        ? "Vista previa lista. Puedes cargar la lista completa (las observaciones se ajustan como se indica) o solo las filas sin observaciones."
        : "Vista previa lista. Todas las filas están correctas."),
      valid: valid.length,
      invalid: issues.length,
      updates,
      imported: 0,
      preview: rows.slice(0, 200),
      columns,
      sheets,
      issues,
      total: rows.filter((r) => !r.save.skip).length,
    };
  } catch (e) {
    const result = empty(e instanceof Error ? e.message : "No se pudo leer el Excel.");
    if (e instanceof ImportSheetError) result.sheets = e.sheets;
    return result;
  }
}

/** Excel con las observaciones de la vista previa, con el logo y colores del evento. */
export async function exportIssues(eventId: string, issues: NonNullable<ImportResult["issues"]>): Promise<string> {
  const { event } = await requireEvent(eventId, "admin");
  const { addBrandedSheet, loadLogo } = await import("@/lib/report-xlsx");
  const wb = new ExcelJS.Workbook();
  const brand = {
    eventName: event.name, clientName: "",
    color: /^#[0-9a-f]{6}$/i.test(event.primary_color) ? event.primary_color : "#0f172a",
    logo: await loadLogo(event.logo_url),
  };
  addBrandedSheet(wb, brand, {
    name: "Observaciones", title: "Observaciones de la carga", rows: issues.slice(0, MAX_ROWS),
    columns: [
      { header: "Fila del Excel", width: 9, value: (r) => r.line, align: "right" },
      { header: "Nombre", width: 32, value: (r) => r.name },
      { header: "Tipo doc.", width: 9, value: (r) => r.documentType },
      { header: "N° documento", width: 15, value: (r) => r.document },
      { header: "Código", width: 11, value: (r) => r.code },
      { header: "Correo", width: 28, value: (r) => r.email },
      { header: "Celular", width: 15, value: (r) => r.phone },
      { header: "Fecha", width: 12, value: (r) => r.dateText },
      { header: "Observaciones", width: 70, value: (r) => r.errors.join("; ") },
    ],
  }, `${issues.length} filas con observaciones · ${new Date().toLocaleString("es-PE", { timeZone: event.timezone })}`);
  return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
}

export async function commitImport(_: ImportResult, fd: FormData): Promise<ImportResult> {
  try {
    const { eventId, rows, headers, blockedDocuments, cleaningCount, confirmedSheetName } = await parse(fd);
    const full = fd.get("mode") === "all";
    let selected = 0;
    const repeated = rows.filter((r) => r.save.skip && r.sheetName !== confirmedSheetName).length;
    const notInRoster = rows.filter((r) => r.save.skip && r.sheetName === confirmedSheetName).length;
    let imported = 0;
    let updates = 0;
    let conflicts = 0;
    let confirmed = 0;
    const registrationIssues: NonNullable<ImportResult["issues"]> = [];
    const registrationErrors = new Map(Object.entries({
      SOLD_OUT: "La fecha no tiene cupos disponibles",
      TOO_MANY_COMPANIONS: "La inscripción supera el límite de acompañantes del evento",
      COMPANION_REQUIRED: "El evento requiere un acompañante confirmado",
      IMPORT_DATE_REQUIRED: "Se necesita una fecha de asistencia",
      IMPORT_DATE_CONFLICT: "La inscripción existente tiene otra fecha",
      DATE_NOT_FOUND: "La fecha ya no está disponible",
      DUPLICATE: "Ya existe una inscripción con este documento",
    }));

    // Inserta o actualiza por documento; un código ya usado por otra persona se omite sin abortar la carga.
    await transaction(async (client) => {
      await client.query("select id from events where id = $1 for no key update", [eventId]);
      if (blockedDocuments.size) {
        await client.query(
          "insert into event_blacklist (event_id, document_number) select $1, doc from unnest($2::text[]) doc on conflict do nothing",
          [eventId, [...blockedDocuments]],
        );
      }
      await markExisting(eventId, rows, client);
      const valid = full ? rows.filter((r) => !r.save.skip) : rows.filter((r) => !r.errors.length);
      selected = valid.length;
      for (const r of valid) {
        await client.query("savepoint inv_row");
        try {
          const res = await client.query<{ id: string; inserted: boolean }>(
            `insert into invitees (event_id, document_type, document_number, employee_code, full_name, email, phone, company, job_title, event_date_id, extra, no_raffle)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             on conflict (event_id, document_type, document_number) do update set
               no_raffle     = excluded.no_raffle,
               extra         = invitees.extra || excluded.extra,
               event_date_id = coalesce(excluded.event_date_id, invitees.event_date_id),
               employee_code = coalesce(excluded.employee_code, invitees.employee_code),
               full_name     = excluded.full_name,
               email         = coalesce(excluded.email, invitees.email),
               phone         = coalesce(excluded.phone, invitees.phone),
               company       = coalesce(excluded.company, invitees.company),
               job_title     = coalesce(excluded.job_title, invitees.job_title)
             returning id, (xmax = 0) as inserted`,
            [eventId, r.save.documentType, r.save.document, r.save.code, r.save.name, r.save.email, r.save.phone, r.company || null, r.jobTitle || null, r.save.dateId, JSON.stringify(r.extra), Boolean(r.noRaffle)],
          );
          if (r.confirm) {
            const result = await client.query<{ created: boolean }>(
              "select import_attendee_confirmation($1, $2, $3, $4) as created where not event_document_blocked($1, $5)",
              [eventId, res.rows[0].id, r.save.dateId, JSON.stringify(r.companions), r.save.document],
            );
            if (result.rows[0]?.created) confirmed++;
          }
          await client.query("release savepoint inv_row");
          if (res.rows[0].inserted) imported++;
          else updates++;
        } catch (e) {
          await client.query("rollback to savepoint inv_row");
          await client.query("release savepoint inv_row");
          const message = pgCode(e) === "P0001" ? registrationErrors.get(pgMessage(e)) : undefined;
          if (message) {
            const { line, name, documentType, document, code, email, phone, dateText } = r;
            registrationIssues.push({ line, name, documentType, document, code, email, phone, dateText, errors: [message] });
          } else if (pgCode(e) === "23505") conflicts++;
          else throw e;
        }
      }

      // Encabezados disponibles: los de esta carga primero, luego los de cargas anteriores
      await client.query(
        `update events set import_columns = array(
           select h from (
             select h, 0 as g, n from unnest($2::text[]) with ordinality as a(h, n)
             union all
             select h, 1, n from unnest(import_columns) with ordinality as b(h, n) where h <> all ($2::text[])
           ) x order by g, n
         ) where id = $1`,
        [eventId, headers],
      );
    });
    revalidatePath("/admin/eventos/" + eventId);
    revalidatePath("/admin/eventos/" + eventId + "/invitados");
    return {
      ok: true,
      message:
        `Base cargada. Nuevos: ${imported}. Actualizados: ${updates}.` +
        (full ? (repeated ? ` Repetidos en el Excel (no se cargan): ${repeated}.` : "") : ` Sin cargar por observaciones: ${rows.length - selected}.`) +
        (conflicts ? ` Omitidos por código duplicado: ${conflicts}.` : "") +
        " Inscripciones nuevas: " + confirmed + "." +
        (cleaningCount ? ` Personal de limpieza (sin ticket de sorteo): ${cleaningCount}.` : "") +
        (notInRoster ? ` Confirmados que no están en Total trabajadores: ${notInRoster}.` : "") +
        (blockedDocuments.size ? ` Documentos bloqueados del archivo: ${blockedDocuments.size}.` : "") +
        (registrationIssues.length ? " Filas rechazadas al confirmar: " + registrationIssues.length + ". Revisa las observaciones." : ""),
      issues: registrationIssues,
      valid: imported + updates,
      invalid: rows.length - selected + conflicts + registrationIssues.length,
      updates,
      imported,
      preview: [],
    };
  } catch (e) {
    console.error("[commitImport]", e);
    const msg = e instanceof Error ? e.message : "";
    return empty(/^[A-ZÁÉÍÓÚ]/.test(msg) && !/^[A-Z_]+$/.test(msg) ? msg : "Error al importar. No se guardó ningún cambio.");
  }
}
