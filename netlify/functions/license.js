const crypto = require("crypto");
const https = require("https");
const { URL } = require("url");

function httpRequest(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const method = (options.method || "GET").toUpperCase();
    const headers = Object.assign({}, options.headers || {});
    const timeoutMs = options.timeout || 5500;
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

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Timeout após ${timeoutMs}ms ao conectar em ${u.hostname}`));
    });

    req.on("error", (err) => reject(err));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

const DEFAULT_PLANS = [
  {
    key: "24H",
    name: "Plano 24 Horas",
    label: "Plano 24 Horas",
    amount: 4.99,
    period: "/24h",
    durationMs: 24 * 60 * 60 * 1000,
    badge: "Acesso Rápido",
    featured: false,
    active: true,
    desc: "Acesso completo por 24 horas corridas após a ativação. Libera todos os 12 temas do catálogo, o Gerador Automático de Desafios por IA, criação ilimitada de desafios e salas online para convidar amigos."
  },
  {
    key: "30D",
    name: "Plano 30 Dias",
    label: "Plano 30 Dias",
    amount: 19.90,
    period: "/30 dias",
    durationMs: 30 * 24 * 60 * 60 * 1000,
    badge: "Mensal",
    featured: false,
    active: true,
    desc: "Liberação total por 30 dias. Todos os temas exclusivos desbloqueados, Gerador Automático de Desafios por IA, desafios manuais ilimitados e salas online onde seus convidados cadastrados jogam de graça."
  },
  {
    key: "1AN",
    name: "Plano 1 Ano",
    label: "Plano 1 Ano",
    amount: 149.90,
    period: "/1 ano",
    durationMs: 365 * 24 * 60 * 60 * 1000,
    badge: "Mais Escolhido",
    featured: true,
    active: true,
    desc: "365 dias de acesso irrestrito com economia superior a 37%. Catálogo completo, atualizações contínuas, Gerador Automático por IA e salas online ilimitadas."
  },
  {
    key: "VIT",
    name: "Plano Vitalício",
    label: "Plano Vitalício",
    amount: 297.00,
    period: " pagamento único",
    durationMs: 0,
    badge: "Para Sempre",
    featured: false,
    active: true,
    desc: "Pague uma única vez e tenha acesso permanente, sem renovações ou mensalidades. Todos os temas exclusivos, Gerador Automático por IA, criação ilimitada e salas online para sempre."
  }
];

const DEFAULT_FREE_PLAN = {
  trialDays: 3,
  customDeckLimit: 1,
  customWordLimit: 5,
  allowAiInTrial: false,
  allowOnlineRoomInTrial: true,
  freeFixedIds: ["free_general", "free_pop"]
};

let cachedPlans = null;
let cachedPlansAt = 0;
let cachedFreePlan = null;
let cachedFreePlanAt = 0;
let cachedSiteInfo = null;
let cachedSiteInfoAt = 0;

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

async function resolveNetlifySiteInfo(reqUrl, context, patToken) {
  const now = Date.now();
  if (cachedSiteInfo && cachedSiteInfo.siteId && cachedSiteInfo.instanceId && (now - cachedSiteInfoAt) < 300000) {
    return cachedSiteInfo;
  }
  let siteId = process.env.SITE_ID || (context && context.site && context.site.id) || "";
  let accountId = process.env.ACCOUNT_ID || (context && context.site && context.site.account_id) || "";
  let instanceId = process.env.IDENTITY_INSTANCE_ID || "";
  let host = "";
  try { host = new URL(reqUrl).hostname.toLowerCase(); } catch (e) {}

  if (patToken) {
    if (siteId && (!instanceId || !accountId)) {
      const siteRes = await httpRequest(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}`, {
        headers: { Authorization: `Bearer ${patToken}` },
        timeout: 4000
      });
      if (siteRes.ok) {
        const siteData = await siteRes.json().catch(() => ({}));
        instanceId = siteData.identity_instance_id || instanceId;
        accountId = siteData.account_id || accountId;
      }
    }
    if (!siteId || !instanceId) {
      const sitesRes = await httpRequest("https://api.netlify.com/api/v1/sites?per_page=100", {
        headers: { Authorization: `Bearer ${patToken}` },
        timeout: 4000
      });
      if (sitesRes.ok) {
        const sites = await sitesRes.json().catch(() => []);
        if (Array.isArray(sites)) {
          const match = (siteId && sites.find((s) => s.id === siteId)) || sites.find((s) =>
            (host && String(s.custom_domain || "").toLowerCase() === host) ||
            (host && String(s.ssl_url || "").toLowerCase().includes(host)) ||
            (host && String(s.url || "").toLowerCase().includes(host)) ||
            (host && Array.isArray(s.domain_aliases) && s.domain_aliases.some((d) => String(d).toLowerCase() === host))
          ) || sites[0];
          if (match) {
            siteId = match.id || siteId;
            accountId = match.account_id || accountId;
            instanceId = match.identity_instance_id || instanceId;
          }
        }
      }
    }
    if (siteId && !instanceId) {
      const idRes = await httpRequest(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/identity`, {
        headers: { Authorization: `Bearer ${patToken}` },
        timeout: 4000
      });
      if (idRes.ok) {
        const idData = await idRes.json().catch(() => []);
        const inst = Array.isArray(idData) ? idData[0] : idData;
        instanceId = (inst && inst.id) || "";
      }
    }
  }
  const info = { siteId, accountId, instanceId };
  if (siteId && instanceId) {
    cachedSiteInfo = info;
    cachedSiteInfoAt = now;
  }
  return info;
}

async function upsertNetlifyEnvVar(reqUrl, context, varKey, serializedValue) {
  const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
  if (!patToken) {
    throw new Error("Configure a variável NETLIFY_AUTH_TOKEN na Netlify para salvar configurações pelo painel.");
  }
  const { siteId, accountId } = await resolveNetlifySiteInfo(reqUrl, context, patToken);
  if (!siteId || !accountId) {
    throw new Error("Não foi possível identificar o site/conta na Netlify.");
  }
  const baseEnvUrl = `https://api.netlify.com/api/v1/accounts/${encodeURIComponent(accountId)}/env`;
  const checkRes = await httpRequest(`${baseEnvUrl}/${encodeURIComponent(varKey)}?site_id=${encodeURIComponent(siteId)}`, {
    headers: { Authorization: `Bearer ${patToken}` },
    timeout: 4500
  });
  if (checkRes.ok) {
    const putRes = await httpRequest(`${baseEnvUrl}/${encodeURIComponent(varKey)}?site_id=${encodeURIComponent(siteId)}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${patToken}`,
        "Content-Type": "application/json"
      },
      timeout: 4500,
      body: JSON.stringify({
        key: varKey,
        scopes: ["builds", "functions", "runtime"],
        values: [{ value: serializedValue, context: "all" }]
      })
    });
    if (!putRes.ok) {
      const txt = await putRes.text().catch(() => "");
      throw new Error(`Falha ao atualizar ${varKey} na Netlify (${putRes.status}): ${txt.slice(0, 120)}`);
    }
  } else {
    const postRes = await httpRequest(`${baseEnvUrl}?site_id=${encodeURIComponent(siteId)}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${patToken}`,
        "Content-Type": "application/json"
      },
      timeout: 4500,
      body: JSON.stringify([
        {
          key: varKey,
          scopes: ["builds", "functions", "runtime"],
          values: [{ value: serializedValue, context: "all" }]
        }
      ])
    });
    if (!postRes.ok) {
      const txt = await postRes.text().catch(() => "");
      throw new Error(`Falha ao criar ${varKey} na Netlify (${postRes.status}): ${txt.slice(0, 120)}`);
    }
  }
}

