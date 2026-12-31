import { useState, useEffect } from "react";

// ── Encuesta de Kavak Service dentro de Sigue tu caso ─────────────
// Se abre con el enlace del correo de Check Out: ?vista=encuesta&t=<código secreto>.  t=previa muestra un ejemplo que no guarda.
// Son 6 preguntas fijas, una por pantalla. Las opciones de las preguntas 2, 3 y 5 las entrega el servidor (única lista).

const SIN_CONEXION = "No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.";

const E = {
  wrap: { width: "100%", maxWidth: 620, margin: "0 auto", padding: "32px 16px 56px", fontFamily: "var(--font-display)", color: "var(--ink)", boxSizing: "border-box" },
  card: { background: "var(--paper)", border: "1px solid var(--line)", borderRadius: "var(--r-lg)", padding: 24 },
  eyebrow: { fontSize: 11, fontWeight: 600, letterSpacing: "0.18em", textTransform: "uppercase", color: "var(--kavak-blue)" },
  h1: { fontSize: 34, lineHeight: 1.05, letterSpacing: "-0.04em", fontWeight: 600, margin: "8px 0" },
  sub: { color: "var(--ink-3)", fontSize: 15, lineHeight: 1.5, margin: 0 },
  ctx: { display: "flex", flexWrap: "wrap", gap: "6px 18px", background: "var(--kavak-blue-hint)", border: "1px solid var(--kavak-blue-edge)", borderRadius: "var(--r-md)", padding: "12px 14px", fontSize: 13, color: "var(--ink-3)", margin: "14px 0 22px" },
  preg: { display: "flex", gap: 12, alignItems: "flex-start", marginBottom: 18 },
  num: { flex: "none", width: 26, height: 26, borderRadius: 8, background: "var(--kavak-blue)", color: "#fff", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 700 },
  qt: { fontSize: 20, lineHeight: 1.35, fontWeight: 500, margin: 0 },
  escala: { display: "grid", gridTemplateColumns: "repeat(5, minmax(0, 1fr))", gap: 8 },
  extremos: { display: "flex", justifyContent: "space-between", fontSize: 12.5, color: "var(--muted)", marginTop: 8 },
  lista: { display: "flex", flexDirection: "column", gap: 8 },
  area: { width: "100%", boxSizing: "border-box", minHeight: 110, padding: "12px 14px", font: "inherit", fontSize: 16, border: "1px solid var(--line)", borderRadius: "var(--r-md)", color: "var(--ink)", resize: "vertical" },
  err: { color: "#C0392B", fontSize: 14, minHeight: 20, margin: "10px 0" },
  nota: { fontSize: 12, color: "var(--muted)", textAlign: "center", marginTop: 16 },
};
const opcion = (on, centrada) => ({ appearance: "none", cursor: "pointer", font: "inherit", fontSize: centrada ? 18 : 15, padding: centrada ? "15px 0" : "12px 14px", textAlign: centrada ? "center" : "left", borderRadius: 12, minWidth: 0,
  border: `1.5px solid ${on ? "var(--kavak-blue)" : "var(--line)"}`, background: on ? (centrada ? "var(--kavak-blue)" : "var(--kavak-blue-hint)") : "var(--paper)", color: on ? (centrada ? "#fff" : "var(--kavak-blue-ink)") : "var(--ink-3)", fontWeight: on ? 600 : 400 });

const TITULOS = {
  1: <>Recientemente accediste a un <b>servicio de mantenimiento/service</b> para tu auto en <b>Kavak</b>.<br />¿Cuál es tu nivel de satisfacción con el servicio recibido?</>,
  2: "¿Cuál es el principal motivo por el que calificas así a Kavak?",
  4: "¿Cuán satisfecho estás con la atención recibida por el asesor que recibió y entregó tu vehículo en Kavak?",
  5: "¿Por qué escogiste este site para hacer tu service?",
  6: "Por favor, cuéntanos más sobre el servicio de mantenimiento recibido en Kavak, ¿Qué podría mejorar?",
};
const CAMPO = { 1: "estrellas", 2: "motivo", 3: "detalle", 4: "asesor", 5: "porSite", 6: "comentario" };

const NO_DISPONIBLE = {
  INVALIDO: ["Enlace no válido", "Este enlace no corresponde a ningún service. Revisa que lo hayas copiado completo desde el correo."],
  NO_ENTREGADO: ["Aún no disponible", "La encuesta se habilita cuando tu vehículo ya fue entregado."],
  YA_RESPONDIDA: ["Ya recibimos tu opinión", "Gracias por responder. Este enlace no permite enviar una segunda encuesta."],
  NO_DISPONIBLE: ["Encuesta no disponible", "Esta encuesta ya no está disponible."],
  ERROR: ["No pudimos cargar la encuesta", "Intenta de nuevo en unos minutos."],
};

