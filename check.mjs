// Monitor EXTERNO de santoriniparfum.com (GitHub Actions, cada 5 min).
// Independiente de la PC de Erik: el 17/12 y el 18/12 el monitor local dio falsos "caido"
// porque la PC estaba saturada. Este corre en los servidores de GitHub.
//
// Chequea /, una PDP, /checkout y /api/health/live (2 intentos cada uno). Si la red del
// propio runner esta mal (google tampoco responde) la ronda no cuenta. Avisa por mail
// (Resend, mail corporativo) SOLO si falla desde afuera dos rondas seguidas; re-aviso cada
// 3 h mientras siga caido y aviso de recuperacion. Si no hay secrets de Resend, el job
// termina en rojo en la ronda del aviso y GitHub le manda el mail de "workflow fallido".
//
// Estado entre corridas: archivo JSON (ESTADO, lo guarda el cache de Actions).
// Uso: node check.mjs            (ESTADO=estado/estado.json por defecto)
//      node check.mjs --dry      (no manda mails ni guarda estado)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BASE = process.env.SITE_BASE || "https://santoriniparfum.com";
export const CHECKS = [
  { path: "/", must: "<title>" },
  { path: "/perfume/santorini-01-oia", must: "<title>" },
  { path: "/checkout", must: "<title>Checkout" },
  { path: "/api/health/live", json: true },
];
const CONTROL = "https://www.google.com/generate_204";
const ERROR_MARKERS = ["Algo se interrumpi", "La maison vuelve enseguida", "Internal Server Error", "Application error"];
const UA = "SantoriniMonitor/1.0 (monitoring; uptime bot; github-actions)";
const TIMEOUT_MS = 20_000;
const INTENTOS = 2;
const ESPERA_REINTENTO_MS = 5_000;
export const FALLAS_PARA_AVISAR = 2;
export const REAVISO_MS = 3 * 3600_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Evalua una respuesta ya bajada. Pura. Devuelve "" si esta bien o el motivo. */
export function evaluarRespuesta(check, { status, body, error }) {
  if (error) return error;
  if (status !== 200) return `HTTP ${status}`;
  if (check.json) {
    try {
      return JSON.parse(body).ok === true ? "" : "health sin ok:true";
    } catch {
      return "health no es JSON";
    }
  }
  if (check.must && !body.includes(check.must)) return `falta "${check.must}"`;
  const err = ERROR_MARKERS.find((m) => body.includes(m));
  return err ? `pantalla de error ("${err}")` : "";
}

async function bajar(url) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA, "Cache-Control": "no-cache" }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: res.status, body: await res.text(), ms: Date.now() - t0 };
  } catch (err) {
    return { status: 0, body: "", ms: Date.now() - t0, error: err.name === "TimeoutError" ? `timeout ${TIMEOUT_MS / 1000} s` : String(err.message).slice(0, 80) };
  }
}

async function chequear(check) {
  let ultimo;
  for (let i = 1; i <= INTENTOS; i++) {
    const r = await bajar(BASE + check.path);
    const why = evaluarRespuesta(check, r);
    ultimo = { path: check.path, ok: !why, why, status: r.status, ms: r.ms, intentos: i };
    if (ultimo.ok) return ultimo;
    if (i < INTENTOS) await sleep(ESPERA_REINTENTO_MS);
  }
  return ultimo;
}

export async function correrRonda() {
  const [results, control] = await Promise.all([Promise.all(CHECKS.map(chequear)), bajar(CONTROL)]);
  return { ok: results.every((r) => r.ok), results, controlOk: control.status > 0 && control.status < 500 };
}

export const resumir = (ronda) => ronda.results.map((r) => `${r.path}=${r.ok ? "ok" : `MAL(${r.why})`} ${r.ms}ms`).join(" | ");

/**
 * Logica de aviso. Pura: no muta `estado`.
 * Devuelve { estado, accion: "nada" | "sin-verificar" | "avisar-caida" | "avisar-recuperado" }.
 */
export function decidir(estado0, ronda, ahora) {
  const estado = { ...estado0 };
  if (!ronda.ok && !ronda.controlOk) return { estado, accion: "sin-verificar" };
  if (ronda.ok) {
    const accion = estado.avisado ? "avisar-recuperado" : "nada";
    return { estado: { fallas: 0, caido: false, avisado: false, ultimoOk: ahora, ultimoAviso: estado.ultimoAviso ?? null, caidoDesde: accion === "nada" ? null : estado.caidoDesde }, accion };
  }
  estado.fallas = (estado.fallas || 0) + 1;
  if (estado.fallas === 1) estado.primeraFalla = ahora;
  if (estado.fallas < FALLAS_PARA_AVISAR) return { estado, accion: "nada" };
  if (!estado.caido) { estado.caido = true; estado.caidoDesde = estado.primeraFalla || ahora; }
  const toca = !estado.avisado || (estado.ultimoAviso && ahora - estado.ultimoAviso >= REAVISO_MS);
  return { estado, accion: toca ? "avisar-caida" : "nada" };
}

