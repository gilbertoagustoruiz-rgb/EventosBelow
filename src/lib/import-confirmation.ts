export function parseImportConfirmation(holder: string, slots: { status: string; name: string }[]) {
  const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toUpperCase();
  const holderStatus = normalize(holder);
  const errors: string[] = [];
  const companions: { full_name: string }[] = [];
  if (holderStatus && holderStatus !== "SI" && holderStatus !== "NO") {
    errors.push("Confirmación del titular: usa SI o NO");
  }
  slots.forEach(({ status: raw, name: rawName }, index) => {
    const status = normalize(raw);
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