export default function EncuestaService({ apiUrl, token, top }) {
  const [ctx, setCtx] = useState(null);                 // null = cargando
  const [paso, setPaso] = useState(1);
  const [r, setR] = useState({ estrellas: 0, motivo: "", detalle: "", asesor: 0, porSite: "", siteOtro: "", comentario: "" });
  const [msg, setMsg] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [listo, setListo] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetch(apiUrl + "?" + new URLSearchParams({ api: "encuesta", t: token || "" }).toString())
      .then(x => x.json())
      .then(c => { if (vivo) setCtx(c && c.estado ? c : { estado: "ERROR", error: c && c.error }); })
      .catch(() => { if (vivo) setCtx({ estado: "ERROR" }); });
    return () => { vivo = false; };
  }, [apiUrl, token]);

  const poner = (campo, valor) => { setMsg(""); setR(x => ({ ...x, [campo]: valor, ...(campo === "motivo" && x.motivo !== valor ? { detalle: "" } : {}) })); };

  async function avanzar() {
    if (enviando) return;
    if (paso < 6) {
      if (!r[CAMPO[paso]]) { setMsg("Selecciona una opción para continuar."); return; }
      if (paso === 5 && r.porSite === ctx.sites[ctx.sites.length - 1] && !r.siteOtro.trim()) { setMsg("Escribe tu motivo para continuar."); return; }
      setMsg(""); setPaso(paso + 1); return;
    }
    setEnviando(true); setMsg("");
    let res;
    try {
      const x = await fetch(apiUrl, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ api: "encuesta", t: token, ...r }) });
      res = await x.json();
    } catch (e) { res = { ok: false, error: SIN_CONEXION }; }
    setEnviando(false);
    if (!res.ok) { if (res.estado && NO_DISPONIBLE[res.estado]) setCtx({ estado: res.estado }); else setMsg(res.error || SIN_CONEXION); return; }
    setListo(true);
  }

  const aviso = (titulo, texto) => (
    <div style={E.card}><span style={E.eyebrow}>Encuesta de satisfacción</span><h1 style={E.h1}>{titulo}<span style={{ color: "var(--kavak-blue)" }}>.</span></h1><p style={E.sub}>{texto}</p></div>
  );

  const escala = campo => (<>
    <div style={E.escala} role="radiogroup">{[1, 2, 3, 4, 5].map(n => <button key={n} type="button" role="radio" aria-checked={r[campo] === n} style={opcion(r[campo] === n, true)} onClick={() => poner(campo, n)}>{n}</button>)}</div>
    <div style={E.extremos}><span>Muy insatisfecho</span><span>Muy satisfecho</span></div>
  </>);
  const lista = (campo, opciones) => (
    <div style={E.lista} role="radiogroup">{opciones.map(t => <button key={t} type="button" role="radio" aria-checked={r[campo] === t} style={opcion(r[campo] === t)} onClick={() => poner(campo, t)}>{t}</button>)}</div>
  );

  let cuerpo;
  if (!ctx) cuerpo = <p style={E.sub}>Cargando…</p>;
  else if (listo) cuerpo = aviso("Gracias", ctx.previa ? "Esto era una vista previa: tus respuestas no se guardaron." : "Tu opinión nos ayuda a mejorar la experiencia de todos los clientes de Kavak Service.");
  else if (ctx.estado !== "OK") { const t = NO_DISPONIBLE[ctx.estado] || NO_DISPONIBLE.ERROR; cuerpo = aviso(t[0], ctx.error || t[1]); }
  else {
    const iMotivo = ctx.motivos.indexOf(r.motivo);
    cuerpo = (
      <div style={E.card}>
        <span style={E.eyebrow}>Encuesta de satisfacción</span>
        {ctx.previa && <p style={{ ...E.sub, marginTop: 8 }}><b>Vista previa:</b> lo que respondas aquí no se guarda.</p>}
        <div style={E.ctx}><span>Vehículo <b>{ctx.patente}</b></span><span>Servicio <b>{ctx.servicio}</b></span><span>Site <b>{ctx.site}</b></span></div>
        <div style={E.preg}>
          <span style={E.num}>{paso}</span>
          <div>
            <p style={E.qt}>{paso === 3 ? `¿Cuál es el principal motivo por el que elegiste “${r.motivo}”?` : TITULOS[paso]}{paso < 6 ? " *" : ""}</p>
            <p style={{ ...E.sub, fontSize: 13, marginTop: 4 }}>Pregunta {paso} de 6</p>
          </div>
        </div>
        {paso === 1 && escala("estrellas")}
        {paso === 2 && lista("motivo", ctx.motivos)}
        {paso === 3 && lista("detalle", ctx.detalles[iMotivo] || [])}
        {paso === 4 && escala("asesor")}
        {paso === 5 && lista("porSite", ctx.sites)}
        {paso === 5 && r.porSite === ctx.sites[ctx.sites.length - 1] && <textarea style={{ ...E.area, minHeight: 80, marginTop: 10 }} maxLength={300} value={r.siteOtro} aria-label="Escribe tu motivo" placeholder="Escribe tu motivo…" onChange={e => poner("siteOtro", e.target.value)} />}
        {paso === 6 && <textarea style={E.area} maxLength={1000} value={r.comentario} placeholder="Escribe aquí tu respuesta… (opcional)" onChange={e => poner("comentario", e.target.value)} />}
        <div role="alert" style={E.err}>{msg}</div>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <button type="button" className="kds-btn kds-btn--primary" disabled={enviando} onClick={avanzar}>{paso === 6 ? (enviando ? "Enviando…" : "Enviar") : "Aceptar"}</button>
          {paso > 1 && <button type="button" onClick={() => { setMsg(""); setPaso(paso - 1); }} style={{ appearance: "none", border: 0, background: "none", cursor: "pointer", font: "inherit", fontSize: 14, color: "var(--muted)", padding: 0 }}>Atrás</button>}
        </div>
        <p style={E.nota}>Tus respuestas se asocian a tu service para que podamos mejorar, no se publican.</p>
      </div>
    );
  }
  return <div style={{ minHeight: "100vh", background: "var(--bg)" }}>{top}<div style={E.wrap}>{cuerpo}</div></div>;
}
