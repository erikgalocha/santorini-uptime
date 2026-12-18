// node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKS, REAVISO_MS, decidir, evaluarRespuesta, htmlAviso } from "./check.mjs";

const T0 = 1_800_000_000_000;
const MIN = 60_000;
const ok = { ok: true, controlOk: true, results: [{ path: "/", ok: true, status: 200, ms: 300 }] };
const mal = { ok: false, controlOk: true, results: [{ path: "/", ok: false, status: 0, ms: 20000, why: "timeout 20 s" }] };

test("chequea /, una PDP, /checkout y /api/health/live", () => {
  assert.deepEqual(CHECKS.map((c) => c.path), ["/", "/perfume/santorini-01-oia", "/checkout", "/api/health/live"]);
});

test("evaluarRespuesta", () => {
  const home = CHECKS[0];
  const live = CHECKS[3];
  assert.equal(evaluarRespuesta(home, { status: 200, body: "<html><title>Santorini</title>" }), "");
  assert.equal(evaluarRespuesta(home, { status: 503, body: "" }), "HTTP 503");
  assert.equal(evaluarRespuesta(home, { status: 0, body: "", error: "timeout 20 s" }), "timeout 20 s");
  assert.match(evaluarRespuesta(home, { status: 200, body: "<title>x</title>Application error" }), /pantalla de error/);
  assert.equal(evaluarRespuesta(live, { status: 200, body: "{\"ok\":true}" }), "");
  assert.equal(evaluarRespuesta(live, { status: 200, body: "<html>" }), "health no es JSON");
  assert.equal(evaluarRespuesta(CHECKS[2], { status: 200, body: "<title>Inicio" }), "falta \"<title>Checkout\"");
});

test("una falla sola no avisa; dos seguidas si; despues re-aviso cada 3 h", () => {
  let r = decidir({}, mal, T0);
  assert.equal(r.accion, "nada");
  r = decidir(r.estado, mal, T0 + 5 * MIN);
  assert.equal(r.accion, "avisar-caida");
  assert.equal(r.estado.caidoDesde, T0);
  const avisado = { ...r.estado, avisado: true, ultimoAviso: T0 + 5 * MIN };
  assert.equal(decidir(avisado, mal, T0 + 60 * MIN).accion, "nada");
  assert.equal(decidir(avisado, mal, T0 + 5 * MIN + REAVISO_MS).accion, "avisar-caida");
});

test("falla, despues bien: no avisa nada (no hubo caida avisada)", () => {
  const r = decidir({}, mal, T0);
  const r2 = decidir(r.estado, ok, T0 + 5 * MIN);
  assert.equal(r2.accion, "nada");
  assert.equal(r2.estado.fallas, 0);
});

test("recuperacion avisada solo si antes se aviso la caida", () => {
  const r = decidir({ fallas: 3, caido: true, caidoDesde: T0, avisado: true, ultimoAviso: T0 }, ok, T0 + 30 * MIN);
  assert.equal(r.accion, "avisar-recuperado");
  assert.equal(r.estado.avisado, false);
  assert.equal(r.estado.caidoDesde, T0);
});

test("si la red del runner esta mal la ronda no cuenta", () => {
  const r = decidir({ fallas: 1 }, { ...mal, controlOk: false }, T0);
  assert.equal(r.accion, "sin-verificar");
  assert.equal(r.estado.fallas, 1);
});

test("decidir no muta el estado", () => {
  const e = Object.freeze({ fallas: 1, primeraFalla: T0 });
  assert.doesNotThrow(() => decidir(e, mal, T0 + MIN));
});

test("html escapa el motivo", () => {
  const h = htmlAviso("x", ["<b>"], { results: [{ path: "/", ok: false, status: 0, ms: 1, why: "<script>" }] }, "alerta");
  assert.ok(!h.includes("<script>"));
  assert.ok(h.includes("&lt;b&gt;"));
});
