"use client";

import { SeatingMapViewer } from "@/components/seating-map-viewer";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import {
  AlertTriangle,
  Ban,
  Barcode,
  CalendarX2,
  CheckCircle2,
  IdCard,
  Loader2,
  ScanLine,
  Search,
  SearchX,
  ShieldOff,
  User,
  UserPlus,
  Users,
  X,
  XCircle,
} from "lucide-react";
import {
  getDateStats,
  lookupRegistration,
  performCheckIn,
  searchRegistrations,
  type CheckinPerson,
  type DateStats,
  type LookupResult,
} from "@/app/checkin/actions";
import { QrScanner } from "./qr-scanner";
import { feedback, parseScan } from "./feedback";
import { useScannerGun } from "./use-scanner-gun";
import { formatClock, formatDayShort, formatTime } from "@/lib/format";
import type { EventDate } from "@/lib/types";

const NO_RAFFLE_MESSAGE = "NO RECIBEN TICKET DE SORTEO";

type Mode = "scan" | "document" | "search";
type Method = "QR" | "DOCUMENTO" | "BUSQUEDA";
const AUTO_RESET_MS = 3500;

interface Props {
  eventId: string;
  /** Enlace general de acreditación: si viene, las acciones no requieren sesión */
  accessKey?: string;
  eventName: string;
  timezone: string;
  dates: EventDate[];
  initialDateId: string;
  /** Nombre de quien acredita (se muestra en el encabezado) */
  operator?: string | null;
  /** Evento «solo asistencia»: no hay QR de entrada, se empieza por DNI o código */
  attendanceOnly?: boolean;
  /** Marca del evento: variables CSS y logo */
  brand?: { style: React.CSSProperties; logoUrl: string | null; logoOnDark: boolean };
  /** Plano de asientos del evento (opcional) */
  seatingMap?: { imageUrl: string; pdfUrl: string | null; name: string | null } | null;
}