async function loadFreePlanConfig(reqUrl, context, forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && cachedFreePlan && now - cachedFreePlanAt < 60000) {
    return cachedFreePlan;
  }
  let cfg = null;
  if (!forceFresh && process.env.FREE_PLAN_CONFIG_JSON) {
    try {
      const parsed = JSON.parse(process.env.FREE_PLAN_CONFIG_JSON);
      if (parsed && typeof parsed === "object") cfg = Object.assign({}, DEFAULT_FREE_PLAN, parsed);
    } catch (e) {}
  }
  const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
  if (!cfg && patToken) {
    try {
      const { siteId, accountId } = await resolveNetlifySiteInfo(reqUrl, context, patToken);
      if (siteId && accountId) {
        const envRes = await httpRequest(
          `https://api.netlify.com/api/v1/accounts/${encodeURIComponent(accountId)}/env/FREE_PLAN_CONFIG_JSON?site_id=${encodeURIComponent(siteId)}`,
          { headers: { Authorization: `Bearer ${patToken}` }, timeout: 3500 }
        );
        if (envRes.ok) {
          const envObj = await envRes.json().catch(() => null);
          const vals = Array.isArray(envObj && envObj.values) ? envObj.values : [];
          const prodVal = vals.find((v) => v.context === "production" || v.context === "all") || vals[0];
          if (prodVal && prodVal.value) {
            const parsed = JSON.parse(prodVal.value);
            if (parsed && typeof parsed === "object") cfg = Object.assign({}, DEFAULT_FREE_PLAN, parsed);
          }
        }
      }
    } catch (e) {}
  }
  if (!cfg && process.env.FREE_PLAN_CONFIG_JSON) {
    try {
      const parsed = JSON.parse(process.env.FREE_PLAN_CONFIG_JSON);
      if (parsed && typeof parsed === "object") cfg = Object.assign({}, DEFAULT_FREE_PLAN, parsed);
    } catch (e) {}
  }
  if (!cfg) cfg = Object.assign({}, DEFAULT_FREE_PLAN);
  cachedFreePlan = cfg;
  cachedFreePlanAt = now;
  return cfg;
}

