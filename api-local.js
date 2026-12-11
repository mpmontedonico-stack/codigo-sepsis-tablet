/* Código Sepsis · versión tablet: reemplaza al servidor (app/servidor.py) dentro del navegador.
 *
 * Las pantallas (index.html y tablero.html) son las mismas de app/estatico: siguen llamando a /api/...
 * y este archivo responde igual que el servidor, con la lógica de logica.js.
 * Los pacientes se guardan SOLO en esta tablet (almacenamiento del navegador); no se envían a ningún lado.
 * El PDF del servidor (reportlab) no existe aquí: se reemplaza por "Imprimir / Guardar como PDF" del navegador.
 */
(function () {
  "use strict";
  const S = window.Sepsis;
  const CLAVE = "codigo-sepsis.pacientes.v1";
  let sinGuardado = null; // Mensaje si el navegador no permite guardar.

  // ---------- Almacén (= clase Almacen) ----------
  function leer() {
    try {
      const t = localStorage.getItem(CLAVE);
      return t ? JSON.parse(t) : [];
    } catch (e) { sinGuardado = "Esta tablet no permite guardar datos en el navegador: los códigos NO quedan registrados."; return []; }
  }
  function escribir(lista) {
    try { localStorage.setItem(CLAVE, JSON.stringify(lista)); }
    catch (e) { sinGuardado = "No se pudo guardar en esta tablet (almacenamiento lleno o bloqueado)."; throw e; }
  }
  function actualizar(pid, cambio) {
    const lista = leer(), reg = lista.find(r => r.id === pid);
    if (!reg) return null;
    const copia = JSON.parse(JSON.stringify(reg));
    cambio(copia); // Si falla, no se guarda nada (igual que el servidor).
    lista[lista.indexOf(reg)] = copia;
    escribir(lista);
    return copia;
  }
  function nuevoId() {
    const b = new Uint8Array(4); crypto.getRandomValues(b);
    return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  // Pedir al navegador que no borre estos datos por falta de espacio.
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* sin efecto */ }

  // ---------- Rutas (= Manejador.do_GET / do_POST) ----------
  function responder(estado, cuerpo) {
    return Promise.resolve({ status: estado, ok: estado >= 200 && estado < 300,
      json: () => Promise.resolve(JSON.parse(JSON.stringify(cuerpo))) });
  }
  function ruta(metodo, camino, cuerpo) {
    const ahora = S.ahoraPared(), F = S.fmt;
    if (metodo === "GET") {
      if (camino === "/api/pacientes") {
        const lista = leer().filter(r => r.estado !== "cerrado").map(r => S.para_tablero(r, ahora));
        lista.sort((a, b) => (b.gravedad - a.gravedad) || (a.horas.t0 < b.horas.t0 ? -1 : a.horas.t0 > b.horas.t0 ? 1 : 0));
        return [200, lista];
      }
      if (camino === "/api/cerrados") {
        const lista = leer().filter(r => r.estado === "cerrado").map(r => S.para_tablero(r, ahora));
        lista.sort((a, b) => a.cierre.hora < b.cierre.hora ? 1 : a.cierre.hora > b.cierre.hora ? -1 : 0);
        return [200, lista];
      }
      const m = /^\/api\/pacientes\/([0-9a-f]{8})\/texto$/.exec(camino);
      if (m) {
        const reg = leer().find(r => r.id === m[1]);
        return reg ? [200, { texto: S.texto_cierre(reg, ahora) }] : [404, { error: "Paciente no encontrado." }];
      }
      return [404, { error: "No existe." }];
    }
    try {
      if (camino === "/api/evaluar") {
        const caso = S.armar_caso(cuerpo, null, ahora), r = S.evaluar(caso);
        return [200, { resultado: r, detalle: r.news2 !== null ? S.news2_detalle(caso.signos) : [] }];
      }
      if (camino === "/api/pacientes") {
        const caso = S.armar_caso(cuerpo, F(ahora), ahora);
        S.identificacion(caso.paciente);
        S.validar_box(caso.paciente.box);
        const r = S.evaluar(caso);
        if (r.activa === "FALTAN DATOS") {
          const faltan = r.faltan.map(S.etiqueta).join(", ");
          return [409, { error: `No cumple aún: faltan datos (${faltan}). Completar y reevaluar.`, resultado: r }];
        }
        if (r.activa !== "SI" && r.activa !== "EMERGENCIA")
          return [409, { error: "No cumple criterio de activación (NEWS2 ≥ 5 o 3 en un parámetro, con sospecha de infección).", resultado: r }];
        const registro = Object.assign({}, caso, { id: nuevoId(), estado: "activo" });
        escribir(leer().concat([registro]));
        return [201, Object.assign({}, registro, { resultado: r })];
      }
      const m = /^\/api\/pacientes\/([0-9a-f]{8})\/(registro|sofa|signos|cerrar)$/.exec(camino);
      if (!m) return [404, { error: "No existe." }];
      const [, pid, accion] = m, hora = F(ahora);
      let cambio;
      if (accion === "cerrar") {
        if (!cuerpo || !S.DESTINOS.includes(cuerpo.destino)) throw new S.ErrorValor("Indicar el destino: " + S.DESTINOS.join(", ") + ".");
        cambio = reg => { S.abierto(reg); reg.estado = "cerrado"; reg.cierre = { hora, destino: cuerpo.destino }; };
      } else if (accion === "registro") {
        cambio = reg => { S.abierto(reg); const [tipo, dato] = S.aplicar_registro(reg, cuerpo, ahora); (reg.historial = reg.historial || []).push({ registrado: hora, tipo, dato }); };
      } else if (accion === "signos") {
        cambio = reg => { S.abierto(reg); const nuevos = S.completar_signos(reg, cuerpo); (reg.historial = reg.historial || []).push({ registrado: hora, tipo: "signos", dato: nuevos }); };
      } else {
        const [sofa_lab, basal] = S.armar_sofa(cuerpo);
        cambio = reg => { S.abierto(reg); reg.sofa_lab = sofa_lab; reg.paciente.sofa_basal = basal; (reg.historial = reg.historial || []).push({ registrado: hora, tipo: "sofa", dato: sofa_lab }); };
      }
      const reg = actualizar(pid, cambio);
      if (reg === null) return [404, { error: "Paciente no encontrado." }];
      if (accion === "cerrar") return [200, Object.assign(S.para_tablero(reg, ahora), { texto: S.texto_cierre(reg, ahora) })];
      return [200, S.para_tablero(reg, ahora)];
    } catch (e) {
      if (e instanceof S.ErrorCerrado) return [409, { error: "El código está cerrado: no admite cambios." }];
      if (e instanceof S.ErrorValor) return [400, { error: e.message }];
      console.error(e);
      return [500, { error: "No se pudo procesar: revise los datos ingresados (por ejemplo, un peso negativo)." }];
    }
  }

  const fetchOriginal = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (url, opciones) {
    const camino = new URL(String(url), location.href).pathname.replace(/^.*(?=\/api\/)/, "");
    if (!camino.startsWith("/api/")) return fetchOriginal(url, opciones);
    const metodo = (opciones && opciones.method) || "GET";
    let cuerpo = null;
    if (metodo === "POST") {
      try { cuerpo = JSON.parse(opciones.body || "null"); } catch (e) { return responder(400, { error: "JSON mal formado." }); }
    }
    let r;
    try { r = ruta(metodo, camino, cuerpo); }
    catch (e) { console.error(e); r = [500, { error: sinGuardado || "Error interno de la app." }]; }
    return responder(r[0], r[1]);
  };

  // ---------- "PDF": imprimir o guardar como PDF desde el navegador ----------
  const escH = t => String(t == null ? "" : t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function imprimir(pid) {
    const reg = leer().find(r => r.id === pid);
    if (!reg) return alert("Paciente no encontrado.");
    const ahora = S.ahoraPared(), caso = S.caso_a_la_hora(reg, ahora);
    const r = S.evaluar(caso), tabla = filas => `<table>${filas.map(f => `<tr><td>${escH(f[0])}</td><td>${escH(f[1])}</td><td class="p">${f[2] == null ? "–" : f[2]}</td></tr>`).join("")}</table>`;
    let html = `<h1>Código Sepsis · Clínica RedSalud Elqui</h1><pre>${escH(S.texto_cierre(reg, ahora))}</pre>`;
    if (r.news2 !== null) html += `<h2>NEWS2</h2>${tabla(S.news2_detalle(caso.signos))}`;
    if (r.sofa !== null) {
      const na = caso.horas.noradrenalina ? caso.horas.noradrenalina.dosis_mcg_kg_min : null;
      html += `<h2>SOFA</h2>${tabla(S.sofa_detalle(caso.sofa_lab, caso.signos.pam, na))}`;
    }
    let zona = document.getElementById("zonaImpresion");
    if (!zona) {
      zona = document.createElement("div"); zona.id = "zonaImpresion"; document.body.appendChild(zona);
      const est = document.createElement("style");
      est.textContent = `#zonaImpresion{display:none}
        @media print{body>*:not(#zonaImpresion){display:none !important}dialog{display:none !important}
        #zonaImpresion{display:block;font-family:Arial,sans-serif;color:#000;font-size:12pt}
        #zonaImpresion h1{font-size:16pt;margin:0 0 8px}#zonaImpresion h2{font-size:13pt;margin:14px 0 4px}
        #zonaImpresion pre{white-space:pre-wrap;font-family:inherit;font-size:11pt;margin:0}
        #zonaImpresion table{border-collapse:collapse;width:100%}#zonaImpresion td{border:1px solid #999;padding:3px 6px}
        #zonaImpresion td.p{text-align:right;font-weight:bold;width:60px}}`;
      document.head.appendChild(est);
    }
    zona.innerHTML = html;
    window.print();
  }
  // Los enlaces "PDF" de las pantallas apuntan a /api/pacientes/<id>/pdf: aquí se imprimen.
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    const m = /\/api\/pacientes\/([0-9a-f]{8})\/pdf$/.exec(a.getAttribute("href"));
    if (m) { e.preventDefault(); imprimir(m[1]); }
  }, true);

  // ---------- Aviso de versión tablet y funcionamiento sin internet ----------
  document.addEventListener("DOMContentLoaded", () => {
    leer();
    const aviso = document.createElement("div");
    aviso.className = "prototipo";
    aviso.style.cssText = sinGuardado ? "background:#b42318;color:#fff" : "background:#e8edf2;color:#1b2430;font-weight:500";
    aviso.textContent = sinGuardado || "Versión tablet: los datos quedan guardados solo en esta tablet y no se envían a ningún lado. No borre los datos del navegador.";
    const ref = document.querySelector(".prototipo") || document.body.firstChild;
    ref.parentNode.insertBefore(aviso, ref.nextSibling);
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1"))
    navigator.serviceWorker.register("sw.js").catch(() => { /* sin modo sin internet; la app funciona igual */ });
})();
