import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// Usa el compilador ya instalado para ejecutar los helpers también en Node 20.
async function loadHelper(name) {
  const source = await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  const resolved = outputText.replace('from "zod"', `from ${JSON.stringify(import.meta.resolve("zod"))}`);
  return import(`data:text/javascript;base64,${Buffer.from(resolved).toString("base64")}`);
}
const { safeNext } = await loadHelper("safe-next");
const { createRateLimiter } = await loadHelper("rate-limit");

test("login conserva rutas locales, parámetros y fragmentos", () => {
  for (const path of ["/", "/admin", "/checkin/123?fecha=1#lector"]) assert.equal(safeNext(path), path);
});

test("login rechaza destinos externos y variantes normalizadas por el navegador", () => {
  for (const path of [undefined, "https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test", "/\n/evil.test", "///evil.test", "/admin\u0000"]) {
    assert.equal(safeNext(path), "/admin");
  }
});

test("intentos simultáneos consumen el límite antes de esperar operaciones asíncronas", async () => {
  const limiter = createRateLimiter(8, 1000);
  const results = await Promise.all(Array.from({ length: 20 }, async () => limiter.consume("user", 100)));
  assert.equal(results.filter(Boolean).length, 8);
  assert.equal(limiter.consume("other", 100), true);
});

test("la ventana no se extiende con cada intento y expira en el límite", () => {
  const limiter = createRateLimiter(2, 1000);
  assert.equal(limiter.consume("user", 100), true);
  assert.equal(limiter.consume("user", 500), true);
  assert.equal(limiter.consume("user", 1099), false);
  assert.equal(limiter.consume("user", 1100), true);
});

test("llenar la memoria no borra bloqueos y las entradas vencidas liberan espacio", () => {
  const limiter = createRateLimiter(1, 1000, 2);
  assert.equal(limiter.consume("a", 100), true);
  assert.equal(limiter.consume("b", 100), true);
  assert.equal(limiter.consume("c", 100), false);
  assert.equal(limiter.consume("a", 100), false);
  assert.equal(limiter.consume("c", 1100), true);
});

test("login correcto permite reiniciar el contador de su clave", () => {
  const limiter = createRateLimiter(1, 1000);
  assert.equal(limiter.consume("a", 100), true);
  limiter.reset("a");
  assert.equal(limiter.consume("a", 100), true);
});

test("Zod valida y normaliza inscripciones y conserva errores por campo", async () => {
  const { registrationSchema, flattenErrors } = await loadHelper("validation");
  const input = {
    eventDateId: "123e4567-e89b-42d3-a456-426614174000", fullName: "Ana Pérez",
    email: "ANA@example.com", phone: "999123456", documentType: "DNI",
    documentNumber: "12.345.678",
  };
  const valid = registrationSchema.parse(input);
  assert.equal(valid.email, "ana@example.com");
  assert.equal(valid.documentNumber, "12345678");
  assert.deepEqual(valid.companions, []);
  const invalid = registrationSchema.safeParse({ ...input, companions: [{ fullName: "Luis Pérez", documentType: "DNI", documentNumber: "12345678" }] });
  assert.equal(invalid.success, false);
  assert.match(flattenErrors(invalid.error)["companions.0.documentNumber"], /mismo documento/);
  const repeated = registrationSchema.safeParse({ ...input, companions: [
    { fullName: "Luis Pérez", documentType: "DNI", documentNumber: "87654321" },
    { fullName: "Rosa Pérez", documentType: "DNI", documentNumber: "87654321" },
  ] });
  assert.match(flattenErrors(repeated.error)["companions.1.documentNumber"], /repetido/);
  assert.equal(registrationSchema.safeParse({ ...input, email: "invalid", documentNumber: "123" }).success, false);
});

test("ExcelJS escribe y lee exportaciones con formato condicional tras actualizar uuid", async () => {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Registros");
  sheet.addRow(["Nombre", "Cupos"]);
  sheet.addRow(["Ana Pérez", 2]);
  sheet.addConditionalFormatting({ ref: "B2", rules: [{ type: "dataBar", cfvo: [{ type: "min" }, { type: "max" }], color: { argb: "FF00FF00" } }] });
  const buffer = await workbook.xlsx.writeBuffer();
  const restored = new ExcelJS.Workbook();
  await restored.xlsx.load(buffer);
  assert.equal(restored.getWorksheet("Registros").getCell("A2").value, "Ana Pérez");
  assert.equal(restored.getWorksheet("Registros").getCell("B2").value, 2);
});

