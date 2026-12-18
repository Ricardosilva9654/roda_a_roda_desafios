const crypto = require("crypto");
const https = require("https");
const { URL } = require("url");

function httpRequest(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const method = (options.method || "GET").toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    let bodyStr = "";
    if (options.body !== undefined && options.body !== null) {
      bodyStr = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
      if (!headers["Content-Length"] && !headers["content-length"]) {
        headers["Content-Length"] = Buffer.byteLength(bodyStr, "utf8");
      }
    }

    const req = https.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        headers
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const respHeaders = {};
          for (const [k, v] of Object.entries(res.headers || {})) {
            respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v);
          }
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode || 500,
            headers: {
              get(name) {
                return respHeaders[String(name || "").toLowerCase()] || null;
              }
            },
            async text() {
              return text;
            },
            async json() {
              return JSON.parse(text);
            }
          });
        });
      }
    );

    const timeoutMs = options.timeout || 5500;
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout após ${timeoutMs}ms ao conectar em ${u.hostname}`));
    });
    req.on("error", (err) => reject(err));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}


const DEFAULT_PLANS = [
  { key: "24H", name: "Plano 24 Horas", label: "Plano 24 Horas", amount: 2.00, durationMs: 24 * 60 * 60 * 1000 },
  { key: "7D", name: "Plano Semanal", label: "Plano Semanal", amount: 5.00, durationMs: 7 * 24 * 60 * 60 * 1000 },
  { key: "30D", name: "Plano Mensal", label: "Plano Mensal", amount: 10.00, durationMs: 30 * 24 * 60 * 60 * 1000 }
];

function jsonReply(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS"
    },
    body: JSON.stringify(body)
  };
}

function getSecret() {
  return process.env.LICENSE_SECRET || process.env.ADMIN_PASSWORD || process.env.ADMIN_SENHA || "rrd-secret-key-alterar-na-netlify";
}

let cachedPixPlans = null;
let cachedPixPlansAt = 0;
async function loadPlansCatalog(reqUrl, context) {
  const now = Date.now();
  if (cachedPixPlans && (now - cachedPixPlansAt) < 60000) return cachedPixPlans;
  if (!process.env.NETLIFY_AUTH_TOKEN && process.env.PLANS_CATALOG_JSON) {
    try {
      const parsed = JSON.parse(process.env.PLANS_CATALOG_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) {
        cachedPixPlans = parsed;
        cachedPixPlansAt = now;
        return parsed;
      }
    } catch (e) {}
  }
  const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
  if (patToken) {
    try {
      let siteId = process.env.SITE_ID || (context && context.site && context.site.id) || "";
      let accountId = process.env.ACCOUNT_ID || (context && context.site && context.site.account_id) || "";
      let host = "";
      try { host = new URL(reqUrl).hostname.toLowerCase(); } catch (e) {}
      if (!siteId || !accountId) {
        const sitesRes = await httpRequest("https://api.netlify.com/api/v1/sites?per_page=100", {
          headers: { Authorization: `Bearer ${patToken}` }
        });
        if (sitesRes.ok) {
          const sites = await sitesRes.json().catch(() => []);
          if (Array.isArray(sites)) {
            const match = (siteId && sites.find((s) => s.id === siteId)) || sites.find((s) =>
              (host && String(s.custom_domain || "").toLowerCase() === host) ||
              (host && String(s.ssl_url || "").toLowerCase().includes(host)) ||
              (host && String(s.url || "").toLowerCase().includes(host))
            ) || sites[0];
            if (match) {
              siteId = match.id || siteId;
              accountId = match.account_id || accountId;
            }
          }
        }
      }
      if (siteId && accountId) {
        const envRes = await httpRequest(
          `https://api.netlify.com/api/v1/accounts/${encodeURIComponent(accountId)}/env/PLANS_CATALOG_JSON?site_id=${encodeURIComponent(siteId)}`,
          { headers: { Authorization: `Bearer ${patToken}` } }
        );
        if (envRes.ok) {
          const envObj = await envRes.json().catch(() => null);
          const vals = Array.isArray(envObj && envObj.values) ? envObj.values : [];
          const prodVal = vals.find((v) => v.context === "production" || v.context === "all") || vals[0];
          if (prodVal && prodVal.value) {
            const parsed = JSON.parse(prodVal.value);
            if (Array.isArray(parsed) && parsed.length > 0) {
              cachedPixPlans = parsed;
              cachedPixPlansAt = now;
              return parsed;
            }
          }
        }
      }
    } catch (e) {}
  }
  if (process.env.PLANS_CATALOG_JSON) {
    try {
      const parsed = JSON.parse(process.env.PLANS_CATALOG_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {}
  }
  return DEFAULT_PLANS;
}

function generateBoundCode(email, planKey, catalog) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const plan = String(planKey || "").trim().toUpperCase();
  const found = (catalog || DEFAULT_PLANS).find((p) => String(p.key).toUpperCase() === plan);
  if (!cleanEmail || !found) return null;
  const hmac = crypto
    .createHmac("sha256", getSecret())
    .update(`${cleanEmail}|${plan}`)
    .digest("hex")
    .toUpperCase();
  return `RRD-${plan}-${hmac.slice(0, 4)}-${hmac.slice(4, 8)}-${hmac.slice(8, 12)}`;
}


