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

    const timeoutMs = options.timeout || 8500;
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`A IA demorou mais de ${Math.round(timeoutMs / 1000)}s para responder. Tente novamente.`));
    });

    req.on("error", (err) => reject(err));
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}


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

function resolveIdentityUrl(reqUrl, context) {
  const ctxUrl = context && context.clientContext && context.clientContext.identity && context.clientContext.identity.url;
  if (ctxUrl) return ctxUrl.replace(/\/$/, "");
  const origin = new URL(reqUrl).origin;
  return `${origin}/.netlify/identity`;
}

async function fetchSelfUser(identityUrl, userBearer) {
  const res = await httpRequest(`${identityUrl}/user`, {
    method: "GET",
    headers: {
      Authorization: userBearer,
      "Content-Type": "application/json"
    }
  });
  if (!res.ok) return null;
  return res.json();
}

function sanitizeWord(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
}

function sanitizeHint(raw, fallback) {
  const s = String(raw || "").replace(/[\r\n]+/g, " ").trim().slice(0, 56);
  return s || fallback;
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

    const userBearer = normHeaders["authorization"] || "";
    if (!userBearer || !userBearer.toLowerCase().startsWith("bearer ")) {
      return jsonReply(401, { ok: false, message: "Faça login na sua conta de assinante para usar o gerador automático." });
    }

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

    const identityUrl = resolveIdentityUrl(reqUrl, context);
    const liveUser = await fetchSelfUser(identityUrl, userBearer);
    if (!liveUser || !liveUser.id) {
      return jsonReply(401, { ok: false, message: "Sessão expirada. Clique em Sair e entre na sua conta novamente." });
    }

    const rec = (liveUser.user_metadata && liveUser.user_metadata.rrd_license) || (liveUser.app_metadata && liveUser.app_metadata.rrd_license) || {};
    const now = Date.now();
    const isSubscriber = !!rec.unlocked && (Number(rec.expiresAt || 0) === 0 || Number(rec.expiresAt) > now);
    if (!isSubscriber) {
      return jsonReply(403, { ok: false, message: "O gerador automático de desafios é exclusivo para assinantes ativos." });
    }

    const topic = String(body.topic || "").trim().slice(0, 60);
    const count = Math.max(3, Math.min(25, Number(body.count) || 8));
    if (!topic) {
      return jsonReply(400, { ok: false, message: "Informe o tema antes de gerar o desafio." });
    }

    const groqKey = process.env.GROQ_API_KEY || "";
    const openaiKey = process.env.OPENAI_API_KEY || "";
    const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";

    const prompt = `Você é um criador de desafios para o jogo Roda a Roda em português do Brasil.
Crie exatamente ${count} itens inéditos e variados sobre o tema: "${topic}".
Regras obrigatórias:
- Responda APENAS com um JSON válido no formato: {"items":[{"hint":"Dica curta","word":"PALAVRA OU EXPRESSAO"}]}
- "word" deve ter entre 4 e 26 caracteres, apenas letras de A a Z sem acentos ou cedilha (ex: SAO PAULO, FOTOGRAFIA, FUTEBOL), sem pontuação.
- "hint" deve ser uma pista DIFÍCIL e indireta, com no máximo 45 caracteres. A dica deve exigir raciocínio, associação ou conhecimento; nunca pode revelar, definir diretamente, traduzir, rimar com, conter parte da palavra, nem citar sinônimo óbvio.
- PROIBIDO usar dicas fáceis como "esporte com bola" para FUTEBOL, "animal que late" para CACHORRO ou "capital da França" para PARIS.
- Prefira referências contextuais, metáforas discretas, curiosidades menos conhecidas ou relações indiretas. Exemplo: para "FOTOGRAFIA", use "Memória que depende da luz"; para "VULCÃO", use "Montanha de humor imprevisível".
- Não inclua a palavra-resposta nem suas formas no texto da dica. Não entregue a resposta por associação imediata.
- Varie o tipo de raciocínio exigido e mantenha a dica desafiadora, mas justa para o tema.
- Não repita palavras.`;

    let rawText = "";
    let aiQuota = null;

    if (groqKey) {
      const groqModel = (process.env.GROQ_MODEL || process.env.GROQ_MODELO) || "llama-3.3-70b-versatile";
      const grResp = await httpRequest("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${groqKey}`
        },
        body: JSON.stringify({
          model: groqModel,
          temperature: 0.85,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }]
        })
      });
      const remReq = grResp.headers.get("x-ratelimit-remaining-requests");
      const limReq = grResp.headers.get("x-ratelimit-limit-requests");
      const remTok = grResp.headers.get("x-ratelimit-remaining-tokens");
      const limTok = grResp.headers.get("x-ratelimit-limit-tokens");
      const resetReq = grResp.headers.get("x-ratelimit-reset-requests") || "";
      const resetTok = grResp.headers.get("x-ratelimit-reset-tokens") || "";
      const remReqNum = remReq !== null ? Number(remReq) : null;
      const remTokNum = remTok !== null ? Number(remTok) : null;
      const estimatedPerMinute = remTokNum !== null ? Math.max(0, Math.floor(remTokNum / 400)) : null;
      const estimatedDecksRemaining = remReqNum;
      aiQuota = {
        provider: "Groq",
        model: groqModel,
        remainingRequests: remReqNum,
        limitRequests: limReq !== null ? Number(limReq) : null,
        remainingTokens: remTokNum,
        limitTokens: limTok !== null ? Number(limTok) : null,
        resetRequests: resetReq,
        resetTokens: resetTok,
        estimatedPerMinute,
        estimatedDecksRemaining,
        checkedAt: Date.now()
      };
      if (!grResp.ok) {
        const errTxt = await grResp.text().catch(() => "");
        throw new Error(`Groq API (${grResp.status}): ${errTxt.slice(0, 140)}`);
      }
      const grData = await grResp.json();
      rawText = (grData && grData.choices && grData.choices[0] && grData.choices[0].message && grData.choices[0].message.content) || "";
    } else if (openaiKey) {
      const oResp = await httpRequest("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${openaiKey}`
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          temperature: 0.85,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }]
        })
      });
      if (!oResp.ok) {
        const errTxt = await oResp.text().catch(() => "");
        throw new Error(`OpenAI API (${oResp.status}): ${errTxt.slice(0, 140)}`);
      }
      const oData = await oResp.json();
      rawText = (oData && oData.choices && oData.choices[0] && oData.choices[0].message && oData.choices[0].message.content) || "";
    } else if (geminiKey) {
      const gResp = await httpRequest(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.85,
              responseMimeType: "application/json"
            }
          })
        }
      );
      if (!gResp.ok) {
        const errTxt = await gResp.text().catch(() => "");
        throw new Error(`Gemini API (${gResp.status}): ${errTxt.slice(0, 140)}`);
      }
      const gData = await gResp.json();
      rawText = (gData && gData.candidates && gData.candidates[0] && gData.candidates[0].content && gData.candidates[0].content.parts && gData.candidates[0].content.parts[0] && gData.candidates[0].content.parts[0].text) || "";
    } else {
      return jsonReply(503, {
        ok: false,
        missingApiKey: true,
        message: "Configure a variável GROQ_API_KEY (ou OPENAI_API_KEY / GEMINI_API_KEY) no painel da Netlify."
      });
    }

    const cleanedJson = rawText.replace(/^```json\s*/i, "").replace(/```\s*$/i, "").trim();
    const parsed = JSON.parse(cleanedJson);
    const list = Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    const seen = new Set();
    const normalized = [];

    for (const it of list) {
      const w = sanitizeWord(it.word || it.palavra);
      const h = sanitizeHint(it.hint || it.dica, topic);
      if (w.length >= 3 && !seen.has(w)) {
        seen.add(w);
        normalized.push({ hint: h, word: w });
      }
      if (normalized.length >= count) break;
    }

    if (!normalized.length) {
      return jsonReply(502, { ok: false, message: "A IA não retornou palavras válidas. Tente novamente." });
    }

    return jsonReply(200, { ok: true, items: normalized, aiQuota });
  } catch (err) {
    return jsonReply(500, {
      ok: false,
      message: "Falha ao gerar desafio automático: " + ((err && err.message) || "erro interno")
    });
  }
};
