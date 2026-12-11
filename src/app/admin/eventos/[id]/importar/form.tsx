"use client";

import { startTransition, useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2, Download, FileSpreadsheet, Loader2, Printer, Upload, Users } from "lucide-react";
import { commitImport, exportIssues, previewImport, type ImportResult, type SheetConfig, type SheetUse } from "./actions";

const USES: { value: SheetUse; label: string; hint: string }[] = [
  { value: "invitados", label: "Invitados", hint: "Se cargan a la base del evento" },
  { value: "confirmados", label: "Confirmados", hint: "Se cargan y quedan inscritos (confirmaron asistencia)" },
  { value: "lista_negra", label: "Lista negra", hint: "Sus documentos no podrán ingresar" },
  { value: "omitir", label: "No cargar", hint: "Se ignora esta hoja" },
];

/** Opciones de cada hoja: uso y ticket de sorteo. */
function SheetOptions({ sheets, onChange }: { sheets: SheetConfig[]; onChange: (s: SheetConfig[]) => void }) {
  const set = (i: number, patch: Partial<SheetConfig>) => onChange(sheets.map((s, x) => (x === i ? { ...s, ...patch } : s)));
  return (
    <section className="rounded-xl border border-slate-200 p-3 text-sm" aria-label="Hojas del Excel">
      <h2 className="font-medium text-slate-700">Hojas del Excel</h2>
      <p className="text-xs text-slate-500">Elige qué hacer con cada hoja. Una persona que aparece en varias hojas se une en un solo registro.</p>
      <ul className="mt-2 divide-y divide-slate-100">
        {sheets.map((sheet, i) => (
          <li key={sheet.name} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5">
            <div className="min-w-40 flex-1">
              <p className="font-medium">{sheet.name}</p>
              <p className="text-xs text-slate-500">
                {sheet.rows ?? 0} filas{sheet.recognized === false && " · sin columnas de nombre o documento reconocidas"}
              </p>
            </div>
            <label className="flex items-center gap-2">
              <span className="text-slate-500">Uso</span>
              <select
                className="input w-44 py-1.5"
                value={sheet.use}
                title={USES.find((u) => u.value === sheet.use)?.hint}
                onChange={(e) => set(i, { use: e.target.value as SheetUse })}
              >
                {USES.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </select>
            </label>
            <label className={`flex items-center gap-2 ${sheet.use === "invitados" || sheet.use === "confirmados" ? "" : "invisible"}`}>
              <span className="text-slate-500">Ticket de sorteo</span>
              <select className="input w-24 py-1.5" value={sheet.ticket ? "si" : "no"} onChange={(e) => set(i, { ticket: e.target.value === "si" })}>
                <option value="si">Sí</option>
                <option value="no">No</option>
              </select>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

type Issues = NonNullable<ImportResult["issues"]>;

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Abre una ventana con la lista de observaciones lista para imprimir (o guardar como PDF). */
function printIssues(issues: Issues, fileName: string) {
  const w = window.open("", "_blank");
  if (!w) return alert("Permite las ventanas emergentes para imprimir la lista.");
  const rows = issues
    .map((r) => `<tr><td>${r.line}</td><td>${esc(r.name)}</td><td>${esc(r.documentType)} ${esc(r.document)}</td><td>${esc(r.email)}</td><td>${esc(r.phone)}</td><td>${r.errors.map(esc).join("<br>")}</td></tr>`)
    .join("");
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Observaciones de la carga</title>
<style>body{font:12px system-ui,sans-serif;margin:24px;color:#0f172a}h1{font-size:18px;margin:0}p{color:#475569;margin:4px 0 16px}
table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;vertical-align:top}
th{background:#f1f5f9}tr{page-break-inside:avoid}@page{size:A4 landscape;margin:12mm}</style></head><body>
<h1>Observaciones de la carga</h1><p>${esc(fileName)} · ${issues.length} filas con observaciones · ${esc(new Date().toLocaleString("es-PE"))}</p>
<table><thead><tr><th>Fila</th><th>Nombre</th><th>Documento</th><th>Correo</th><th>Celular</th><th>Observaciones</th></tr></thead><tbody>${rows}</tbody></table>
<script>window.onload=()=>{window.print()}</script></body></html>`);
  w.document.close();
}

function IssueButtons({ eventId, issues, fileName }: { eventId: string; issues: Issues; fileName: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const b64 = await exportIssues(eventId, issues);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `observaciones-${fileName.replace(/\.xlsx$/i, "")}.xlsx` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch {
      alert("No se pudo generar el Excel. Inténtalo otra vez.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn-ghost" onClick={() => printIssues(issues, fileName)}>
        <Printer className="size-4" /> Imprimir observaciones
      </button>
      <button type="button" className="btn-ghost" disabled={busy} onClick={download}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Descargar Excel de observaciones
      </button>
    </div>
  );
}

const initial: ImportResult = { ok: false, message: "", valid: 0, invalid: 0, updates: 0, imported: 0, preview: [] };

export function ImportForm({ eventId }: { eventId: string }) {
  const [preview, previewAction, previewPending] = useActionState(previewImport, initial);
  const [result, commitAction, commitPending] = useActionState(commitImport, initial);
  const [file, setFile] = useState<File | null>(null);
  const [analyzed, setAnalyzed] = useState(false);
  const [committed, setCommitted] = useState(false);
  const [mode, setMode] = useState<"all" | "valid">("all");
  // Opciones de las hojas: llegan con la vista previa y el usuario las cambia
  const [sheets, setSheets] = useState<SheetConfig[] | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (preview.sheets) {
      setSheets(preview.sheets);
      setDirty(false);
    }
  }, [preview]);

  function submit(action: (fd: FormData) => void, m?: "all" | "valid", config = sheets) {
    if (!file) return;
    const fd = new FormData();
    fd.set("eventId", eventId);
    fd.set("file", file);
    if (m) fd.set("mode", m);
    if (config) fd.set("sheets", JSON.stringify(config.map(({ name, use, ticket }) => ({ name, use, ticket }))));
    startTransition(() => action(fd));
  }

  const reset = () => {
    setAnalyzed(false);
    setCommitted(false);
    setSheets(null);
    setDirty(false);
  };

  return (
    <div className="space-y-5">
      <label className="block space-y-2 text-sm font-medium">
        Archivo Excel (.xlsx, máximo 5 MB)
        <input className="input" type="file" accept=".xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); reset(); }} />
      </label>

      <p className="text-sm text-slate-600">
        La primera fila debe tener los encabezados. Se reconocen <b>Nombre</b> (o Nombres + Apellido paterno/materno),{" "}
        <b>DNI/Documento</b>, <b>Código</b> (Id RH…), <b>Fecha de asistencia</b>, Tipo de documento, Correo, Celular, Empresa y
        Cargo. Correo y celular son opcionales. Si el documento ya está en la base, se actualizan sus datos. Al analizar,
        eliges qué hacer con cada hoja del Excel (invitados, confirmados, lista negra o no cargar) y si sus personas reciben
        ticket de sorteo.
      </p>

      <button type="button" disabled={!file || previewPending} className="btn-dark" onClick={() => { setAnalyzed(true); setCommitted(false); submit(previewAction, undefined, null); }}>
        {previewPending ? <Loader2 className="size-4 animate-spin" /> : <FileSpreadsheet className="size-4" />}
        {previewPending ? "Analizando…" : "Analizar Excel y mostrar vista previa"}
      </button>

      {analyzed && !committed && !previewPending && preview.message && (
        <div className="space-y-4">
          <p role="status" className={`rounded-xl p-3 text-sm ${preview.ok && !preview.message.startsWith("Atención") ? "bg-slate-50 text-slate-700" : "bg-amber-50 text-amber-800"}`}>
            {preview.message}
          </p>
          {sheets && sheets.length > 0 && (
            <>
              <SheetOptions sheets={sheets} onChange={(next) => { setSheets(next); setDirty(true); }} />
              {dirty && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                  Cambiaste las opciones de las hojas.
                  <button type="button" className="btn-dark py-1.5" onClick={() => submit(previewAction)}>
                    Aplicar y actualizar vista previa
                  </button>
                </div>
              )}
            </>
          )}
          {preview.ok && (
            <>
              {preview.columns && (
                <div className="rounded-xl border border-slate-200 p-3 text-sm">
                  <p className="font-medium text-slate-700">Columnas reconocidas</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {preview.columns.used.map((c) => (
                      <span key={c.field} className="rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-800">
                        {c.field} ← «{c.header}»
                      </span>
                    ))}
                  </div>
                  {preview.columns.ignored.length > 0 && (
                    <p className="mt-2 text-xs text-amber-700">No se usan: {preview.columns.ignored.map((h) => `«${h}»`).join(", ")}</p>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 text-center text-sm sm:grid-cols-4">
                <Stat label="A cargar" value={preview.total ?? 0} tone="text-slate-900" />
                <Stat label="Nuevos" value={(preview.total ?? 0) - preview.updates} tone="text-emerald-700" />
                <Stat label="Actualizan datos" value={preview.updates} tone="text-slate-600" />
                <Stat label="Con observaciones" value={preview.invalid} tone="text-amber-600" />
              </div>
              {preview.issues && preview.issues.length > 0 && file && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
                  <p className="text-sm text-amber-900"><b>{preview.issues.length}</b> filas con observaciones</p>
                  <IssueButtons eventId={eventId} issues={preview.issues} fileName={file.name} />
                </div>
              )}
              <div className="max-h-80 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr><th className="p-2">Fila</th><th className="p-2">Nombre</th><th className="p-2">Documento</th><th className="p-2">Código</th><th className="p-2">Fecha</th><th className="p-2">Correo</th><th className="p-2">Inscripción</th><th className="p-2">Resultado</th></tr>
                  </thead>
                  <tbody>
                    {preview.preview.map((r) => (
                      <tr key={`${r.sheetName ?? ""}-${r.line}`} className="border-t border-slate-100">
                        <td className="p-2">{r.sheetName && `${r.sheetName} · `}{r.line}</td>
                        <td className="p-2">{r.name}</td>
                        <td className="p-2">{r.documentType} {r.document}</td>
                        <td className="p-2">{r.code || "—"}</td>
                        <td className="p-2 whitespace-nowrap">{r.dateText || "—"}</td>
                        <td className="p-2">{r.email || "—"}</td>
                        <td className="p-2">
                          {r.confirm ? (r.companions.map((c) => c.full_name).join(", ") || "Confirmado") : "—"}
                          {r.noRaffle && <span className="block text-amber-700">Limpieza · sin sorteo</span>}
                        </td>
                        <td className={`p-2 ${r.errors.length ? "text-amber-700" : "text-emerald-700"}`}>{r.errors.join("; ") || (r.exists ? "Actualiza" : "Nuevo")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(preview.total ?? 0) > 0 && !dirty && (
                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" className="btn-brand" onClick={() => { setMode("all"); setCommitted(true); submit(commitAction, "all"); }}>
                    <Upload className="size-4" />
                    {preview.invalid > 0 ? `Cargar lista completa (${preview.total})` : `Cargar ${preview.total} ${preview.total === 1 ? "invitado" : "invitados"}`}
                  </button>
                  {preview.invalid > 0 && preview.valid > 0 && (
                    <button type="button" className="btn-ghost" onClick={() => { setMode("valid"); setCommitted(true); submit(commitAction, "valid"); }}>
                      Cargar solo filas sin observaciones ({preview.valid})
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {committed && (commitPending || !result.message) && (
        <div role="status" className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-5 text-sm">
          <Loader2 className="size-5 shrink-0 animate-spin text-slate-500" />
          <div>
            <p className="font-semibold">Cargando {(mode === "all" ? preview.total ?? 0 : preview.valid).toLocaleString("es-PE")} invitados…</p>
            <p className="text-slate-500">Puede tardar unos segundos. No cierres esta página.</p>
          </div>
        </div>
      )}

      {committed && !commitPending && result.message && (
        result.ok ? (
          <div role="status" className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5">
            <p className="flex items-center gap-2 text-lg font-semibold text-emerald-900">
              <CheckCircle2 className="size-5" /> Base de invitados cargada
            </p>
            <p className="mt-1 text-sm text-emerald-800">{result.message}</p>
            {file && Boolean(result.issues?.length || preview.issues?.length) && (
              <div className="mt-3"><IssueButtons eventId={eventId} issues={[...(preview.issues ?? []), ...(result.issues ?? [])]} fileName={file.name} /></div>
            )}
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href={`/admin/eventos/${eventId}/invitados`} className="btn-brand"><Users className="size-4" /> Ver invitados</Link>
              <Link href={`/admin/eventos/${eventId}`} className="btn-ghost">Volver al evento</Link>
              <button type="button" className="btn-ghost" onClick={reset}>Cargar otro Excel</button>
            </div>
          </div>
        ) : (
          <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">
            <p className="flex items-center gap-2 font-semibold"><AlertCircle className="size-4" /> {result.message}</p>
            <button type="button" className="btn-ghost mt-3" onClick={() => setCommitted(false)}>Volver a la vista previa</button>
          </div>
        )
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <p className={`text-2xl font-bold tabular-nums ${tone}`}>{value}</p>
      <p className="text-slate-500">{label}</p>
    </div>
  );
}
