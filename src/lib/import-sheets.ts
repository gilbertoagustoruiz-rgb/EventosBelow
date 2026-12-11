export type SheetRole = "roster" | "blacklist" | "cleaning" | "confirmed" | "unknown";

const ROLES = new Map<string, SheetRole>([
  ["total trabajadores", "roster"],
  ["padron", "roster"],
  ["padron general", "roster"],
  ["base de invitados", "roster"],
  ["invitados", "roster"],
  ["lista negra", "blacklist"],
  ["personal limpieza", "cleaning"],
  ["personal de limpieza", "cleaning"],
  ["limpieza selalima", "cleaning"],
  ["confirmados", "confirmed"],
]);

export function identifyImportSheets(names: string[], rosterCandidates: boolean[] = []) {
  const headings = names.map((name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim());
  const roles = headings.map((heading) => ROLES.get(heading) ?? "unknown");
  const primaryRoster = headings.indexOf("total trabajadores");
  const namedRoster = primaryRoster >= 0 ? primaryRoster : roles.indexOf("roster");
  const inferredRoster = roles.findIndex((role, index) => role === "unknown" && rosterCandidates[index]);
  const roster = namedRoster >= 0 ? namedRoster : roles.length === 1 ? roles.indexOf("unknown") : inferredRoster;
  const blacklist = roles.indexOf("blacklist");
  const cleaning = roles.indexOf("cleaning");
  const confirmed = roles.indexOf("confirmed");
  return names.map((name, index) => ({
    name,
    role: index === roster ? "roster" as const : roles[index],
    // «Confirmados» marca quiénes del padrón confirmaron: solo se usa si hay padrón
    imported: index === roster || index === blacklist || index === cleaning || (index === confirmed && roster >= 0),
    inferred: index === roster && namedRoster < 0,
  }));
}