test("Excel distingue SÍ, NO y filas sin respuesta", async () => {
  const { parseImportConfirmation } = await loadHelper("import-confirmation");
  const yes = { status: " sí ", name: " Ana  Pérez " };
  const no = { status: "NO", name: "Luis Pérez" };
  assert.deepEqual(parseImportConfirmation("", [yes, no]), {
    wantsConfirmation: true, companions: [{ full_name: "Ana Pérez" }], errors: [],
  });
  assert.equal(parseImportConfirmation("", [no]).wantsConfirmation, false);
  assert.equal(parseImportConfirmation("Sí", []).wantsConfirmation, true);
  assert.equal(parseImportConfirmation("NO", [yes]).errors.length, 1);
  assert.equal(parseImportConfirmation("", [yes, { ...yes, name: "ana pérez" }]).errors.length, 1);
  assert.equal(parseImportConfirmation("", [{ ...yes, name: "" }]).errors.length, 1);
  assert.equal(parseImportConfirmation("", [{ ...yes, status: "Tal vez" }]).errors.length, 1);
});

test("el portal recupera acompañantes de un Excel ya importado", async () => {
  const { importedCompanionNames } = await loadHelper("import-confirmation");
  assert.deepEqual(importedCompanionNames({
    "NOMBRE Y APELLIDO": "Titular", "NRO DOC ID": "07620981",
    "INVITADO 1": " Ana  Pérez ", "ACOMPAÑANTE 2": "Luis Pérez",
    1: "Sí", 2: "NO",
  }), [
    { fullName: "Ana Pérez", preselected: true },
    { fullName: "Luis Pérez", preselected: false },
  ]);
  assert.deepEqual(importedCompanionNames({ "INVITADO 1": "Ana Pérez" }), [{ fullName: "Ana Pérez", preselected: true }]);
  assert.deepEqual(importedCompanionNames({}), []);
});

test("la lista del Excel admite cada nombre una sola vez y bloquea nombres ajenos", async () => {
  const { importedCompanionNames, limitsCompanionsToBase, unauthorizedCompanion } = await loadHelper("import-confirmation");
  const names = importedCompanionNames({ "Invitado 1": "Ana Pérez", "Acompañante 3": "Luis Pérez" }).map((c) => c.fullName);
  assert.deepEqual(names, ["Ana Pérez", "Luis Pérez"]);
  assert.equal(limitsCompanionsToBase(["ACOMPAÑANTE 3"]), true);
  assert.equal(limitsCompanionsToBase(["Correo", "Nombre"]), false);
  assert.equal(unauthorizedCompanion(["  ana PEREZ ", "Luis Pérez"], names), -1);
  assert.equal(unauthorizedCompanion(["Ana Pérez", "Ana Pérez"], names), 1);
  assert.equal(unauthorizedCompanion(["Ana Pérez", "Otro nombre"], names), 1);
  assert.equal(unauthorizedCompanion(["Ana Pérez"], []), 0);
});

test("la vista previa conserva los nombres y detecta las hojas aunque cambien de orden", async () => {
  const { identifyImportSheets } = await loadHelper("import-sheets");
  const sheets = identifyImportSheets(["Confirmados", "ÍTEMS EXTRA", "Lista negra", "Personal Limpieza", "Padrón general"]);
  assert.deepEqual(sheets.map(({ name }) => name), ["Confirmados", "ÍTEMS EXTRA", "Lista negra", "Personal Limpieza", "Padrón general"]);
  assert.deepEqual(sheets.map(({ role, imported }) => [role, imported]), [
    ["confirmed", false], ["unknown", false], ["blacklist", true], ["cleaning", true], ["roster", true],
  ]);
  assert.equal(identifyImportSheets(["Base Diciembre"])[0].inferred, true);
  assert.equal(identifyImportSheets(["Confirmados"])[0].imported, false);
  const inferred = identifyImportSheets(["Notas", "Base Diciembre", "Confirmados"], [false, true, true]);
  assert.deepEqual(inferred.map(({ imported }) => imported), [false, true, false]);
});