// Libera o plano a partir de um pagamento aprovado. O prazo conta da data de aprovação do Pix
// (assim, repetir a consulta nunca estende o plano).
async function activatePaidPlan({ payment, plan, planKey, userEmail, liveUser, body, identityUrl, userBearer, catalog }) {
  const planName = plan.name || plan.label || `Plano ${planKey}`;
  const generatedCode = generateBoundCode(userEmail, planKey, catalog);
  const now = Date.now();
  const approvedMs = Date.parse(payment.date_approved || "") || now;
  const durMs = Number(plan.durationMs) || 0;
  const expiresAt = durMs > 0 ? approvedMs + durMs : 0;
  if (durMs > 0 && expiresAt <= now) return { expired: true, planName };

  const existingUserMeta = liveUser.user_metadata || {};
  const prevRec = existingUserMeta.rrd_license || {};
  const updatedRecord = Object.assign({}, prevRec, {
    userId: liveUser.id,
    email: userEmail,
    unlocked: true,
    planName,
    expiresAt,
    activeCode: generatedCode,
    deviceId: String((body && body.deviceId) || prevRec.deviceId || ""),
    sessionToken: String((body && body.sessionToken) || prevRec.sessionToken || ""),
    updatedAt: now
  });
  await updateSelfUserMetadata(identityUrl, userBearer, Object.assign({}, existingUserMeta, {
    rrd_license: updatedRecord
  }));
  return { expired: false, planName, code: generatedCode, record: updatedRecord };
}

function resolveIdentityUrl(reqUrl, context) {
  const ctxUrl = context && context.clientContext && context.clientContext.identity && context.clientContext.identity.url;
  if (ctxUrl) return ctxUrl.replace(/\/$/, "");
  return `${new URL(reqUrl).origin}/.netlify/identity`;
}

async function fetchSelfUser(identityUrl, userBearer) {
  const res = await httpRequest(`${identityUrl}/user`, {
    method: "GET",
    headers: { Authorization: userBearer, "Content-Type": "application/json" }
  });
  if (!res.ok) return null;
  return res.json();
}

async function updateSelfUserMetadata(identityUrl, userBearer, userMetadata) {
  const res = await httpRequest(`${identityUrl}/user`, {
    method: "PUT",
    headers: { Authorization: userBearer, "Content-Type": "application/json" },
    body: JSON.stringify({ data: userMetadata })
  });
  if (!res.ok) throw new Error(`Falha ao atualizar conta (${res.status})`);
  return res.json();
}

async function sendCodeEmail(toEmail, code, planName) {
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM || "Roda a Roda Desafios <onboarding@resend.dev>";
  if (!resendKey || !toEmail || !code) return false;

  const res = await httpRequest("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      subject: `Pix Aprovado - Seu Código ${planName} (Roda a Roda Desafios)`,
      html: `
        <div style="font-family:sans-serif;max-width:520px;margin:auto;padding:24px;border:2px solid #E5B122;border-radius:16px">
          <h2 style="color:#0E2656;margin-top:0">Pagamento Pix Confirmado! 🎉</h2>
          <p>Olá! Seu pagamento para o <strong>${planName}</strong> foi aprovado.</p>
          <p>Caso sua conta ainda não tenha sido ativada automaticamente na tela, entre no jogo com o e-mail <strong>${toEmail}</strong>, abra a aba <strong>Planos</strong> e cole o código exclusivo abaixo:</p>
          <div style="background:#EEF2F9;padding:14px;border-radius:10px;text-align:center;font-size:20px;font-weight:bold;letter-spacing:1px;color:#0E2656;margin:18px 0">
            ${code}
          </div>
        </div>
      `
    })
  });
  return res.ok;
}