export function CheckinConsole({ eventId, accessKey, eventName, timezone, dates, initialDateId, operator, attendanceOnly, seatingMap, brand }: Props) {
  const key = accessKey;
  const [dateId, setDateId] = useState(initialDateId);
  const [mode, setMode] = useState<Mode>(attendanceOnly ? "document" : "scan"); // con confirmación, el escáner QR es la primera opción
  const [result, setResult] = useState<LookupResult | null>(null);
  const [method, setMethod] = useState<Method>("DOCUMENTO");
  const [stats, setStats] = useState<DateStats | null>(null);
  const [busy, startBusy] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // --- Métricas --------------------------------------------------------------------
  const refreshStats = useCallback(() => {
    getDateStats(eventId, dateId, key).then(setStats).catch(() => {});
  }, [eventId, dateId, key]);

  useEffect(() => {
    refreshStats();
    const id = setInterval(refreshStats, 30_000);
    return () => clearInterval(id);
  }, [refreshStats]);

  const clearResult = useCallback(() => {
    if (resetTimer.current) clearTimeout(resetTimer.current);
    setResult(null);
    setError(null);
  }, []);

  useEffect(clearResult, [dateId, clearResult]);

  const show = useCallback(
    (r: LookupResult) => {
      if (resetTimer.current) clearTimeout(resetTimer.current);
      setResult(r);
      window.scrollTo({ top: 0, behavior: "smooth" });
      feedback(r.state === "VALID" || r.justCheckedIn ? "ok" : "error");
      // Tras un ingreso exitoso volvemos solos a la cámara o al campo de documento
      if (r.justCheckedIn && mode !== "search" && !seatingMap) {
        resetTimer.current = setTimeout(() => setResult(null), AUTO_RESET_MS);
      }
      if (r.justCheckedIn) refreshStats();
    },
    [mode, refreshStats, seatingMap],
  );

  const run = useCallback(
    (fn: () => Promise<LookupResult>) => {
      setError(null);
      startBusy(async () => {
        try {
          show(await fn());
        } catch {
          setError("Error de conexión. Intenta nuevamente.");
          feedback("error");
        }
      });
    },
    [show],
  );

  // --- Acciones --------------------------------------------------------------------
  /** Cámara, pistola lectora o campo de DNI: QR del ticket, DNI físico (barras/MRZ) o código. */
  const onRead = useCallback(
    (text: string) => {
      const parsed = parseScan(text);
      if (!parsed) {
        setMethod("QR");
        show({ state: "NOT_FOUND", person: null });
        return;
      }
      if ("token" in parsed) {
        setMethod("QR");
        run(() => lookupRegistration({ eventId, key, eventDateId: dateId, token: parsed.token, method: "QR" }));
      } else {
        setMethod("DOCUMENTO");
        run(() => lookupRegistration({ eventId, key, eventDateId: dateId, codes: parsed.codes, method: "DOCUMENTO" }));
      }
    },
    [eventId, key, dateId, run, show],
  );
  const onScan = onRead;
  const onCode = onRead;

  // Pistola lectora: funciona en cualquier modo, también con un resultado en pantalla
  const [gunFlash, setGunFlash] = useState(false);
  useEffect(() => {
    if (!gunFlash) return;
    const t = setTimeout(() => setGunFlash(false), 2000);
    return () => clearTimeout(t);
  }, [gunFlash]);
  useScannerGun((text) => {
    if (busy) return;
    if (resetTimer.current) clearTimeout(resetTimer.current);
    setGunFlash(true);
    onRead(text);
  });

  const onPick = (p: CheckinPerson) => {
    setMethod("BUSQUEDA");
    run(() =>
      lookupRegistration(
        p.fromBase
          ? { eventId, key, eventDateId: dateId, inviteeId: p.id, method: "BUSQUEDA" }
          : { eventId, key, eventDateId: dateId, registrationId: p.id, method: "BUSQUEDA" },
      ),
    );
  };

  const onCheckIn = (holder: boolean, companionIds: string[]) => {
    if (!result?.person) return;
    const p = result.person;
    // Invitado de la base (solo asistencia): se inscribe recién al confirmar el ingreso
    const target = p.fromBase ? { inviteeId: p.id } : { registrationId: p.id };
    run(() => performCheckIn({ eventId, key, eventDateId: dateId, ...target, holder, companionIds, method }));
  };

  const switchMode = (m: Mode) => {
    setMode(m);
    clearResult();
  };

  return (
    <div
      style={{
        ...brand?.style,
        // Fondo oscuro teñido con la marca del evento
        background: "radial-gradient(120% 60% at 100% 0%, color-mix(in srgb, var(--brand-2) 28%, transparent) 0%, transparent 60%), linear-gradient(180deg, color-mix(in srgb, var(--brand-dark) 70%, #020617) 0%, #020617 70%)",
      }}
      className="on-dark mx-auto flex min-h-dvh max-w-xl flex-col bg-slate-950 text-white"
    >
      {/* Encabezado ------------------------------------------------------------------ */}
      <header
        className="sticky top-0 z-10 space-y-3 border-b border-white/10 px-4 pb-3 pt-4 backdrop-blur"
        style={{ backgroundColor: "color-mix(in srgb, color-mix(in srgb, var(--brand-dark) 60%, #020617) 94%, transparent)" }}
      >
        <div aria-hidden className="absolute inset-x-0 top-0 h-1" style={{ background: "linear-gradient(90deg, var(--brand), var(--brand-2))" }} />
        <div className="flex items-center justify-between gap-3">
          {brand?.logoUrl && (
            <span className={`grid h-11 w-14 shrink-0 place-items-center overflow-hidden rounded-xl ${brand.logoOnDark ? "bg-white/5" : "bg-white"} p-1.5`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={brand.logoUrl} alt="" className="max-h-full max-w-full object-contain" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-xs uppercase tracking-widest text-slate-400">
              Acreditación{operator ? ` · ${operator}` : ""}
            </p>
            <h1 className="truncate text-lg font-semibold">{eventName}</h1>
          </div>
          {stats && (
            <div className="shrink-0 text-right">
              <p className="text-2xl font-bold tabular-nums leading-none">
                {stats.peopleCheckedIn}
                <span className="text-base font-medium text-slate-400">/{stats.seatsTaken}</span>
              </p>
              <p className="text-xs text-slate-400">ingresados</p>
            </div>
          )}
        </div>

        {stats && stats.seatsTaken > 0 && (
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-brand-glow transition-all"
              style={{ width: `${Math.min(100, (stats.peopleCheckedIn / stats.seatsTaken) * 100)}%` }}
            />
          </div>
        )}

        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Fecha activa">
          {dates.map((d) => (
            <button
              key={d.id}
              aria-pressed={d.id === dateId}
              disabled={busy}
              onClick={() => setDateId(d.id)}
              className={[
                "shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition",
                d.id === dateId ? "bg-white text-slate-900" : "bg-white/10 text-slate-200 hover:bg-white/15",
              ].join(" ")}
            >
              {formatDayShort(d.event_day)} · {formatTime(d.starts_at)}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-xl bg-white/5 p-1" inert={busy}>
          <ModeButton active={mode === "scan"} onClick={() => switchMode("scan")}>
            <ScanLine className="size-4" /> Escanear QR
          </ModeButton>
          <ModeButton active={mode === "document"} onClick={() => switchMode("document")}>
            <IdCard className="size-4" /> DNI o código
          </ModeButton>
          <ModeButton active={mode === "search"} onClick={() => switchMode("search")}>
            <Search className="size-4" /> Por nombre
          </ModeButton>
        </div>
      </header>

      <main className="flex-1 space-y-4 px-4 py-4 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {error && (
          <p role="alert" className="flex items-center gap-2 rounded-xl bg-amber-500/15 p-3 text-sm text-amber-200">
            <AlertTriangle className="size-4" /> {error}
          </p>
        )}

        {mode === "scan" && (
          // La cámara queda encendida pero oculta mientras se muestra el resultado (reanuda al instante)
          <div className={result ? "hidden" : "relative"}>
            <p className="mb-3 text-center text-sm text-slate-400">Coloca el QR del ticket o el código de barras del DNI frente a la cámara.</p>
            <QrScanner onScan={onScan} paused={busy || Boolean(result)} />
            {busy && !result && (
              <div className="absolute inset-0 grid place-items-center">
                <Loader2 className="size-10 animate-spin" />
              </div>
            )}
          </div>
        )}

        {mode === "document" && !result && <DocumentPanel onSubmit={onCode} busy={busy} />}

        {mode === "search" && !result && (
          <SearchPanel eventId={eventId} accessKey={key} activeDateId={dateId} onPick={onPick} busy={busy} />
        )}

        {result && (
          <ResultPanel
            key={`${result.person?.id ?? "x"}-${result.justCheckedIn ?? 0}-${result.state}`}
            result={result}
            timezone={timezone}
            busy={busy}
            onCheckIn={onCheckIn}
            onClose={clearResult}
            seatingMap={seatingMap}
          />
        )}

        {!result && (
          <p className={`flex items-center justify-center gap-2 rounded-xl px-3 py-2 text-center text-xs transition ${gunFlash ? "bg-emerald-500/15 text-emerald-300" : "text-slate-500"}`}>
            <Barcode className="size-4 shrink-0" />
            ¿Tienes pistola lectora? Escanea el QR del ticket o el código del DNI físico en cualquier momento.
          </p>
        )}
      </main>
    </div>
  );
}

// =====================================================================================
// Ingreso por DNI o código de vendedor (búsqueda exacta)
// =====================================================================================

function DocumentPanel({ onSubmit, busy }: { onSubmit: (code: string) => void; busy: boolean }) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const v = value.trim();
        if (v.length >= 3) onSubmit(v);
      }}
    >
      <label htmlFor="checkin-code" className="block text-sm font-medium text-slate-300">
        DNI o código del trabajador
      </label>
      <input
        ref={ref}
        id="checkin-code"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Escribe o escanea el DNI"
        autoComplete="off"
        autoCapitalize="characters"
        className="w-full rounded-xl border border-white/10 bg-white/5 px-4 py-4 text-center font-mono text-2xl tracking-widest text-white placeholder:text-base placeholder:tracking-normal placeholder:text-slate-500 outline-none focus:border-white/30 focus:ring-4 focus:ring-white/10"
      />
      <button type="submit" disabled={busy || value.trim().length < 3} className="btn w-full bg-white py-3.5 text-base text-slate-900 hover:bg-slate-100 disabled:opacity-50">
        {busy ? <Loader2 className="size-5 animate-spin" /> : <IdCard className="size-5" />} Verificar asistencia
      </button>
      <p className="text-xs text-slate-400">Funciona con el DNI del titular o de sus acompañantes, el código del trabajador o la lectura de una pistola.</p>
    </form>
  );
}