const fmt = (ms) => new Date(ms).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hourCycle: "h23" });
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function htmlAviso(titulo, lineas, ronda, tono) {
  const color = tono === "ok" ? "#2f7d55" : "#b0413e";
  const filas = ronda.results.map((r) => `<tr><td style="padding:8px 10px;border-bottom:1px solid #ded9cc">${esc(r.path)}</td><td style="padding:8px 10px;border-bottom:1px solid #ded9cc;color:${r.ok ? "#2f7d55" : "#b0413e"}">${r.ok ? "Bien" : "Mal"}</td><td style="padding:8px 10px;border-bottom:1px solid #ded9cc;color:#6a6a63">HTTP ${r.status} · ${r.ms} ms${r.ok ? "" : ` · ${esc(r.why)}`}</td></tr>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#efede6;font-family:Georgia,serif;color:#0b1d29"><div style="max-width:640px;margin:0 auto;padding:24px 16px">
<div style="font-size:13px;letter-spacing:2px;color:#8a5a22;text-transform:uppercase">Santorini · monitor externo</div>
<h1 style="font-weight:normal;font-size:28px;color:#0f4c63;margin:8px 0 16px">${esc(titulo)}</h1>
<div style="background:#fff;border-left:6px solid ${color};padding:16px 20px;font-family:Arial,sans-serif;font-size:16px;line-height:1.55">${lineas.map((l) => `<p style="margin:0 0 8px">${esc(l)}</p>`).join("")}</div>
<table style="width:100%;margin-top:18px;border-collapse:collapse;background:#fff;font-family:Arial,sans-serif;font-size:14px">${filas}</table>
<p style="font-family:Arial,sans-serif;font-size:12px;color:#6a6a63;margin-top:18px">Medido desde los servidores de GitHub, no desde la PC. ${esc(fmt(Date.now()))}</p>
</div></body></html>`;
}

async function mandarMail(asunto, lineas, ronda, tono) {
  const key = (process.env.RESEND_API_KEY || "").trim();
  const to = (process.env.NOTIFY_EMAIL || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!key || !to.length) {
    console.log("aviso NO enviado: faltan los secrets RESEND_API_KEY y/o NOTIFY_EMAIL");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.RESEND_FROM || "Santorini <pedidos@santoriniparfum.com>", to, subject: asunto, html: htmlAviso(asunto.replace(/^Santorini[^:]*:\s*/, ""), lineas, ronda, tono), text: lineas.join("\n") }),
      signal: AbortSignal.timeout(20_000),
    });
    console.log(`aviso "${asunto}" -> Resend ${res.status}`);
    return res.ok;
  } catch (err) {
    console.log(`aviso FALLO: ${err.message}`);
    return false;
  }
}

function leerEstado(archivo) {
  try {
    return JSON.parse(readFileSync(archivo, "utf8"));
  } catch {
    return {};
  }
}

async function main() {
  const dry = process.argv.includes("--dry");
  const archivo = process.env.ESTADO || path.join("estado", "estado.json");
  const ahora = Date.now();
  const ronda = await correrRonda();
  const { estado, accion } = decidir(leerEstado(archivo), ronda, ahora);
  console.log(`${fmt(ahora)} ${ronda.ok ? "OK" : "FALLA"} (${accion}) ${resumir(ronda)}${ronda.controlOk ? "" : " · control google SIN respuesta: ronda sin verificar"}`);
  let final = estado;
  let fallo = false;
  if (accion === "avisar-caida" && !dry) {
    const ok = await mandarMail("Santorini sitio: CAIDO desde afuera (monitor externo)", [
      `santoriniparfum.com falla desde ${fmt(estado.caidoDesde)} medido desde GitHub (${estado.fallas} rondas seguidas, cada 5 min). No es la PC: esto se mide afuera.`,
      resumir(ronda),
      "Revisar Vercel (deployments y logs). Si fue despues del deploy de las 23:00, el deploy diario intenta volver atras solo.",
    ], ronda, "alerta");
    if (ok) final = { ...estado, avisado: true, ultimoAviso: ahora };
    else {
      // Sin mail: el job queda en rojo (GitHub avisa) y se reintenta en 30 min, no cada 5.
      fallo = true;
      final = { ...estado, avisado: true, ultimoAviso: ahora - REAVISO_MS + 30 * 60_000 };
    }
  }
  if (accion === "avisar-recuperado" && !dry) {
    const mins = Math.round((ahora - (estado.caidoDesde || ahora)) / 60_000);
    await mandarMail("Santorini sitio: volvio a funcionar (monitor externo)", [
      `santoriniparfum.com responde bien desde afuera a las ${fmt(ahora)} (estuvo con fallas ~${mins} min).`,
      resumir(ronda),
    ], ronda, "ok");
  }
  if (!dry) {
    mkdirSync(path.dirname(archivo), { recursive: true });
    writeFileSync(archivo, JSON.stringify(final, null, 2));
  }
  if (fallo) {
    console.log("::error::Sitio caido desde afuera y el mail no salio (faltan secrets o Resend fallo)");
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