async function loadPlansCatalog(reqUrl, context, forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && cachedPlans && now - cachedPlansAt < 60000) {
    return cachedPlans;
  }
  let plans = null;
  if (!forceFresh && process.env.PLANS_CATALOG_JSON) {
    try {
      const parsed = JSON.parse(process.env.PLANS_CATALOG_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) plans = parsed;
    } catch (e) {}
  }
  const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
  if (!plans && patToken) {
    try {
      const { siteId, accountId } = await resolveNetlifySiteInfo(reqUrl, context, patToken);
      if (siteId && accountId) {
        const envRes = await httpRequest(
          `https://api.netlify.com/api/v1/accounts/${encodeURIComponent(accountId)}/env/PLANS_CATALOG_JSON?site_id=${encodeURIComponent(siteId)}`,
          { headers: { Authorization: `Bearer ${patToken}` }, timeout: 3500 }
        );
        if (envRes.ok) {
          const envObj = await envRes.json().catch(() => null);
          const vals = Array.isArray(envObj && envObj.values) ? envObj.values : [];
          const prodVal = vals.find((v) => v.context === "production" || v.context === "all") || vals[0];
          if (prodVal && prodVal.value) {
            const parsed = JSON.parse(prodVal.value);
            if (Array.isArray(parsed) && parsed.length > 0) plans = parsed;
          }
        }
      }
    } catch (e) {}
  }
  if (!plans && process.env.PLANS_CATALOG_JSON) {
    try {
      const parsed = JSON.parse(process.env.PLANS_CATALOG_JSON);
      if (Array.isArray(parsed) && parsed.length > 0) plans = parsed;
    } catch (e) {}
  }
  if (!plans) plans = DEFAULT_PLANS;
  cachedPlans = plans;
  cachedPlansAt = now;
  return plans;
}

async function savePlansCatalog(reqUrl, context, plansList) {
  await upsertNetlifyEnvVar(reqUrl, context, "PLANS_CATALOG_JSON", JSON.stringify(plansList));
  cachedPlans = plansList;
  cachedPlansAt = Date.now();
}

function parseDurationToken(token, catalog) {
  const t = String(token || "").trim().toUpperCase();
  if (t === "VIT" || t === "0") {
    return { token: "VIT", planName: "Plano Vitalício", durationMs: 0 };
  }
  const m = t.match(/^([HDWM])(\d{1,4})$/);
  if (m) {
    const unit = m[1];
    const qty = Math.max(1, parseInt(m[2], 10));
    const unitMap = {
      H: { ms: 3600 * 1000, sing: "Hora", plur: "Horas" },
      D: { ms: 86400 * 1000, sing: "Dia", plur: "Dias" },
      W: { ms: 7 * 86400 * 1000, sing: "Semana", plur: "Semanas" },
      M: { ms: 30 * 86400 * 1000, sing: "Mês", plur: "Meses" }
    };
    const u = unitMap[unit];
    return {
      token: `${unit}${qty}`,
      planName: `Acesso ${qty} ${qty === 1 ? u.sing : u.plur}`,
      durationMs: qty * u.ms
    };
  }
  const list = Array.isArray(catalog) ? catalog : DEFAULT_PLANS;
  const found = list.find((p) => String(p.key || "").toUpperCase() === t);
  if (found) {
    return {
      token: String(found.key).toUpperCase(),
      planName: found.name || found.label || `Plano ${found.key}`,
      durationMs: Number(found.durationMs) || 0
    };
  }
  return null;
}

function generateBoundCode(email, durationToken, catalog) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  const parsed = parseDurationToken(durationToken, catalog);
  if (!cleanEmail || !parsed) return null;

  const hmac = crypto
    .createHmac("sha256", getSecret())
    .update(`${cleanEmail}|${parsed.token}`)
    .digest("hex")
    .toUpperCase();

  return {
    code: `RRD-${parsed.token}-${hmac.slice(0, 4)}-${hmac.slice(4, 8)}-${hmac.slice(8, 12)}`,
    planName: parsed.planName,
    durationMs: parsed.durationMs,
    token: parsed.token
  };
}

function verifyBoundCode(code, userEmail, catalog) {
  const normalized = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  const parts = normalized.split("-");
  if (parts.length !== 5 || parts[0] !== "RRD") return null;

  const token = parts[1];
  const generated = generateBoundCode(userEmail, token, catalog);
  if (!generated || generated.code !== normalized) return null;

  return generated;
}