// =====================================================================================
// Resultado de la validación (verde / rojo)
// =====================================================================================

function latestEntry(p: CheckinPerson) {
  const times = [p.holderCheckedInAt, ...p.companions.map((c) => c.checkedInAt)].filter(Boolean) as string[];
  return times.sort().at(-1) ?? null;
}

function ResultPanel({
  result,
  timezone,
  busy,
  onCheckIn,
  onClose,
  seatingMap,
}: {
  result: LookupResult;
  timezone: string;
  busy: boolean;
  onCheckIn: (holder: boolean, companionIds: string[]) => void;
  onClose: () => void;
  seatingMap?: Props["seatingMap"];
}) {
  const { state, person, justCheckedIn } = result;
  const ok = state === "VALID" || Boolean(justCheckedIn);

  // Selección: por defecto todas las personas pendientes
  const [holder, setHolder] = useState(Boolean(person && !person.holderCheckedInAt));
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(person?.companions.filter((c) => !c.checkedInAt && !c.blocked).map((c) => c.id) ?? []),
  );
  const count = (holder ? 1 : 0) + selected.size;

  const firstEntry = person?.holderCheckedInAt ?? (person ? latestEntry(person) : null);
  const view = justCheckedIn
    ? {
        icon: <CheckCircle2 />,
        title: person?.noRaffle ? "Ingreso autorizado" : "Ingreso registrado",
        subtitle: justCheckedIn === 1 ? "Puede pasar" : `Pueden pasar ${justCheckedIn} personas`,
      }
    : {
        DENIED: { icon: <SearchX />, title: "INGRESO DENEGADO", subtitle: "Documento bloqueado para este evento" },
        VALID: {
          icon: <CheckCircle2 />,
          title: "Registro válido",
          subtitle:
            person && (person.holderCheckedInAt || person.companions.some((c) => c.checkedInAt))
              ? "Hay personas pendientes de ingresar"
              : "Confirma el ingreso",
        },
        ALREADY_IN: {
          icon: <XCircle />,
          title: "Ya ingresó",
          subtitle: firstEntry ? `Esta persona ya ingresó al evento a las ${formatClock(firstEntry, timezone)} — no registres un nuevo ingreso` : "Este registro ya fue usado",
        },
        WRONG_DATE: {
          icon: <CalendarX2 />,
          title: "Fecha incorrecta",
          subtitle: result.registeredDay ? `Inscrito para el ${formatDayShort(result.registeredDay)}` : "Inscrito para otra fecha",
        },
        CANCELLED: { icon: <Ban />, title: "Inscripción cancelada", subtitle: "No tiene acceso" },
        NOT_FOUND: { icon: <SearchX />, title: "No encontrado", subtitle: "No hay inscripción con ese QR, documento o código en este evento" },
        FULL: { icon: <Ban />, title: "Aforo completo", subtitle: "Esta fecha ya llegó a su aforo máximo. Consulta con el coordinador." },
        NO_ACCESS: {
          icon: <ShieldOff />,
          title: "Sin acceso",
          subtitle: "Ya no tienes acceso a este evento. Consulta con el coordinador o supervisor.",
        },
      }[state];

  const canAct = state === "VALID" && !justCheckedIn;
  // Al cerrar un registro válido sin confirmar, se pregunta qué hacer
  const [askClose, setAskClose] = useState(false);
  // Acceso válido: amarillo claro si no recibe ticket de sorteo, celeste si recibe ticket
  const tone = ok ? (person?.noRaffle ? "amber" : "sky") : "red";

  return (
    <section
      aria-live="assertive"
      data-tone={tone === "red" ? undefined : "light"}
      className={[
        "overflow-hidden rounded-2xl ring-2",
        tone === "amber" ? "bg-amber-100 text-amber-950 ring-amber-300" : tone === "sky" ? "bg-sky-100 text-sky-950 ring-sky-300" : "bg-red-600 ring-red-400",
      ].join(" ")}
    >
      <div className="flex items-start gap-3 p-5">
        <span className="[&>svg]:size-12">{view.icon}</span>
        <div className="flex-1">
          <h2 className="text-2xl font-bold leading-tight sm:text-3xl">{view.title}</h2>
          {state === "ALREADY_IN" && !justCheckedIn && firstEntry ? (
            <>
              <p className="mt-1 text-white/90">Esta persona ya ingresó al evento a las</p>
              <p className="text-4xl font-extrabold tabular-nums leading-tight">{formatClock(firstEntry, timezone)}</p>
              <p className="mt-1 text-sm font-semibold text-white/90">No registres un nuevo ingreso.</p>
            </>
          ) : (
            <p className="mt-0.5 text-white/90">{view.subtitle}</p>
          )}
        </div>
        <button
          onClick={() => (canAct && count > 0 ? setAskClose(true) : onClose())}
          disabled={busy}
          aria-label="Cerrar resultado"
          className="grid size-11 place-items-center rounded-full hover:bg-white/15 disabled:opacity-50"
        >
          <X className="size-5" />
        </button>
      </div>

      {person && (
        <ul className="space-y-2 bg-slate-950/25 p-4">
          <PersonRow
            icon={<User className="size-4" />}
            name={person.fullName}
            detail={[person.withoutDocument ? "Sin DNI" : `${person.documentType} ${person.documentNumber}`, person.employeeCode && `Cód. ${person.employeeCode}`, person.company].filter(Boolean).join(" · ")}
            checkedAt={person.holderCheckedInAt}
            timezone={timezone}
            selectable={canAct}
            checked={holder}
            onToggle={() => setHolder((v) => !v)}
          />
          {person.noRaffle && state !== "DENIED" && (
            <li className="rounded-xl bg-amber-400 px-4 py-3 text-center text-base font-extrabold text-amber-950">
              {NO_RAFFLE_MESSAGE}
            </li>
          )}
          {person.details && person.details.length > 0 && (
            <li>
              <dl className="grid grid-cols-2 gap-2 rounded-xl bg-white/10 p-3">
                {person.details.map((d) => (
                  <div key={d.label} className={`min-w-0 ${d.value.length > 22 ? "col-span-2" : ""}`}>
                    <dt className="truncate text-[11px] uppercase tracking-wide text-white/60">{d.label}</dt>
                    <dd className="break-words text-base font-semibold leading-snug">{d.value}</dd>
                  </div>
                ))}
              </dl>
            </li>
          )}
          {person.companions.map((c, i) => (
            <PersonRow
              key={c.id}
              icon={<UserPlus className="size-4" />}
              name={c.fullName}
              detail={
                c.blocked
                  ? `Acompañante ${i + 1} · INGRESO DENEGADO`
                  : `Acompañante ${i + 1}${c.documentNumber ? ` · ${c.documentType ?? ""} ${c.documentNumber}` : " · Sin DNI registrado"}` +
                    (c.extra && Object.keys(c.extra).length ? ` · ${companionFacts(c.extra)}` : "")
              }
              checkedAt={c.checkedInAt}
              timezone={timezone}
              selectable={canAct && !c.blocked}
              checked={selected.has(c.id)}
              onToggle={() =>
                setSelected((s) => {
                  const n = new Set(s);
                  if (n.has(c.id)) n.delete(c.id);
                  else n.add(c.id);
                  return n;
                })
              }
            />
          ))}
        </ul>
      )}

      {/* Plano: aparece cuando el ingreso ya está confirmado, para indicarle a la persona dónde ubicarse */}
      {seatingMap && (justCheckedIn || state === "ALREADY_IN") && (
        <div className="space-y-2 bg-slate-950/25 px-4 pb-1 pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Plano de asientos</p>
            <SeatingMapViewer
              {...seatingMap}
              label="Ampliar"
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-medium hover:bg-white/25"
            />
          </div>
          <div className="max-h-[55vh] overflow-auto rounded-lg bg-white">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={seatingMap.imageUrl} alt="Plano de asientos" className="block h-auto w-full" />
          </div>
        </div>
      )}

      <div className="p-4">
        {canAct ? (
          <button
            onClick={() => onCheckIn(holder, [...selected])}
            disabled={busy || count === 0}
            className={`btn w-full py-3.5 text-base text-white disabled:opacity-60 ${tone === "amber" ? "bg-amber-700 hover:bg-amber-800" : "bg-sky-700 hover:bg-sky-800"}`}
          >
            {busy ? <Loader2 className="size-5 animate-spin" /> : <Users className="size-5" />}
            {count === 0 ? "Selecciona quién ingresa" : count === 1 ? "Confirmar ingreso" : `Confirmar ingreso de ${count} personas`}
          </button>
        ) : (
          <button onClick={onClose} className={`btn w-full py-3 text-white ${tone === "red" ? "bg-white/15 hover:bg-white/25" : "bg-slate-900 hover:bg-slate-800"}`}>
            {justCheckedIn ? "Acreditar a otra persona" : "Volver"}
          </button>
        )}
      </div>
      {askClose && (
        <div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="close-confirm-title"
          className="fixed inset-0 z-50 grid place-items-center bg-slate-950/80 p-4"
          onKeyDown={(e) => e.key === "Escape" && setAskClose(false)}
        >
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5 text-slate-900 shadow-xl">
            <div>
              <h3 id="close-confirm-title" className="text-lg font-bold">¿Estás seguro de cancelar?</h3>
              <p className="mt-1 text-sm text-slate-600">
                {person?.fullName ?? "Esta persona"} aún no tiene registrado su ingreso.
              </p>
            </div>
            <button
              autoFocus
              type="button"
              disabled={busy}
              onClick={() => { setAskClose(false); onCheckIn(holder, [...selected]); }}
              className="btn w-full bg-emerald-600 py-3 text-base text-white hover:bg-emerald-700"
            >
              <CheckCircle2 className="size-5" /> Confirmar asistencia al evento
            </button>
            <button
              type="button"
              onClick={() => { setAskClose(false); onClose(); }}
              className="btn w-full border border-red-300 bg-white py-3 text-base text-red-700 hover:bg-red-50"
            >
              <X className="size-5" /> Cancelar asistencia al evento
            </button>
            <button type="button" onClick={() => setAskClose(false)} className="w-full text-center text-sm text-slate-500 underline">
              Volver a la tarjeta
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Datos del invitado en una línea: «11 años · Talla 70 · Nac. 06/12/2015» */
function companionFacts(extra: Record<string, string>) {
  return Object.entries(extra)
    .map(([k, v]) => {
      if (/edad/i.test(k) && /^\d+$/.test(v)) return `${v} ${v === "1" ? "año" : "años"}`;
      if (/nacimiento/i.test(k)) return `Nac. ${v}`;
      if (/^(sexo|genero|género)$/i.test(k.trim())) return v;
      const label = k.trim().toLowerCase();
      return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${v}`;
    })
    .join(" · ");
}

function PersonRow({
  icon,
  name,
  detail,
  checkedAt,
  timezone,
  selectable,
  checked,
  onToggle,
}: {
  icon: React.ReactNode;
  name: string;
  detail: string;
  checkedAt: string | null;
  timezone: string;
  selectable: boolean;
  checked: boolean;
  onToggle: () => void;
}) {
  const pending = !checkedAt;
  const content = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-white/15">{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-lg font-semibold leading-snug">{name}</p>
        <p className="break-words text-sm text-white/75">{detail}</p>
      </div>
      {checkedAt ? (
        <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-900">
          Ingresó {formatClock(checkedAt, timezone)}
        </span>
      ) : selectable ? (
        <input type="checkbox" checked={checked} onChange={onToggle} className="size-6 shrink-0 accent-white" aria-label={`Ingresa ${name}`} />
      ) : (
        <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-1 text-xs font-semibold">Pendiente</span>
      )}
    </>
  );
  return (
    <li>
      {selectable && pending ? (
        <label className="flex cursor-pointer items-center gap-3 rounded-xl p-1">{content}</label>
      ) : (
        <div className="flex items-center gap-3 rounded-xl p-1">{content}</div>
      )}
    </li>
  );
}

// =====================================================================================
// Búsqueda manual predictiva
// =====================================================================================

function SearchPanel({
  eventId,
  accessKey,
  activeDateId,
  onPick,
  busy,
}: {
  eventId: string;
  accessKey?: string;
  activeDateId: string;
  onPick: (p: CheckinPerson) => void;
  busy: boolean;
}) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<CheckinPerson[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [noAccess, setNoAccess] = useState(false);
  const reqId = useRef(0);

  useEffect(() => {
    const term = q.trim();
    const id = ++reqId.current;
    setItems([]);
    setSearchError(false);
    if (term.length < 2) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const res = await searchRegistrations({ eventId, key: accessKey, q: term, eventDateId: activeDateId || undefined });
        if (id === reqId.current) {
          setNoAccess(res === null);
          setItems(res ?? []);
          setLoading(false);
        }
      } catch {
        if (id === reqId.current) {
          setSearchError(true);
          setLoading(false);
        }
      }
    }, 250);
    return () => {
      clearTimeout(t);
      reqId.current++;
    };
  }, [q, eventId, accessKey, activeDateId]);

  return (
    <div className="space-y-3">
      <label htmlFor="checkin-search" className="block text-sm font-medium text-slate-300">Encuentra al asistente</label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3.5 top-1/2 size-5 -translate-y-1/2 text-slate-400" />
        <input
          autoFocus
          id="checkin-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Nombre, correo, DNI o código…"
          inputMode="search"
          autoComplete="off"
          className="w-full rounded-xl border border-white/10 bg-white/5 py-3.5 pl-11 pr-10 text-base text-white placeholder:text-slate-500 outline-none focus:border-white/30 focus:ring-4 focus:ring-white/10"
        />
        {loading && <Loader2 className="absolute right-3.5 top-1/2 size-5 -translate-y-1/2 animate-spin text-slate-400" />}
      </div>
      <p role="status" className="text-sm text-slate-300">
        {loading
          ? "Buscando asistentes…"
          : noAccess
            ? ""
            : searchError
              ? "No se pudo buscar. Revisa tu conexión e inténtalo otra vez."
              : q.trim().length >= 2 && items.length
                ? `${items.length} coincidencias. Selecciona una para verificar el ingreso.`
                : ""}
      </p>

      {noAccess && !loading && (
        <div role="alert" className="flex gap-3 rounded-xl bg-red-600 p-4 text-white">
          <ShieldOff className="mt-0.5 size-6 shrink-0" />
          <div>
            <p className="font-semibold">Sin acceso</p>
            <p className="text-sm text-white/85">Ya no tienes acceso a este evento. Consulta con el coordinador o supervisor.</p>
          </div>
        </div>
      )}

      {q.trim().length >= 2 && !loading && !searchError && !noAccess && items.length === 0 && (
        <p className="py-8 text-center text-slate-400">Sin resultados para “{q.trim()}”.</p>
      )}

      <ul className="divide-y divide-white/5 overflow-hidden rounded-xl bg-white/5">
        {items.map((p) => {
          const otherDate = p.eventDateId !== activeDateId;
          const done = Boolean(p.holderCheckedInAt) && p.companions.every((c) => c.checkedInAt);
          return (
            <li key={p.id}>
              <button
                onClick={() => onPick(p)}
                disabled={busy}
                className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5 disabled:opacity-60"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.fullName}</p>
                  {p.blocked && <p className="text-xs font-semibold text-red-400">INGRESO DENEGADO</p>}
                  {p.noRaffle && !p.blocked && <p className="text-xs font-semibold text-amber-300">{NO_RAFFLE_MESSAGE}</p>}
                  <p className="truncate text-sm text-slate-400">
                    {p.withoutDocument ? "Sin DNI" : `${p.documentType} ${p.documentNumber}`}
                    {p.employeeCode && ` · Cód. ${p.employeeCode}`}
                    {p.companions.length > 0 && ` · +${p.companions.length} acompañante${p.companions.length > 1 ? "s" : ""}`}
                  </p>
                </div>
                <StatusPill
                  label={p.status === "CANCELADO" ? "Cancelado" : otherDate ? "Otra fecha" : done ? "Ingresó" : "Pendiente"}
                  tone={p.status === "CANCELADO" || otherDate ? "red" : done ? "slate" : "green"}
                />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function StatusPill({ label, tone }: { label: string; tone: "green" | "red" | "slate" }) {
  const cls = {
    green: "bg-emerald-500/15 text-emerald-300",
    red: "bg-red-500/15 text-red-300",
    slate: "bg-white/10 text-slate-300",
  }[tone];
  return <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{label}</span>;
}

function ModeButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={[
        "flex items-center justify-center gap-1.5 rounded-lg px-1 py-2 text-xs font-semibold transition sm:text-sm",
        active ? "bg-white text-slate-900" : "text-slate-300 hover:text-white",
      ].join(" ")}
    >
      {children}
    </button>
  );
}