exports.handler = async (event, context) => {
  try {
    const rawHeaders = event.headers || {};
    const normHeaders = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      normHeaders[String(k).toLowerCase()] = v;
    }
    const proto = normHeaders["x-forwarded-proto"] || "https";
    const host = normHeaders["host"] || "rodaarodadesafios.com.br";
    const queryStr = event.rawQuery ? `?${event.rawQuery}` : "";
    const reqUrl = event.rawUrl || `${proto}://${host}${event.path || "/"}${queryStr}`;
    const method = String(event.httpMethod || "GET").toUpperCase();

    if (method === "OPTIONS") return jsonReply(204, { ok: true });
    if (method !== "POST") return jsonReply(405, { ok: false, error: "method_not_allowed" });

    const mpToken = process.env.MP_ACCESS_TOKEN || process.env.MERCADOPAGO_ACCESS_TOKEN || "";
    if (!mpToken) {
      return jsonReply(503, {
        ok: false,
        message: "Configure a variável MP_ACCESS_TOKEN (ou MERCADOPAGO_ACCESS_TOKEN) no contexto Produção da Netlify."
      });
    }

    let decodedBody = event.body || "";
    if (decodedBody && event.isBase64Encoded) {
      decodedBody = Buffer.from(decodedBody, "base64").toString("utf-8");
    }
    let body = {};
    try { body = decodedBody ? JSON.parse(decodedBody) : {}; } catch (e) {}

    const url = new URL(reqUrl);
    const catalog = await loadPlansCatalog(reqUrl, context);

    if (url.searchParams.get("webhook") === "1") {
      const paymentId = (body && body.data && body.data.id) || url.searchParams.get("data.id") || url.searchParams.get("id");
      if (!paymentId) return jsonReply(200, { ok: true, ignored: true });

      const mpCheck = await httpRequest(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
        headers: { Authorization: `Bearer ${mpToken}` }
      });
      if (!mpCheck.ok) return jsonReply(200, { ok: false });

      const payment = await mpCheck.json();
      if (payment.status === "approved" && payment.external_reference) {
        const [planKey, buyerEmail] = String(payment.external_reference).split("|");
        const foundPlan = catalog.find((p) => String(p.key).toUpperCase() === String(planKey).toUpperCase());
        const code = generateBoundCode(buyerEmail, planKey, catalog);
        const planName = (foundPlan && (foundPlan.name || foundPlan.label)) || "Plano Premium";
        const emailed = await sendCodeEmail(buyerEmail, code, planName);
        return jsonReply(200, { ok: true, approved: true, email: buyerEmail, planKey, code, emailed });
      }
      return jsonReply(200, { ok: true, status: payment.status });
    }

    const userBearer = normHeaders["authorization"] || "";
    if (!userBearer.toLowerCase().startsWith("bearer ")) {
      return jsonReply(401, { ok: false, message: "Entre na sua conta ou crie um cadastro gratuito antes de gerar o QR Code Pix." });
    }

    const identityUrl = resolveIdentityUrl(reqUrl, context);
    const liveUser = await fetchSelfUser(identityUrl, userBearer);
    if (!liveUser || !liveUser.email) {
      return jsonReply(401, { ok: false, message: "Sessão expirada. Clique em Sair e entre na sua conta novamente." });
    }

    const userEmail = liveUser.email.trim().toLowerCase();
    const action = String(body.action || "");

    if (action === "create_pix") {
      const planKey = String(body.planKey || "").toUpperCase();
      const plan = catalog.find((p) => String(p.key).toUpperCase() === planKey);
      if (!plan) return jsonReply(400, { ok: false, message: "Plano inválido." });

      const planName = plan.name || plan.label || `Plano ${planKey}`;
      const expirationDate = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const idemKey = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString("hex");
      const mpResp = await httpRequest("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mpToken}`,
          "X-Idempotency-Key": idemKey
        },
        body: JSON.stringify({
          transaction_amount: Number(plan.amount),
          description: `${planName} - Roda a Roda Desafios`,
          payment_method_id: "pix",
          date_of_expiration: expirationDate,
          external_reference: `${planKey}|${userEmail}`,
          notification_url: `${url.origin}/.netlify/functions/pix-checkout?webhook=1`,
          payer: {
            email: userEmail,
            first_name: (liveUser.user_metadata && liveUser.user_metadata.full_name) || userEmail.split("@")[0]
          }
        })
      });

      const mpData = await mpResp.json();
      if (!mpResp.ok) {
        return jsonReply(502, {
          ok: false,
          message: "Erro ao gerar Pix no Mercado Pago: " + ((mpData && mpData.message) || mpResp.status)
        });
      }

      const tx = (mpData && mpData.point_of_interaction && mpData.point_of_interaction.transaction_data) || {};
      return jsonReply(200, {
        ok: true,
        paymentId: mpData.id,
        planKey,
        planName,
        amount: Number(plan.amount),
        qrCode: tx.qr_code || "",
        qrCodeBase64: tx.qr_code_base64 || "",
        ticketUrl: tx.ticket_url || ""
      });
    }

    if (action === "check_pix") {
      const paymentId = String(body.paymentId || "").replace(/[^0-9]/g, "");
      if (!paymentId) return jsonReply(400, { ok: false, message: "ID de pagamento inválido." });

      const mpResp = await httpRequest(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
        headers: { Authorization: `Bearer ${mpToken}` }
      });
      if (!mpResp.ok) return jsonReply(502, { ok: false, message: "Falha ao consultar pagamento." });

      const payment = await mpResp.json();
      if (payment.status !== "approved") {
        return jsonReply(200, { ok: true, approved: false, status: payment.status });
      }

      const [planKey, refEmail] = String(payment.external_reference || "").split("|");
      const plan = catalog.find((p) => String(p.key).toUpperCase() === String(planKey).toUpperCase());
      if (refEmail !== userEmail || !plan) {
        return jsonReply(403, { ok: false, message: "Este pagamento pertence a outra conta." });
      }

      const result = await activatePaidPlan({ payment, plan, planKey, userEmail, liveUser, body, identityUrl, userBearer, catalog });
      if (result.expired) {
        return jsonReply(200, { ok: true, approved: false, expired: true, message: "Este pagamento já passou do prazo do plano e não pode ser reativado." });
      }
      return jsonReply(200, { ok: true, approved: true, code: result.code, record: result.record });
    }

    // Recupera um pagamento Pix aprovado que não liberou o plano (ex.: o navegador foi fechado antes da confirmação)
    if (action === "recover_pix") {
      let best = null;
      for (const pl of catalog) {
        const key = String(pl.key || "").toUpperCase();
        if (!key) continue;
        const ref = encodeURIComponent(`${key}|${userEmail}`);
        const resp = await httpRequest(
          `https://api.mercadopago.com/v1/payments/search?external_reference=${ref}&status=approved&sort=date_approved&criteria=desc&limit=5`,
          { headers: { Authorization: `Bearer ${mpToken}` } }
        );
        if (!resp.ok) continue;
        const data = await resp.json().catch(() => ({}));
        for (const pay of (data.results || [])) {
          if (pay.status !== "approved") continue;
          if (String(pay.external_reference || "").toLowerCase() !== `${key}|${userEmail}`.toLowerCase()) continue;
          const approvedMs = Date.parse(pay.date_approved || "") || 0;
          const dur = Number(pl.durationMs) || 0;
          const exp = dur > 0 ? approvedMs + dur : Infinity;
          if (exp <= Date.now()) continue;
          if (!best || exp > best.exp) best = { payment: pay, plan: pl, planKey: key, exp };
        }
      }
      if (!best) {
        return jsonReply(200, { ok: true, approved: false, message: "Não encontramos pagamento Pix aprovado e ainda válido para esta conta. Se você pagou há poucos minutos, aguarde um pouco e tente de novo." });
      }
      const result = await activatePaidPlan({ payment: best.payment, plan: best.plan, planKey: best.planKey, userEmail, liveUser, body, identityUrl, userBearer, catalog });
      if (result.expired) {
        return jsonReply(200, { ok: true, approved: false, message: "O pagamento encontrado já passou do prazo do plano." });
      }
      return jsonReply(200, { ok: true, approved: true, recovered: true, code: result.code, record: result.record });
    }

    return jsonReply(400, { ok: false, message: "Ação inválida." });
  } catch (fatalErr) {
    console.error("[pix-checkout] fatal error:", fatalErr);
    return jsonReply(500, {
      ok: false,
      message: "Erro interno no Pix: " + ((fatalErr && fatalErr.message) || String(fatalErr))
    });
  }
};