function resolveIdentityUrl(reqUrl, context) {
  const ctxUrl = context && context.clientContext && context.clientContext.identity && context.clientContext.identity.url;
  if (ctxUrl) return ctxUrl.replace(/\/$/, "");
  const origin = new URL(reqUrl).origin;
  return `${origin}/.netlify/identity`;
}

async function fetchSelfUser(identityUrl, userBearer) {
  const res = await httpRequest(`${identityUrl}/user`, {
    method: "GET",
    headers: { Authorization: userBearer, "Content-Type": "application/json" }
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { errorStatus: res.status, errorText: errText };
  }
  const data = await res.json();
  return { user: data };
}

async function updateSelfUserMetadata(identityUrl, userBearer, userMetadata) {
  const res = await httpRequest(`${identityUrl}/user`, {
    method: "PUT",
    headers: { Authorization: userBearer, "Content-Type": "application/json" },
    body: JSON.stringify({ data: userMetadata })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Identity /user PUT falhou (${res.status}): ${errText}`);
  }
  return res.json();
}

function mapAmountOrProductToPlan(payload) {
  const text = JSON.stringify(payload || {}).toLowerCase();
  if (text.includes("vital") || text.includes("vit")) return "VIT";
  if (text.includes("1 ano") || text.includes("anual") || text.includes("1an")) return "1AN";
  if (text.includes("30 dias") || text.includes("mensal") || text.includes("30d")) return "30D";
  return "24H";
}

function extractWebhookEmail(payload) {
  return (
    (payload && payload.Customer && payload.Customer.email) ||
    (payload && payload.customer && payload.customer.email) ||
    (payload && payload.data && payload.data.buyer && payload.data.buyer.email) ||
    (payload && payload.buyer && payload.buyer.email) ||
    (payload && payload.payer && payload.payer.email) ||
    (payload && payload.payment && payload.payment.customerEmail) ||
    (payload && payload.email) ||
    ""
  ).toString().trim().toLowerCase();
}

function isApprovedWebhook(payload) {
  const status = String(
    (payload && payload.order_status) || (payload && payload.status) || (payload && payload.event) ||
    (payload && payload.data && payload.data.purchase && payload.data.purchase.status) || (payload && payload.action) || ""
  ).toLowerCase();
  if (!status) return true;
  return ["paid", "approved", "completed", "purchase_approved", "payment_confirmed", "payment_received"].some((s) =>
    status.includes(s)
  );
}

async function sendCodeEmail(toEmail, code, planName) {
  const resendKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM || "Roda a Roda Desafios <onboarding@resend.dev>";
  if (!resendKey || !toEmail) return false;

  const res = await httpRequest("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: fromEmail,
      to: [toEmail],
      subject: `Seu Código de Acesso - ${planName} (Roda a Roda Desafios)`,
      html: `
        <div style="font-family:sans-serif;max-width:520px;margin:auto;padding:24px;border:2px solid #E5B122;border-radius:16px">
          <h2 style="color:#0E2656;margin-top:0">Acesso Liberado! 🎉</h2>
          <p>Olá! Seu pagamento para o <strong>${planName}</strong> foi confirmado.</p>
          <p>Entre no jogo com o e-mail <strong>${toEmail}</strong>, abra a aba <strong>Planos</strong> e cole o código exclusivo abaixo:</p>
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
    if (method === "GET") {
      return jsonReply(200, { ok: true, service: "license", version: "V.1" });
    }
    if (method !== "POST") return jsonReply(405, { ok: false, error: "method_not_allowed" });

    let decodedBody = event.body || "";
    if (decodedBody && event.isBase64Encoded) {
      decodedBody = Buffer.from(decodedBody, "base64").toString("utf-8");
    }
    let body = {};
    try {
      body = decodedBody ? JSON.parse(decodedBody) : {};
    } catch (e) {
      return jsonReply(400, { ok: false, message: "Requisição inválida." });
    }

    const url = new URL(reqUrl);
    const action = String(body.action || "");
    const identityUrl = resolveIdentityUrl(reqUrl, context);

    if (action === "get_plans") {
      const [plans, freePlan] = await Promise.all([
        loadPlansCatalog(reqUrl, context, Boolean(body.force)),
        loadFreePlanConfig(reqUrl, context, Boolean(body.force))
      ]);
      return jsonReply(200, { ok: true, plans, freePlan });
    }

    if (action.startsWith("admin_")) {
      const adminPass = process.env.ADMIN_PASSWORD || process.env.ADMIN_SENHA || "";
      if (!adminPass) {
        return jsonReply(500, { ok: false, message: "Variável ADMIN_PASSWORD (ou ADMIN_SENHA) não configurada em Produção na Netlify." });
      }
      if (String(body.adminPassword || "") !== adminPass) {
        return jsonReply(403, { ok: false, message: "Senha de administrador incorreta." });
      }

      if (action === "admin_generate") {
        const targetEmail = String(body.email || "").trim().toLowerCase();
        const durationToken = String(body.durationToken || body.plan || "").trim().toUpperCase();
        if (!targetEmail || !targetEmail.includes("@")) {
          return jsonReply(400, { ok: false, message: "Informe um e-mail válido do cliente." });
        }
        const catalog = await loadPlansCatalog(reqUrl, context, false);
        const generated = generateBoundCode(targetEmail, durationToken, catalog);
        if (!generated) {
          return jsonReply(400, { ok: false, message: "Período ou plano inválido para gerar código." });
        }
        return jsonReply(200, {
          ok: true,
          code: generated.code,
          email: targetEmail,
          planName: generated.planName
        });
      }

      if (action === "admin_save_plans") {
        const incoming = Array.isArray(body.plans) ? body.plans : [];
        if (incoming.length === 0) {
          return jsonReply(400, { ok: false, message: "É necessário manter pelo menos 1 plano ativo." });
        }
        const sanitized = incoming.map((p, idx) => {
          const rawKey = String(p.key || `P${idx + 1}`).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8) || `P${idx + 1}`;
          const amount = Math.max(0.5, Number(p.amount) || 0);
          const durationMs = Math.max(0, Number(p.durationMs) || 0);
          const label = String(p.label || p.name || `Plano ${rawKey}`).trim().slice(0, 60);
          return {
            key: rawKey,
            name: label,
            label,
            amount: Number(amount.toFixed(2)),
            period: String(p.period || (durationMs === 0 ? " pagamento único" : "")).trim().slice(0, 32),
            durationMs,
            badge: String(p.badge || "Plano").trim().slice(0, 30),
            featured: Boolean(p.featured),
            active: p.active !== false,
            desc: String(p.desc || "").trim().slice(0, 360)
          };
        });
        try {
          await savePlansCatalog(reqUrl, context, sanitized);
          return jsonReply(200, { ok: true, plans: sanitized });
        } catch (err) {
          return jsonReply(500, { ok: false, message: (err && err.message) || "Erro ao salvar planos." });
        }
      }

      if (action === "admin_save_free_plan") {
        const inc = body.freePlan && typeof body.freePlan === "object" ? body.freePlan : {};
        const validIds = ["free_general", "free_pop"];
        const rawIds = Array.isArray(inc.freeFixedIds) ? inc.freeFixedIds.filter((id) => validIds.includes(id)) : validIds;
        const sanitizedFree = {
          trialDays: Math.max(0, Math.min(365, parseInt(inc.trialDays, 10) || 0)),
          customDeckLimit: Math.max(0, Math.min(50, parseInt(inc.customDeckLimit, 10) || 0)),
          customWordLimit: Math.max(1, Math.min(100, parseInt(inc.customWordLimit, 10) || 5)),
          allowAiInTrial: Boolean(inc.allowAiInTrial),
          allowOnlineRoomInTrial: inc.allowOnlineRoomInTrial !== false,
          freeFixedIds: rawIds
        };
        try {
          await upsertNetlifyEnvVar(reqUrl, context, "FREE_PLAN_CONFIG_JSON", JSON.stringify(sanitizedFree));
          cachedFreePlan = sanitizedFree;
          cachedFreePlanAt = Date.now();
          return jsonReply(200, { ok: true, freePlan: sanitizedFree });
        } catch (err) {
          return jsonReply(500, { ok: false, message: (err && err.message) || "Erro ao salvar regras do plano gratuito." });
        }
      }

      if (action === "admin_list_users") {
        const ctxToken = (context && context.clientContext && context.clientContext.identity && context.clientContext.identity.token) || "";
        const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
        if (!ctxToken && !patToken) {
          return jsonReply(500, { ok: false, message: "Configure a variável NETLIFY_AUTH_TOKEN na Netlify para listar e gerir contas." });
        }

        let rawUsers = null;
        let lastErr = "";

        if (ctxToken) {
          const res = await httpRequest(`${identityUrl}/admin/users?per_page=100`, {
            headers: { Authorization: `Bearer ${ctxToken}` }
          });
          if (res.ok) {
            const data = await res.json();
            rawUsers = Array.isArray(data.users) ? data.users : (Array.isArray(data) ? data : []);
          } else {
            lastErr = `Identity (${res.status})`;
          }
        }

        if (!rawUsers && patToken) {
          const { siteId, instanceId } = await resolveNetlifySiteInfo(reqUrl, context, patToken);
          if (!siteId) {
            return jsonReply(404, { ok: false, message: "Site não encontrado na conta do NETLIFY_AUTH_TOKEN." });
          }
          const candidateUrls = [];
          if (instanceId) {
            candidateUrls.push(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/identity/${encodeURIComponent(instanceId)}/users?per_page=100`);
          }
          candidateUrls.push(`https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/identity/users?per_page=100`);

          for (const candidateUrl of candidateUrls) {
            const apiRes = await httpRequest(candidateUrl, {
              headers: { Authorization: `Bearer ${patToken}` }
            });
            if (apiRes.ok) {
              const data = await apiRes.json();
              rawUsers = Array.isArray(data.users) ? data.users : (Array.isArray(data) ? data : []);
              break;
            } else {
              const errTxt = await apiRes.text().catch(() => "");
              lastErr = `Netlify API (${apiRes.status}): ${errTxt.slice(0, 100)}`;
            }
          }
        }

        if (!rawUsers) {
          return jsonReply(502, { ok: false, message: `Erro ao consultar contas: ${lastErr || "falha de autenticação"}` });
        }

        const now = Date.now();
        const users = rawUsers.map((u) => {
          const lic = (u.user_metadata && u.user_metadata.rrd_license) || (u.app_metadata && u.app_metadata.rrd_license) || {};
          const exp = Number(lic.expiresAt) || 0;
          const active = Boolean(lic.unlocked) && (exp === 0 || exp > now);
          const lastSeenAt = Number(lic.lastSeenAt) || Number(lic.updatedAt) || 0;
          const lastLoginAt = Number(lic.lastLoginAt) || lastSeenAt || 0;
          const firstSeenAt = Number(lic.firstSeenAt) || (u.created_at ? Date.parse(u.created_at) : 0);
          const totalTimeMs = Number(lic.totalTimeMs) || 0;
          const lastSessionMs = Number(lic.lastSessionMs) || 0;
          const loginCount = Number(lic.loginCount) || (lastLoginAt ? 1 : 0);
          const isOnline = lastSeenAt > 0 && (now - lastSeenAt) < 120000;

          return {
            id: u.id,
            email: u.email || "",
            name: (u.user_metadata && u.user_metadata.full_name) || "",
            createdAt: u.created_at || "",
            unlocked: active,
            planName: active ? (lic.planName || "Plano Ativo") : "Gratuito / Teste",
            expiresAt: exp,
            firstSeenAt,
            lastLoginAt,
            lastSeenAt,
            totalTimeMs,
            lastSessionMs,
            loginCount,
            isOnline
          };
        });
        return jsonReply(200, { ok: true, users });
      }

      if (action === "admin_revoke_plan") {
        const targetUserId = String(body.userId || "").trim();
        const ctxToken = (context && context.clientContext && context.clientContext.identity && context.clientContext.identity.token) || "";
        const patToken = process.env.NETLIFY_AUTH_TOKEN || "";
        if (!targetUserId || (!ctxToken && !patToken)) {
          return jsonReply(400, { ok: false, message: "ID de utilizador inválido ou variável NETLIFY_AUTH_TOKEN não configurada." });
        }

        let baseAdminUserUrl = `${identityUrl}/admin/users/${encodeURIComponent(targetUserId)}`;
        let authHeader = ctxToken ? `Bearer ${ctxToken}` : "";

        if (!ctxToken && patToken) {
          const { siteId, instanceId } = await resolveNetlifySiteInfo(reqUrl, context, patToken);
          if (!siteId) {
            return jsonReply(404, { ok: false, message: "Site não encontrado na conta do NETLIFY_AUTH_TOKEN." });
          }
          baseAdminUserUrl = instanceId
            ? `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/identity/${encodeURIComponent(instanceId)}/users/${encodeURIComponent(targetUserId)}`
            : `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}/identity/users/${encodeURIComponent(targetUserId)}`;
          authHeader = `Bearer ${patToken}`;
        }

        const getRes = await httpRequest(baseAdminUserUrl, {
          headers: { Authorization: authHeader }
        });
        if (!getRes.ok) {
          return jsonReply(getRes.status, { ok: false, message: `Conta não encontrada (${getRes.status}).` });
        }
        const targetUser = await getRes.json();
        const prevMeta = targetUser.user_metadata || {};
        const prevLic = prevMeta.rrd_license || {};
        const revokedLic = Object.assign({}, prevLic, {
          unlocked: false,
          planName: "",
          expiresAt: 0,
          activeCode: "",
          updatedAt: Date.now()
        });
        const putRes = await httpRequest(baseAdminUserUrl, {
          method: "PUT",
          headers: {
            Authorization: authHeader,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            user_metadata: Object.assign({}, prevMeta, { rrd_license: revokedLic })
          })
        });
        if (!putRes.ok) {
          return jsonReply(putRes.status, { ok: false, message: `Falha ao revogar plano da conta (${putRes.status}).` });
        }
        return jsonReply(200, { ok: true, email: targetUser.email });
      }

      if (action === "admin_ai_quota") {
        const groqKey = process.env.GROQ_API_KEY || "";
        if (!groqKey) {
          return jsonReply(200, {
            ok: true,
            quota: {
              provider: process.env.OPENAI_API_KEY ? "OpenAI" : (process.env.GEMINI_API_KEY ? "Google Gemini" : "Não configurado"),
              note: "A contagem automática em tempo real está disponível para a GROQ_API_KEY."
            }
          });
        }
        const groqModel = process.env.GROQ_MODEL || process.env.GROQ_MODELO || "openai/gpt-oss-120b";
        const grResp = await httpRequest("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${groqKey}`
          },
          body: JSON.stringify({
            model: groqModel,
            max_tokens: 1,
            temperature: 0,
            messages: [{ role: "user", content: "ok" }]
          })
        });
        if (!grResp.ok) {
          return jsonReply(grResp.status, { ok: false, message: `Erro ao consultar cota da Groq (${grResp.status}).` });
        }
        const remReq = Number(grResp.headers.get("x-ratelimit-remaining-requests") || 0);
        const limReq = Number(grResp.headers.get("x-ratelimit-limit-requests") || 0);
        const remTok = Number(grResp.headers.get("x-ratelimit-remaining-tokens") || 0);
        const limTok = Number(grResp.headers.get("x-ratelimit-limit-tokens") || 0);
        const resetReq = grResp.headers.get("x-ratelimit-reset-requests") || "";
        const resetTok = grResp.headers.get("x-ratelimit-reset-tokens") || "";
        const estimatedPerMinute = Math.max(0, Math.floor(remTok / 400));
        const estimatedDecksRemaining = remReq;

        return jsonReply(200, {
          ok: true,
          quota: {
            provider: "Groq",
            model: groqModel,
            remainingRequests: remReq,
            limitRequests: limReq,
            remainingTokens: remTok,
            limitTokens: limTok,
            resetRequests: resetReq,
            resetTokens: resetTok,
            estimatedPerMinute,
            estimatedDecksRemaining,
            checkedAt: Date.now()
          }
        });
      }
    }

    const webhookSecret = process.env.WEBHOOK_SECRET || "";
    const isWebhookRequest =
      action === "webhook" ||
      url.searchParams.get("webhook") === "1" ||
      (webhookSecret && url.searchParams.get("secret") === webhookSecret);

    if (isWebhookRequest && !normHeaders["authorization"]) {
      if (webhookSecret && url.searchParams.get("secret") !== webhookSecret && body.secret !== webhookSecret) {
        return jsonReply(403, { ok: false, message: "Webhook não autorizado." });
      }
      if (!isApprovedWebhook(body)) {
        return jsonReply(200, { ok: true, ignored: true, reason: "status_not_approved" });
      }
      const buyerEmail = extractWebhookEmail(body);
      if (!buyerEmail) {
        return jsonReply(400, { ok: false, message: "E-mail do comprador não encontrado no payload." });
      }
      const catalog = await loadPlansCatalog(reqUrl, context, false);
      const planKey = String(body.plan || mapAmountOrProductToPlan(body)).toUpperCase();
      const generated = generateBoundCode(buyerEmail, planKey, catalog);
      if (!generated) {
        return jsonReply(400, { ok: false, message: "Plano inválido no webhook." });
      }
      const emailed = await sendCodeEmail(buyerEmail, generated.code, generated.planName);
      return jsonReply(200, { ok: true, email: buyerEmail, planName: generated.planName, code: generated.code, emailed });
    }

    const userBearer = normHeaders["authorization"] || "";
    if (!userBearer || !userBearer.toLowerCase().startsWith("bearer ")) {
      return jsonReply(401, { ok: false, message: "Token de sessão ausente. Clique em Sair e entre na sua conta novamente." });
    }

    const authCheck = await fetchSelfUser(identityUrl, userBearer);
    if (!authCheck.user || !authCheck.user.id) {
      return jsonReply(401, {
        ok: false,
        message: `Sessão expirada ou inválida (${authCheck.errorStatus || 401}). Clique em Sair e entre na sua conta novamente.`
      });
    }

    const liveUser = authCheck.user;
    const userId = liveUser.id;
    const userEmail = (liveUser.email || "").trim().toLowerCase();
    const deviceId = String(body.deviceId || "").slice(0, 64);
    const sessionToken = String(body.sessionToken || "").slice(0, 64);
    const clientTrialStart = Number(body.trialStartedAt) || 0;
    const now = Date.now();

    const existingUserMeta = liveUser.user_metadata || {};
    const existingAppMeta = liveUser.app_metadata || {};
    const accountCreatedMs = liveUser.created_at ? Date.parse(liveUser.created_at) : 0;
    const defaultTrialStart = accountCreatedMs > 0 ? accountCreatedMs : (clientTrialStart > 0 ? clientTrialStart : now);

    let record = existingUserMeta.rrd_license || existingAppMeta.rrd_license || {
      userId,
      email: userEmail,
      unlocked: false,
      planName: "",
      expiresAt: 0,
      activeCode: "",
      deviceId,
      sessionToken,
      trialStartedAt: defaultTrialStart,
      customDecks: [],
      firstSeenAt: now,
      lastLoginAt: now,
      lastSeenAt: now,
      lastSessionMs: 0,
      totalTimeMs: 0,
      loginCount: 1,
      updatedAt: now
    };

    if (!record.trialStartedAt || Number(record.trialStartedAt) <= 0) {
      record.trialStartedAt = defaultTrialStart;
    } else if (clientTrialStart > 0 && clientTrialStart < Number(record.trialStartedAt)) {
      record.trialStartedAt = clientTrialStart;
    }

    if (record.unlocked && Number(record.expiresAt) > 0 && now > Number(record.expiresAt)) {
      record = Object.assign({}, record, { unlocked: false, planName: "", expiresAt: 0, activeCode: "" });
    }

    if (action === "claim_session") {
      const prevLastSeen = Number(record.lastSeenAt) || 0;
      const isNewVisit = !prevLastSeen || (now - prevLastSeen) > 5 * 60 * 1000;
      record = Object.assign({}, record, {
        email: userEmail || record.email,
        deviceId: deviceId || record.deviceId,
        sessionToken: sessionToken || record.sessionToken,
        firstSeenAt: Number(record.firstSeenAt) || defaultTrialStart || now,
        lastLoginAt: isNewVisit ? now : (Number(record.lastLoginAt) || now),
        lastSeenAt: now,
        lastSessionMs: isNewVisit ? 0 : (Number(record.lastSessionMs) || 0),
        totalTimeMs: Number(record.totalTimeMs) || 0,
        loginCount: (Number(record.loginCount) || 0) + (isNewVisit ? 1 : 0),
        updatedAt: now
      });
      await updateSelfUserMetadata(identityUrl, userBearer, Object.assign({}, existingUserMeta, { rrd_license: record }));
      return jsonReply(200, { ok: true, record });
    }

    if (action === "verify_session") {
      if (record.sessionToken && sessionToken && record.sessionToken !== sessionToken) {
        return jsonReply(200, { ok: false, conflict: true, message: "Outro dispositivo conectou-se a esta conta." });
      }
      const prevSeen = Number(record.lastSeenAt) || 0;
      const deltaMs = prevSeen > 0 && (now - prevSeen) > 0 && (now - prevSeen) <= 120000 ? (now - prevSeen) : 0;
      const lastPersisted = Number(record.telemetryPersistedAt) || 0;
      if (deltaMs > 0 && (now - lastPersisted) >= 25000) {
        record = Object.assign({}, record, {
          lastSeenAt: now,
          lastSessionMs: (Number(record.lastSessionMs) || 0) + deltaMs,
          totalTimeMs: (Number(record.totalTimeMs) || 0) + deltaMs,
          telemetryPersistedAt: now
        });
        await updateSelfUserMetadata(identityUrl, userBearer, Object.assign({}, existingUserMeta, { rrd_license: record }));
      }
      return jsonReply(200, { ok: true, record });
    }

    if (action === "save_custom_decks") {
      const customDecks = Array.isArray(body.customDecks) ? body.customDecks : [];
      record = Object.assign({}, record, { customDecks, updatedAt: now });
      await updateSelfUserMetadata(identityUrl, userBearer, Object.assign({}, existingUserMeta, { rrd_license: record }));
      return jsonReply(200, { ok: true, record });
    }

    if (action === "activate_code") {
      const catalog = await loadPlansCatalog(reqUrl, context, false);
      const verified = verifyBoundCode(body.code, userEmail, catalog);
      if (!verified) {
        return jsonReply(400, {
          ok: false,
          message: `Código inválido ou emitido para outro e-mail. Verifique se você entrou na conta correta (${userEmail}).`
        });
      }
      record = Object.assign({}, record, {
        email: userEmail,
        unlocked: true,
        planName: verified.planName,
        expiresAt: verified.durationMs > 0 ? now + verified.durationMs : 0,
        activeCode: verified.code,
        deviceId: deviceId || record.deviceId,
        sessionToken: sessionToken || record.sessionToken,
        updatedAt: now
      });
      await updateSelfUserMetadata(identityUrl, userBearer, Object.assign({}, existingUserMeta, { rrd_license: record }));
      return jsonReply(200, { ok: true, record });
    }

    return jsonReply(400, { ok: false, message: "Ação desconhecida." });
  } catch (err) {
    console.error("[license] error:", err);
    return jsonReply(500, {
      ok: false,
      message: "Erro interno no servidor: " + ((err && err.message) || String(err))
    });
  }
};
