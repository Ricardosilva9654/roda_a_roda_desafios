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

function plainText(raw) {
  return String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Uma dica "entrega" a resposta se contém a palavra, ou algum termo parecido com ela
function leakyToken(token, wordTokens) {
  return wordTokens.some((wt) => {
    if (wt.length >= 3 && token === wt) return true;
    if (wt.length < 4 || token.length < 3) return false;
    return wt.length >= 5 && token.length >= 5 && (token.startsWith(wt.slice(0, 5)) || wt.startsWith(token.slice(0, 5)));
  });
}

// Dicas de formato "entrega a resposta": "Atual presidente...", "Quem é...", "Capital de..."
function weakHint(hint) {
  return /^(ATUAL|ATUAIS|QUEM E|QUEM FOI|CAPITAL DE|CAPITAL DO|CAPITAL DA)\b/.test(plainText(hint));
}

function hintLeaks(hint, word) {
  const w = plainText(word);
  const h = plainText(hint);
  if (!w || !h) return false;
  if ((" " + h + " ").includes(" " + w + " ")) return true;
  const wordTokens = w.split(" ");
  return h.split(" ").some((t) => leakyToken(t, wordTokens));
}

function maskHint(hint, word) {
  const wordTokens = plainText(word).split(" ");
  return String(hint || "")
    .split(/\s+/)
    .map((tok) => (leakyToken(plainText(tok), wordTokens) ? "___" : tok))
    .join(" ");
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

    // Pede alguns itens a mais, pois as dicas que entregam a resposta são descartadas
    const askCount = Math.min(30, count + 4);
    const prompt = `Você é um criador de desafios para o jogo Roda a Roda em português do Brasil. O jogo é uma competição: a graça é a dica ser DIFÍCIL e fazer o jogador pensar.
Crie exatamente ${askCount} itens inéditos e variados sobre o tema: "${topic}".

Regras obrigatórias:
- Responda APENAS com um JSON válido no formato: {"items":[{"hint":"Dica curta","word":"PALAVRA OU EXPRESSAO"}]}
- "word" deve ter entre 4 e 26 caracteres, apenas letras de A a Z sem acentos ou cedilha (ex: SAO PAULO, FOTOGRAFIA, FUTEBOL), sem pontuação.
- "hint" tem no máximo 45 caracteres e deve ser INDIRETA e DESAFIADORA: use uma característica curiosa, uma consequência, o contexto, a época ou um detalhe que só quem conhece o assunto liga à resposta. A dica não pode ser a definição óbvia da palavra.
- NUNCA escreva na dica a palavra da resposta, nenhuma parte dela, nem palavras da mesma família.
- NUNCA use dicas que identificam a resposta diretamente, como "Atual presidente do Brasil", "Capital da França" ou "Quem é fulano". Evite começar com "Atual", "Quem é" ou "Capital de".
- Varie o estilo: charada, curiosidade, consequência, contexto histórico, comparação.
- Não repita palavras.

Exemplos de dicas ruins e boas:
- Resposta TORRE EIFFEL: ruim "Monumento famoso de Paris"; boa "Ferro, 1889 e uma feira mundial".
- Resposta PIX: ruim "Pagamento instantâneo brasileiro"; boa "Dispensa boleto e funciona de madrugada".
- Resposta INFLACAO: ruim "Aumento geral dos preços"; boa "O real compra menos a cada mês".`;

    const startedAt = Date.now();
    const BUDGET_MS = 9300; // a função da Netlify pode ser interrompida perto de 10s
    const maxTokens = Math.min(2600, 80 * askCount + 300);

    function parseItems(text) {
      let t = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
      let parsed;
      try {
        parsed = JSON.parse(t);
      } catch (e) {
        const i = t.indexOf("{");
        const j = t.lastIndexOf("}");
        if (i === -1 || j <= i) throw new Error("resposta da IA fora do formato");
        parsed = JSON.parse(t.slice(i, j + 1));
      }
      return Array.isArray(parsed.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    }

    async function askProvider(name, timeoutMs) {
      if (name === "groq") {
        const groqModel = (process.env.GROQ_MODEL || process.env.GROQ_MODELO) || "llama-3.3-70b-versatile";
        const r = await httpRequest("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          timeout: timeoutMs,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${groqKey}` },
          body: JSON.stringify({
            model: groqModel,
            temperature: 0.85,
            max_tokens: maxTokens,
            response_format: { type: "json_object" },
            messages: [{ role: "user", content: prompt }]
          })
        });
        const remReq = r.headers.get("x-ratelimit-remaining-requests");
        const limReq = r.headers.get("x-ratelimit-limit-requests");
        const remTok = r.headers.get("x-ratelimit-remaining-tokens");
        const limTok = r.headers.get("x-ratelimit-limit-tokens");
        const remReqNum = remReq !== null ? Number(remReq) : null;
        const remTokNum = remTok !== null ? Number(remTok) : null;
        const quota = {
          provider: "Groq",
          model: groqModel,
          remainingRequests: remReqNum,
          limitRequests: limReq !== null ? Number(limReq) : null,
          remainingTokens: remTokNum,
          limitTokens: limTok !== null ? Number(limTok) : null,
          resetRequests: r.headers.get("x-ratelimit-reset-requests") || "",
          resetTokens: r.headers.get("x-ratelimit-reset-tokens") || "",
          estimatedPerMinute: remTokNum !== null ? Math.max(0, Math.floor(remTokNum / 400)) : null,
          estimatedDecksRemaining: remReqNum,
          checkedAt: Date.now()
        };
        if (!r.ok) {
          const errTxt = await r.text().catch(() => "");
          const e = new Error(`Groq API (${r.status}): ${errTxt.slice(0, 140)}`);
          e.status = r.status;
          throw e;
        }
        const d = await r.json();
        const txt = (d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
        return { text: txt, quota };
      }
      if (name === "openai") {
        const r = await httpRequest("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          timeout: timeoutMs,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${openaiKey}` },
          body: JSON.stringify({
            model: "gpt-4o-mini",
            temperature: 0.85,
            max_tokens: maxTokens,
            response_format: { type: "json_object" },
            messages: [{ role: "user", content: prompt }]
          })
        });
        if (!r.ok) {
          const errTxt = await r.text().catch(() => "");
          const e = new Error(`OpenAI API (${r.status}): ${errTxt.slice(0, 140)}`);
          e.status = r.status;
          throw e;
        }
        const d = await r.json();
        const txt = (d && d.choices && d.choices[0] && d.choices[0].message && d.choices[0].message.content) || "";
        return { text: txt, quota: null };
      }
      // gemini
      const r = await httpRequest(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          timeout: timeoutMs,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.85, responseMimeType: "application/json", maxOutputTokens: maxTokens }
          })
        }
      );
      if (!r.ok) {
        const errTxt = await r.text().catch(() => "");
        const e = new Error(`Gemini API (${r.status}): ${errTxt.slice(0, 140)}`);
        e.status = r.status;
        throw e;
      }
      const d = await r.json();
      const parts = d && d.candidates && d.candidates[0] && d.candidates[0].content && d.candidates[0].content.parts;
      const txt = (parts && parts[0] && parts[0].text) || "";
      return { text: txt, quota: null };
    }

    const providers = [];
    if (groqKey) providers.push("groq");
    if (openaiKey) providers.push("openai");
    if (geminiKey) providers.push("gemini");
    if (!providers.length) {
      return jsonReply(503, {
        ok: false,
        missingApiKey: true,
        message: "Configure a variável GROQ_API_KEY (ou OPENAI_API_KEY / GEMINI_API_KEY) no painel da Netlify."
      });
    }
    // Com um único provedor, tenta duas vezes; com vários, passa para o próximo se um falhar
    const attempts = providers.length === 1 ? [providers[0], providers[0]] : providers;

    let list = [];
    let aiQuota = null;
    let lastErr = null;
    for (const name of attempts) {
      const remaining = BUDGET_MS - (Date.now() - startedAt);
      if (remaining < 2500) break;
      try {
        const out = await askProvider(name, Math.min(8000, remaining - 300));
        const items = parseItems(out.text);
        if (items.length) {
          list = items;
          if (out.quota) aiQuota = out.quota;
          break;
        }
        lastErr = new Error("A IA devolveu uma lista vazia");
      } catch (e) {
        lastErr = e;
        console.error("generate-deck falha em " + name + ":", e && e.message);
      }
    }

    if (!list.length) {
      const st = Number(lastErr && lastErr.status) || 0;
      const msgTxt = String((lastErr && lastErr.message) || "");
      let friendly = "A IA está ocupada agora. Tente novamente em alguns segundos.";
      if (st === 429) friendly = "A IA recebeu muitos pedidos ao mesmo tempo. Aguarde alguns segundos e tente de novo.";
      else if (/demorou|timeout|timed out/i.test(msgTxt)) friendly = "A IA demorou para responder. Tente novamente.";
      return jsonReply(503, { ok: false, retryable: true, message: friendly, detail: msgTxt.slice(0, 160) });
    }

    const seen = new Set();
    const good = [];
    const leaky = [];

    for (const it of list) {
      const w = sanitizeWord(it.word || it.palavra);
      const rawHint = it.hint || it.dica;
      if (w.length < 3 || seen.has(w)) continue;
      seen.add(w);
      const h = sanitizeHint(rawHint, topic);
      if (hintLeaks(h, w) || weakHint(h)) {
        leaky.push({ hint: sanitizeHint(maskHint(h, w), topic), word: w });
      } else {
        good.push({ hint: h, word: w });
      }
    }

    // Prioriza as dicas que não entregam a resposta; só completa com as "mascaradas" se faltar
    const normalized = good.slice(0, count);
    for (const it of leaky) {
      if (normalized.length >= count) break;
      normalized.push(it);
    }

    if (!normalized.length) {
      return jsonReply(502, { ok: false, retryable: true, message: "A IA não retornou palavras válidas. Tente novamente." });
    }

    return jsonReply(200, { ok: true, items: normalized, aiQuota });
  } catch (err) {
    console.error("generate-deck erro:", err && err.message);
    return jsonReply(500, {
      ok: false,
      retryable: true,
      message: "Falha temporária ao gerar o desafio. Tente novamente em instantes.",
      detail: String((err && err.message) || "erro interno").slice(0, 160)
    });
  }
};
