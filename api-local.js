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
  // Tamizados sin activar: van en una lista aparte para no mezclarse con el semáforo del tablero.
  const CLAVE_TAM = "codigo-sepsis.tamizados.v1";
  const MOTIVOS = ["No cumple criterio (NEWS2 < 5 y ningún parámetro en 3)", "Sin sospecha de infección",
    "Faltan datos, se reevaluará", "Cumple criterio, la médica decide no activar", "Deterioro por otra causa", "Otro"];
  const MOTIVO_CON_NOTA = ["Cumple criterio, la médica decide no activar", "Otro"];
  function leerTam() {
    try { const t = localStorage.getItem(CLAVE_TAM); return t ? JSON.parse(t) : []; }
    catch (e) { sinGuardado = "Esta tablet no permite guardar datos en el navegador: los tamizajes NO quedan registrados."; return []; }
  }
  function escribirTam(lista) {
    try { localStorage.setItem(CLAVE_TAM, JSON.stringify(lista)); }
    catch (e) { sinGuardado = "No se pudo guardar en esta tablet (almacenamiento lleno o bloqueado)."; throw e; }
  }
  const idValido = v => typeof v === "string" && /^[0-9a-f]{8}$/.test(v);
  function nuevoId() {
    const b = new Uint8Array(4); crypto.getRandomValues(b);
    return [...b].map(x => x.toString(16).padStart(2, "0")).join("");
  }
  // Pedir al navegador que no borre estos datos por falta de espacio.
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* sin efecto */ }

  // ---------- Hora de sospecha y Ley de Urgencia (protocolo v0.2, secciones 4, 5.1 y 6) ----------
  const LDU = ["Corresponde", "No corresponde", "Excluido"];
  const LDU_PLAZO = 360; // 6 h desde la primera atención médica
  const mins = (a, b) => Math.floor((S.hora(b) - S.hora(a)) / 60000);
  // HH:MM más reciente que no pase de "tope" (cruza la medianoche); máximo 12 h hacia atrás.
  function horaAntes(texto, tope, nombre) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(texto || "")) throw new S.ErrorValor(`Indicar ${nombre} (HH:MM).`);
    let h = S.hora(S.fmt(tope).slice(0, 11) + texto);
    if (h > tope) h -= 86400000;
    if (tope - h > 12 * 3600000) throw new S.ErrorValor(`Revisar ${nombre}: queda en el futuro, fuera de orden o a más de 12 h.`);
    return S.fmt(h);
  }
  const sospecha = (cuerpo, tope) => cuerpo.sospecha_hora ? horaAntes(cuerpo.sospecha_hora, tope, "la hora de la sospecha") : null;
  function lineasExtra(reg) {
    const l = [], u = reg.ley_urgencia;
    if (reg.sospecha_hora) l.push(`Sospecha: ${reg.sospecha_hora.slice(11)} (${mins(reg.sospecha_hora, reg.horas.t0)} min antes de T0).`);
    if (u) l.push(`Ley de Urgencia evaluada ${u.hora.slice(11)}: ${u.resultado.toLowerCase()} (1.ª atención médica ${u.primera_atencion.slice(11)}).`);
    return l;
  }
  function textoCompleto(reg, ahora) {
    const l = S.texto_cierre(reg, ahora).split("\n");
    l.splice(l.length - 1, 0, ...lineasExtra(reg));
    return l.join("\n");
  }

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
      if (camino === "/api/tamizados") {
        const lista = leerTam().slice().sort((a, b) => a.registrado < b.registrado ? 1 : a.registrado > b.registrado ? -1 : 0);
        return [200, lista];
      }
      if (camino === "/api/motivos") return [200, { motivos: MOTIVOS, con_nota: MOTIVO_CON_NOTA }];
      const m = /^\/api\/pacientes\/([0-9a-f]{8})\/texto$/.exec(camino);
      if (m) {
        const reg = leer().find(r => r.id === m[1]);
        return reg ? [200, { texto: textoCompleto(reg, ahora) }] : [404, { error: "Paciente no encontrado." }];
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
        const registro = Object.assign({}, caso, { id: nuevoId(), estado: "activo", sospecha_hora: sospecha(cuerpo, ahora), ley_urgencia: null });
        if (idValido(cuerpo.reevaluacion_de)) registro.reevaluacion_de = cuerpo.reevaluacion_de;
        escribir(leer().concat([registro]));
        return [201, Object.assign({}, registro, { resultado: r })];
      }
      if (camino === "/api/tamizados") {
        const caso = S.armar_caso(cuerpo, null, ahora);
        S.identificacion(caso.paciente);
        S.validar_box(caso.paciente.box);
        const r = S.evaluar(caso);
        if (r.invalidos && r.invalidos.length)
          throw new S.ErrorValor("Hay valores fuera de rango: " + r.invalidos.map(S.etiqueta).join(", ") + ".");
        const motivo = cuerpo.motivo, nota = typeof cuerpo.nota === "string" ? cuerpo.nota.trim().slice(0, 150) : "";
        if (!MOTIVOS.includes(motivo)) throw new S.ErrorValor("Elegir el motivo de no activación.");
        if (MOTIVO_CON_NOTA.includes(motivo) && !nota) throw new S.ErrorValor("Con este motivo, escribir una nota breve (sin nombres ni datos del paciente).");
        const registro = { id: nuevoId(), registrado: F(ahora), paciente: caso.paciente, signos: caso.signos,
          news2: r.news2, news2_parcial: !!r.news2_parcial, banda: r.banda || null, resultado_app: r.activa,
          faltan: r.faltan || [], motivo, nota, sospecha_hora: sospecha(cuerpo, ahora) };
        if (idValido(cuerpo.reevaluacion_de)) registro.reevaluacion_de = cuerpo.reevaluacion_de;
        escribirTam(leerTam().concat([registro]));
        return [201, registro];
      }
      const m = /^\/api\/pacientes\/([0-9a-f]{8})\/(registro|sofa|signos|cerrar|sospecha|ley-urgencia)$/.exec(camino);
      if (!m) return [404, { error: "No existe." }];
      const [, pid, accion] = m, hora = F(ahora);
      let cambio;
      if (accion === "cerrar") {
        if (!cuerpo || !S.DESTINOS.includes(cuerpo.destino)) throw new S.ErrorValor("Indicar el destino: " + S.DESTINOS.join(", ") + ".");
        cambio = reg => { S.abierto(reg); reg.estado = "cerrado"; reg.cierre = { hora, destino: cuerpo.destino }; };
      } else if (accion === "sospecha") {
        // Se puede completar después de cerrar: es un dato de registro, no cambia la evaluación clínica.
        cambio = reg => {
          if (!cuerpo || !cuerpo.hora) throw new S.ErrorValor("Indicar la hora de la sospecha (HH:MM).");
          reg.sospecha_hora = horaAntes(cuerpo.hora, S.hora(reg.horas.t0), "la hora de la sospecha");
          (reg.historial = reg.historial || []).push({ registrado: hora, tipo: "sospecha", dato: reg.sospecha_hora });
        };
      } else if (accion === "ley-urgencia") {
        cambio = reg => {
          if (!cuerpo || !LDU.includes(cuerpo.resultado)) throw new S.ErrorValor("Elegir el resultado de la evaluación.");
          const ev = cuerpo.hora ? horaAntes(cuerpo.hora, ahora, "la hora de la evaluación") : hora;
          reg.ley_urgencia = { hora: ev, primera_atencion: horaAntes(cuerpo.primera_atencion, S.hora(ev), "la hora de la 1.ª atención médica"), resultado: cuerpo.resultado };
          (reg.historial = reg.historial || []).push({ registrado: hora, tipo: "ley_urgencia", dato: reg.ley_urgencia });
        };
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
      if (accion === "cerrar") return [200, Object.assign(S.para_tablero(reg, ahora), { texto: textoCompleto(reg, ahora) })];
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
    let html = `<h1>Código Sepsis · Clínica RedSalud Elqui</h1><pre>${escH(textoCompleto(reg, ahora))}</pre>`;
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

  // ---------- Tablero: botones de Ley de Urgencia y hora de sospecha en cada código ----------
  // Se agregan desde aquí, sobre las tarjetas ya dibujadas, para no tocar tablero.html.
  function agregarBotones() {
    const lista = leer();
    document.querySelectorAll('#tablero a[href$="/pdf"], #cerrados a[href$="/pdf"]').forEach(a => {
      const m = /([0-9a-f]{8})\/pdf$/.exec(a.getAttribute("href")), reg = m && lista.find(r => r.id === m[1]);
      const cont = a.parentNode;
      if (!reg || cont.querySelector(".extra-ldu")) return;
      const u = reg.ley_urgencia, boton = (t, tipo) => {
        const b = document.createElement("button"); b.type = "button"; b.className = "extra-ldu"; b.textContent = t;
        b.onclick = () => abrirExtra(reg.id, tipo); cont.appendChild(b); return b;
      };
      const b = boton(u ? "Ley de Urgencia: " + u.resultado.toLowerCase() : "Evaluar Ley de Urgencia", "ley-urgencia");
      if (!u) { b.style.borderColor = "#b42318"; b.style.color = "#b42318"; b.style.fontWeight = "700"; }
      if (!reg.sospecha_hora) boton("Hora de sospecha", "sospecha");
      const tarjeta = a.closest(".tarjeta");
      if (tarjeta && (u || reg.sospecha_hora)) {
        const d = document.createElement("div"); d.className = "hecho";
        let t = lineasExtra(reg).join(" ");
        if (u) {
          const dem = mins(u.primera_atencion, u.hora);
          if (dem > LDU_PLAZO) t += " Evaluada fuera del plazo de 6 h.";
          else if (u.resultado === "Corresponde") t += ` Certificar antes de las ${S.fmt(S.hora(u.primera_atencion) + LDU_PLAZO * 60000).slice(11)}.`;
        }
        d.textContent = t;
        cont.parentNode.insertBefore(d, tarjeta.querySelector(".botones"));
      }
    });
  }
  function abrirExtra(id, tipo) {
    let v = document.getElementById("ventanaExtra");
    if (!v) { v = document.createElement("dialog"); v.id = "ventanaExtra"; document.body.appendChild(v); }
    const u = (leer().find(r => r.id === id) || {}).ley_urgencia, val = t => t ? t.slice(11) : "";
    v.innerHTML = `<form><h3>${tipo === "sospecha" ? "Hora de la sospecha" : "Ley de Urgencia"}</h3>` + (tipo === "sospecha"
      ? `<label>Hora de triage o de NEWS2 alterado<input type="time" name="hora"></label>`
      : `<label>Hora de la 1.ª atención médica<input type="time" name="primera_atencion" value="${val(u && u.primera_atencion)}"></label>
         <label>Hora de la evaluación (vacío = ahora)<input type="time" name="hora" value="${val(u && u.hora)}"></label>
         <label>Resultado<select name="resultado"><option value=""></option>${LDU.map(o => `<option${u && u.resultado === o ? " selected" : ""}>${o}</option>`).join("")}</select></label>
         <p class="hecho">Plazo: 6 h desde la 1.ª atención médica. Este registro no reemplaza el certificado firmado ni el DAU.</p>`)
      + `<p class="error"></p><div class="acciones"><button type="button">Cancelar</button><button type="submit" class="guardar">Guardar</button></div></form>`;
    const fin = () => { v.close(); if (typeof window.cargar === "function") window.cargar(); };
    v.querySelector("button[type=button]").onclick = fin;
    v.querySelector("form").onsubmit = async e => {
      e.preventDefault();
      const datos = {}; [...e.target.elements].forEach(c => { if (c.name) datos[c.name] = c.value; });
      const r = await window.fetch(`/api/pacientes/${id}/${tipo}`, { method: "POST", body: JSON.stringify(datos) });
      if (r.ok) return fin();
      v.querySelector(".error").textContent = (await r.json()).error;
    };
    v.showModal();
  }

  // ---------- Exportar CSV: todos los tamizados (activados y sin activar) ----------
  // Separador ";" y BOM para que Excel en español lo abra en columnas.
  function exportarCSV() {
    const ahora = S.ahoraPared();
    const SIG = ["fr", "spo2", "escala_spo2", "oxigeno", "pas", "pam", "fc", "conciencia", "temp"];
    const cab = ["tipo", "fecha_hora", "iniciales", "rut_parcial", "box", "edad", "sospecha_infeccion", "foco",
      "news2", "news2_parcial", "riesgo", "resultado_app", "motivo_no_activacion", "nota", ...SIG,
      "estado_codigo", "destino_cierre", "reevaluacion_de", "id"];
    const sn = v => v === true ? "Sí" : v === false ? "No" : "";
    const filas = [];
    leerTam().forEach(t => {
      const p = t.paciente || {}, s = t.signos || {};
      filas.push(["Tamizado sin activar", t.registrado, p.iniciales, p.rut_parcial, p.box, p.edad, sn(p.sospecha_infeccion), p.foco,
        t.news2, sn(t.news2_parcial), t.banda, t.resultado_app, t.motivo, t.nota,
        ...SIG.map(k => k === "oxigeno" ? sn(s[k]) : s[k]), "", "", t.reevaluacion_de, t.id]);
    });
    leer().forEach(reg => {
      const p = reg.paciente || {}, s = reg.signos || {};
      let r = {};
      try { r = S.evaluar(S.caso_a_la_hora(reg, ahora)); } catch (e) { /* se exporta sin NEWS2 */ }
      filas.push(["Código activado", reg.horas && reg.horas.t0, p.iniciales, p.rut_parcial, p.box, p.edad, sn(p.sospecha_infeccion), p.foco,
        r.news2, sn(r.news2_parcial), r.banda, r.activa, "", "",
        ...SIG.map(k => k === "oxigeno" ? sn(s[k]) : s[k]), reg.estado, reg.cierre ? reg.cierre.destino : "", reg.reevaluacion_de, reg.id]);
    });
    filas.sort((a, b) => String(a[1]) < String(b[1]) ? -1 : String(a[1]) > String(b[1]) ? 1 : 0);
    const celda = v => {
      let t = v == null ? "" : String(v);
      if (typeof v === "number") t = t.replace(".", ",");
      if (/^[=+\-@]/.test(t)) t = "'" + t;          // Evita que Excel lo lea como fórmula.
      return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const csv = "\uFEFF" + [cab, ...filas].map(f => f.map(celda).join(";")).join("\r\n");
    const enlace = document.createElement("a");
    enlace.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    enlace.download = `codigo-sepsis-registro-${S.fmt(ahora).slice(0, 10)}.csv`;
    document.body.appendChild(enlace); enlace.click(); enlace.remove();
    setTimeout(() => URL.revokeObjectURL(enlace.href), 5000);
    return filas.length;
  }
  window.exportarRegistroCSV = exportarCSV;

  // ---------- Aviso de versión tablet y funcionamiento sin internet ----------
  document.addEventListener("DOMContentLoaded", () => {
    leer();
    const aviso = document.createElement("div");
    aviso.className = "prototipo";
    aviso.style.cssText = sinGuardado ? "background:#b42318;color:#fff" : "background:#e8edf2;color:#1b2430;font-weight:500";
    aviso.textContent = sinGuardado || "Versión tablet: los datos quedan guardados solo en esta tablet y no se envían a ningún lado. No borre los datos del navegador.";
    const ref = document.querySelector(".prototipo") || document.body.firstChild;
    ref.parentNode.insertBefore(aviso, ref.nextSibling);
    // Enlace a los indicadores de cumplimiento (solo en el tablero).
    if (document.getElementById("tablero")) {
      const ind = document.createElement("a");
      ind.href = "indicadores.html"; ind.textContent = "Indicadores →";
      document.querySelector("header").appendChild(ind);
      const obs = new MutationObserver(agregarBotones);
      ["tablero", "cerrados"].forEach(i => { const e = document.getElementById(i); if (e) obs.observe(e, { childList: true }); });
      agregarBotones(); // El primer dibujo puede ocurrir antes de empezar a observar.
    }
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1"))
    navigator.serviceWorker.register("sw.js").catch(() => { /* sin modo sin internet; la app funciona igual */ });
})();
