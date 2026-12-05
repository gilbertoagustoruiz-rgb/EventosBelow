const normalizeAnswer = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase();

export function parseImportConfirmation(holder: string, slots: { status: string; name: string }[]) {
  const holderStatus = normalizeAnswer(holder);
  const errors: string[] = [];
  const companions: { full_name: string }[] = [];
  if (holderStatus && holderStatus !== "SI" && holderStatus !== "NO") {
    errors.push("Confirmación del titular: usa SI o NO");
  }
  slots.forEach(({ status: raw, name: rawName }, index) => {
    const status = normalizeAnswer(raw);
    const name = rawName.trim().replace(/\s+/g, " ");
    const slot = index + 1;
    if (status === "SI") {
      if (name.length < 3) errors.push("Invitado " + slot + ": falta un nombre válido para el acompañante confirmado");
      else if (companions.some((c) => c.full_name.toLowerCase() === name.toLowerCase())) errors.push("El acompañante confirmado está repetido");
      else companions.push({ full_name: name });
    } else if (status && status !== "NO") {
      errors.push("Confirmación " + slot + ": usa SI o NO");
    }
  });
  if (holderStatus === "NO" && companions.length) errors.push("Hay acompañantes confirmados y el titular indicó NO");
  return { wantsConfirmation: holderStatus === "SI" || companions.length > 0, companions, errors };
}

const normalizeHeading = (heading: string) => normalizeAnswer(heading).replace(/[^A-Z0-9]+/g, " ").trim();
const companionHeading = /^(?:INVITADO|ACOMPANANTE) ([1-9][0-9]*)$/;

export function limitsCompanionsToBase(headers: string[]) {
  return headers.some((heading) => companionHeading.test(normalizeHeading(heading)));
}

export const companionNameKey = (name: string) => normalizeAnswer(name).replace(/\s+/g, " ");

export function unauthorizedCompanion(names: string[], allowedNames: string[]) {
  const available = new Set(allowedNames.map(companionNameKey));
  return names.findIndex((name) => !available.delete(companionNameKey(name)));
}

/** Recupera los nombres guardados también por las primeras importaciones. */
export function importedCompanionNames(extra: Record<string, string>) {
  const columns = Object.entries(extra).map(([heading, value]) => [
    normalizeHeading(heading), value,
  ] as const);
  const companions: { fullName: string; preselected: boolean }[] = [];
  const slots = new Set(columns.flatMap(([heading]) => {
    const match = heading.match(companionHeading);
    return match ? [Number(match[1])] : [];
  }));
  for (const slot of [...slots].sort((a, b) => a - b)) {
    const name = columns.find(([heading]) => heading === "INVITADO " + slot || heading === "ACOMPANANTE " + slot)?.[1];
    const fullName = name?.trim().replace(/\s+/g, " ");
    if (!fullName || fullName.length < 3 || companions.some((c) => companionNameKey(c.fullName) === companionNameKey(fullName))) continue;
    const answer = columns.find(([heading]) => heading === String(slot) || heading === "CONFIRMACION " + slot)?.[1] ?? "";
    const status = normalizeAnswer(answer);
    companions.push({ fullName, preselected: status === "SI" || status === "" });
  }
  return companions;
}
