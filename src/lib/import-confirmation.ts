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

/** Recupera los nombres guardados también por las primeras importaciones. */
export function importedCompanionNames(extra: Record<string, string>) {
  const columns = Object.entries(extra).map(([heading, value]) => [
    normalizeAnswer(heading).replace(/[^A-Z0-9]+/g, " ").trim(), value,
  ] as const);
  const companions: { fullName: string; preselected: boolean }[] = [];
  for (const slot of [1, 2]) {
    const name = columns.find(([heading]) => heading === "INVITADO " + slot || heading === "ACOMPANANTE " + slot)?.[1];
    const fullName = name?.trim().replace(/\s+/g, " ");
    if (!fullName || fullName.length < 3 || companions.some((c) => c.fullName.toLowerCase() === fullName.toLowerCase())) continue;
    const answer = columns.find(([heading]) => heading === String(slot) || heading === "CONFIRMACION " + slot)?.[1] ?? "";
    const status = normalizeAnswer(answer);
    companions.push({ fullName, preselected: status === "SI" || status === "" });
  }
  return companions;
}
